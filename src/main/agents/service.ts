import { randomUUID } from 'node:crypto';
import { Session } from '../session.js';
import type { IndexStatus, Summary } from '../../shared/platform.js';
import { requiresSource, type Access, type AgentRead, type Command, type Reply } from './tools.js';
import { ReadQueue } from './queue.js';

export type AgentSession = Pick<
  Session,
  'agentRead' | 'checkGeneration' | 'load' | 'indexRevision' | 'status' | 'close'
>;
type Open = (observe: (state: IndexStatus, unchanged?: Summary) => void) => AgentSession;

export function openAgent(root: string, access: Access) {
  return new AgentService(
    access,
    (observe) =>
      new Session(
        { id: 'local', name: 'workspace', location: root },
        root,
        ':memory:',
        () => {},
        observe,
        undefined,
        access,
      ),
  );
}

export class AgentService {
  private readonly queue = new ReadQueue();
  private readonly session: AgentSession;
  private token = '';
  private summary?: Summary;
  private revision = -1;
  private scanned = 0;
  private loading = false;
  private closed = false;
  private failed = false;
  private limitedUntil = 0;
  private stale = 0;
  private partial = 0;
  private responseBytes = 0;
  private calls: Partial<Record<AgentRead['type'], number>> = {};
  constructor(
    readonly access: Access,
    open: Open,
  ) {
    this.session = open((state, unchanged) => this.observe(state, unchanged));
    this.refresh();
  }

  private observe(state: IndexStatus, unchanged?: Summary) {
    if (state.error) {
      this.failed = true;
      this.token = '';
      return;
    }
    if (state.workspace) this.publish(state.workspace.summary);
    else if (unchanged) {
      // A successful recovery needs a new pin even if the files are identical.
      if (this.failed || this.session.indexRevision !== this.revision) this.publish(unchanged);
      else this.scanned = Date.now();
    }
  }

  private publish(summary: Summary) {
    if (this.closed) return;
    this.summary = summary;
    this.revision = this.session.indexRevision;
    this.token = randomUUID();
    this.scanned = Date.now();
    this.failed = false;
    this.limitedUntil = 0;
  }

  private refresh() {
    if (this.loading || this.closed) return;
    this.loading = true;
    this.token = '';
    void this.session
      .load()
      .then(
        ({ summary }) => {
          this.publish(summary);
          if (this.session.status().limited) this.limitedUntil = performance.now() + 5000;
        },
        () => {
          this.failed = true;
        },
      )
      .finally(() => {
        this.loading = false;
      });
  }

  recordReply(reply: Reply) {
    if (reply.mode !== 'status') this.responseBytes += Buffer.byteLength(JSON.stringify(reply));
  }

  private status(): Reply {
    const { enabled, updating, watching, limited, error } = this.session.status();
    const state = this.closed
      ? 'closed'
      : this.loading || updating
        ? 'indexing'
        : this.failed || error || this.session.indexRevision !== this.revision
          ? 'unavailable'
          : 'ready';
    return {
      schemaVersion: 1,
      mode: 'status',
      snapshot: state === 'ready' ? this.token : '',
      partial: state !== 'ready' || limited || !!this.summary?.warnings?.length,
      truncated: false,
      reasons: [
        ...(limited ? ['limited_watch'] : []),
        ...(this.summary?.warnings?.length ? ['index_warnings'] : []),
      ],
      data: {
        state,
        ready: state === 'ready',
        enabled,
        watching,
        limited,
        scannedAt: this.scanned,
        files: this.summary?.files ?? 0,
        skipped: this.summary?.skipped ?? 0,
        warnings: this.summary?.warnings?.length ?? 0,
        capabilities: { ...this.access },
        metrics: {
          ...this.queue.stats,
          responseBytes: this.responseBytes,
          peakRssKiB: process.resourceUsage().maxRSS,
          stale: this.stale,
          partial: this.partial,
          calls: { ...this.calls },
        },
      },
    };
  }

  private pin(expected?: string) {
    if (this.closed) throw new Error('UNAVAILABLE');
    const state = this.session.status();
    if (this.loading || state.updating) throw new Error('NOT_READY');
    if (this.failed || state.error) throw new Error('UNAVAILABLE');
    if (this.session.indexRevision !== this.revision || (expected !== undefined && expected !== this.token))
      throw new Error('STALE_SNAPSHOT');
    return this.token;
  }
  async execute(command: Command, expected: string | undefined, signal: AbortSignal): Promise<Reply> {
    if (command.type === 'refresh') this.refresh();
    if (command.type === 'refresh' || command.type === 'status') return this.status();
    try {
      const snapshot = this.pin(expected);
      return await this.queue.submit(() => this.read(command, snapshot), signal);
    } catch (error) {
      // Include stale source reads and Git comparisons rejected in the worker.
      if (error instanceof Error && error.message === 'STALE_SNAPSHOT') this.stale++;
      throw error;
    }
  }

  private async read(command: AgentRead, snapshot: string): Promise<Reply> {
    this.pin(snapshot);
    const ensureWatch = () => {
      if (requiresSource(command) && this.session.status().limited && performance.now() >= this.limitedUntil)
        throw new Error('STALE_SNAPSHOT');
    };
    ensureWatch();
    this.calls[command.type] = (this.calls[command.type] ?? 0) + 1;
    const result = await this.session.agentRead(command);
    // A refresh may already own the worker. Do not queue a superseded check behind it.
    this.pin(snapshot);
    await this.session.checkGeneration();
    this.pin(snapshot);
    ensureWatch();
    if (this.session.status().limited) {
      result.partial = true;
      result.reasons.push('limited_watch');
    }
    if (result.partial) this.partial++;
    return {
      ...result,
      schemaVersion: 1,
      mode: command.type === 'changes' ? 'git' : 'static',
      snapshot,
    };
  }
  close() {
    this.closed = true;
    this.queue.close();
    return this.session.close();
  }
}
