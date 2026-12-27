import type { Session } from '../session.js';
import type { Answer, ModelRequest } from '../../shared/assistant.js';
import type { Detail } from '../../shared/platform.js';
import { readText } from '../core/files.js';
import { askProvider, validateRequest } from './provider.js';
import { commitEdit, prepareEdit, type Change } from './edits.js';

export class AssistantController {
  private running?: AbortController;
  private pending?: Change;
  private undo?: Change;
  private writing = false;
  constructor(
    private active: () => Session | undefined,
    private confirm: (file: string, undo: boolean) => Promise<boolean>,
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
    if (session?.project.id === workspace && session.root === this.undo?.root) return this.undo?.file;
  }
  async ask(req: ModelRequest): Promise<Answer> {
    if (this.running || this.writing) throw new Error('Another request is in progress.');
    validateRequest(req);
    const session = this.active();
    if (!session || session.project.id !== req.workspace) throw new Error('Reopen your workspace.');
    this.pending = undefined;
    const controller = (this.running = new AbortController());
    const timeout = setTimeout(() => controller.abort(), 90000);
    const check = () => {
      if (this.active() !== session || controller.signal.aborted)
        throw new Error('Request cancelled or timed out.');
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
      const { edit, ...result } = await askProvider(req, controller.signal);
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
            this.pending = change;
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
      edit.root !== current.root ||
      id !== (undo ? current.project.id : edit.id)
    )
      throw new Error('No matching edit. Ask for a new suggestion.');
    this.writing = true;
    try {
      if (!(await this.confirm(edit.file, undo))) return false;
      if (current !== this.active() || edit !== (undo ? this.undo : this.pending))
        throw new Error('Workspace changed. No edit was applied.');
      const reverse = commitEdit(edit);
      this.undo = undo ? undefined : reverse;
      this.pending = undefined;
      return true;
    } finally {
      this.writing = false;
    }
  }
}
