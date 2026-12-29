import type { EditJournal } from './journal.js';
import { checkGenerations, pinRevision } from './snapshot.js';
import { inquire } from './inquiry.js';
import type { InquiryRequest } from '../../shared/inquiry.js';
import type { Session } from '../session.js';
import type { Answer, ModelRequest } from '../../shared/assistant.js';
import type { Detail } from '../../shared/platform.js';
import { readText } from '../core/files.js';
import { askProvider, validateRequest } from './provider.js';
import { commitBatch, prepareEdit } from './edits.js';
import { stageDiagnosis, trialFiles, type Batch, type Trial } from './diagnosis.js';
import type { DiagnosisRequest } from '../../shared/diagnosis.js';
import type { Repositories } from './repositories.js';
import { repair, testOriginal } from './repair.js';
import { projectChecks } from './projectChecks.js';
import type { ProjectCheckResult, Suite } from '../../shared/projectChecks.js';
import { verify } from './verify.js';

function isTrial(batch: Batch): batch is Trial {
  return 'snapshots' in batch;
}
export class AssistantController {
  private running?: AbortController;
  private pending?: Batch | Trial;
  private undo?: Batch;
  private writing = false;
  constructor(
    private active: () => Session | undefined,
    private confirm: (file: string, undo: boolean) => Promise<boolean>,
    private repositories?: Repositories,
    private journal?: EditJournal,
  ) {}
  cancel() {
    this.running?.abort();
    this.pending = undefined;
  }
  reset(keepUndo = false) {
    this.cancel();
    if (!keepUndo) this.undo = undefined;
  }
  last(workspace: string) {
    const session = this.active();
    if (this.undo && session?.project.id === workspace && session.root === this.undo.sessionRoot)
      return this.describe(this.undo);
  }
  private describe(batch: Batch) {
    return batch.changes
      .map((change, i) => {
        const alias = batch.aliases[i];
        if (!alias) return change.file;
        const project = this.repositories?.list().find((repo) => repo.alias === alias);
        return (
          alias +
          ' (' +
          (project?.name ?? 'unlinked').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, '�') +
          ')/' +
          change.file
        );
      })
      .join('\n');
  }
  get busy() {
    return !!this.running || this.writing;
  }
  forget(alias: string) {
    if (this.busy) throw new Error('Wait for the current operation to finish.');
    this.cancel();
    if (this.undo?.aliases.includes(alias)) this.undo = undefined;
  }
  async inquire(request: InquiryRequest) {
    const session = this.active();
    if (!session || this.busy) throw new Error('Cannot start an investigation now.');
    this.pending = undefined;
    const controller = (this.running = new AbortController());
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      const checkRevision = pinRevision(session, this.active);
      const result = await inquire(session, request, controller.signal, checkRevision);
      checkRevision();
      return result;
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Investigation cancelled or timed out.');
      throw error;
    } finally {
      clearTimeout(timer);
      this.running = undefined;
    }
  }
  async diagnose(request: DiagnosisRequest) {
    const session = this.active();
    if (!this.repositories || !session || this.busy) throw new Error('Cannot start a diagnosis now.');
    this.pending = undefined;
    const controller = (this.running = new AbortController());
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      const stage =
        request?.baselineProbe !== undefined
          ? testOriginal
          : request?.repair === undefined
            ? stageDiagnosis
            : repair;
      const { response, trial } = await stage(this.repositories, request, controller.signal);
      if (session !== this.active() || controller.signal.aborted)
        throw new Error('Diagnosis cancelled or workspace changed.');
      this.pending = trial;
      return response;
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Diagnosis cancelled or timed out.');
      throw error;
    } finally {
      clearTimeout(timer);
      this.running = undefined;
    }
  }
  async verify(id: string, probe: string) {
    const plan = this.pending;
    const active = this.active();
    if (
      !active ||
      !plan ||
      !('snapshots' in plan) ||
      plan.id !== id ||
      !this.repositories ||
      this.busy ||
      typeof probe !== 'string' ||
      (plan.fixedProbe !== undefined && plan.fixedProbe !== probe) ||
      probe.length > 8000
    )
      throw new Error('Invalid verification request.');
    plan.verified = false;
    const controller = (this.running = new AbortController());
    try {
      const files = trialFiles(this.repositories, plan);
      const result = await verify(files, probe, controller.signal, plan.packages);
      if (plan.fixedGuard && result.before.status === 'failed' && result.after.status === 'passed') {
        controller.signal.throwIfAborted();
        const control = await verify(
          trialFiles(this.repositories, plan),
          plan.fixedGuard,
          controller.signal,
          plan.packages,
        );
        if (control.before.status !== 'passed' || control.after.status !== 'passed')
          throw new Error('The private check no longer passes. Review the proposal before continuing.');
      }
      await checkGenerations(active, plan.snapshots);
      if (active !== this.active() || plan !== this.pending || controller.signal.aborted)
        throw new Error('Verification cancelled or workspace changed.');
      trialFiles(this.repositories, plan);
      plan.verified = result.after.status === 'passed' && result.before.status === 'failed';
      return result;
    } finally {
      this.running = undefined;
    }
  }
  async checkProject(
    id: string,
    image: string,
    suite: Suite,
    confirm: (detail: string) => Promise<boolean>,
  ): Promise<ProjectCheckResult> {
    const plan = this.pending;
    const active = this.active();
    const repositories = this.repositories;
    if (
      !active ||
      !plan ||
      !isTrial(plan) ||
      plan.id !== id ||
      !repositories ||
      this.busy ||
      !plan.verified ||
      plan.snapshots.some((item) => item.session !== active)
    )
      throw new Error('First verify a proposal in just the primary workspace.');
    const controller = (this.running = new AbortController());
    const timer = setTimeout(() => controller.abort(), 135000);
    let approved = false;
    const check = () => {
      controller.signal.throwIfAborted();
      if (active !== this.active() || plan !== this.pending)
        throw new Error('Workspace or proposal changed.');
      trialFiles(repositories, plan);
    };
    try {
      check();
      const results = await projectChecks(
        active,
        plan.changes,
        image,
        suite,
        controller.signal,
        async (detail) => {
          approved = await confirm(detail);
          check();
          return approved;
        },
      );
      check();
      if (results) plan.suiteFailed = results.after.status !== 'passed';
      return results;
    } catch (error) {
      const failure = controller.signal.aborted ? new Error('Project checks cancelled or timed out.') : error;
      if (!approved) throw failure;
      plan.suiteFailed = true;
      return { interrupted: failure instanceof Error ? failure.message : 'Project checks interrupted.' };
    } finally {
      clearTimeout(timer);
      this.running = undefined;
    }
  }
  async ask(req: ModelRequest): Promise<Answer> {
    if (this.running || this.writing) throw new Error('Another request is in progress.');
    validateRequest(req);
    const session = this.active();
    if (!session || session.project.id !== req.workspace) throw new Error('Reopen your workspace.');
    this.pending = undefined;
    const controller = (this.running = new AbortController());
    const timeout = setTimeout(() => controller.abort(), 90000);
    const checkRevision = pinRevision(session, this.active);
    const check = () => {
      if (controller.signal.aborted) throw new Error('Request cancelled or timed out.');
      checkRevision();
    };
    try {
      await session.query({ type: 'detail', path: req.path });
      for (const item of req.attachments ?? []) {
        check();
        const contents = (await session.query({
          type: 'source',
          path: item.path,
          start: item.start,
          count: item.text.split('\n').length,
        })) as string[];
        if (contents.join('\n') !== item.text)
          throw new Error('Attached lines changed. Refresh and select them again.');
      }
      let original = '';
      if (req.excerpt) {
        const count = req.excerpt.split('\n').length;
        const lines = (await session.query({
          type: 'source',
          path: req.path,
          start: req.start,
          count,
        })) as string[];
        if (lines.join('\n') !== req.excerpt) throw new Error('Preview changed. Refresh and try again.');
        original = readText(session.root, req.path);
      }
      check();
      const { edit, ...result } = await askProvider(req, controller.signal, async () => {
        await session.checkGeneration?.();
        check();
      });
      check();
      const answer: Answer = { ...result, findings: [] };
      for (const finding of result.findings) {
        try {
          const detail = (await session.query({ type: 'detail', path: finding.path })) as Detail;
          if (finding.line <= detail.lines) answer.findings.push(finding);
        } catch {
          /* A model citation outside the active index is never a link. */
        }
      }
      await session.checkGeneration?.();
      check();
      if (edit) {
        if (!req.excerpt || session.project.id === 'demo')
          answer.note = 'Edits require a shared excerpt from a writable workspace.';
        else {
          try {
            const { change, suggestion } = prepareEdit(
              session.root,
              req.path,
              req.excerpt,
              req.start,
              edit,
              original,
            );
            this.pending = {
              id: change.id,
              changes: [change],
              aliases: [],
              sessionRoot: session.root,
              checkRevision,
            };
            answer.suggestion = suggestion;
          } catch (e) {
            answer.note = e instanceof Error ? e.message : 'Could not validate the edit.';
          }
        }
      }
      return answer;
    } catch (e) {
      check();
      throw e;
    } finally {
      clearTimeout(timeout);
      this.running = undefined;
    }
  }
  async write(id: string, undo: boolean) {
    const current = this.active();
    const edit = undo ? this.undo : this.pending;
    if (
      !current ||
      current.project.id === 'demo' ||
      this.running ||
      this.writing ||
      !edit ||
      edit.sessionRoot !== current.root ||
      id !== (undo ? current.project.id : edit.id)
    )
      throw new Error('No matching edit. Ask for a new suggestion.');
    this.writing = true;
    try {
      const check = () => {
        if (isTrial(edit)) {
          if (!edit.verified || !this.repositories)
            throw new Error('Run a successful regression check on this proposal before applying it.');
          if (edit.suiteFailed)
            throw new Error('The project check failed or did not finish. Rerun it or revise the proposal.');
          trialFiles(this.repositories, edit);
        } else edit.checkRevision?.();
        for (const [i, alias] of edit.aliases.entries()) {
          if (this.repositories?.resolve(alias).root !== edit.changes[i].root)
            throw new Error('Repository changed. Reopen the investigation.');
        }
      };
      check();
      if (!(await this.confirm(this.describe(edit), undo))) return false;
      // Confirmation can outlive a commit by a different worker. Check each
      // participating cache before the final synchronous revision and file checks.
      if (!undo) await checkGenerations(current, isTrial(edit) ? edit.snapshots : []);
      if (current !== this.active() || edit !== (undo ? this.undo : this.pending))
        throw new Error('Workspace changed. No edit was applied.');
      check();
      const reverse = commitBatch(edit.changes, this.journal);
      this.undo = undo
        ? undefined
        : { id: edit.id, sessionRoot: edit.sessionRoot, changes: reverse, aliases: edit.aliases };
      this.pending = undefined;
      return true;
    } finally {
      this.writing = false;
    }
  }
}
