import type { FeedAction, FeedSnapshot } from '../../shared/live';
import { api, message } from '../ui';

type View = {
  snapshot?: FeedSnapshot;
  credential?: FeedSnapshot['credential'];
  pending?: FeedAction['kind'];
  error?: string;
  readError?: string;
  cleared?: boolean;
};

// Owned by one Workbench. A tab switch can unmount the panel between approval
// and delivery. Keep the handoff in this session, never in replay or storage.
export class LiveFeed {
  private view: View = {};
  private sequence = 0;
  private refreshPending = false;
  private issuance?: Promise<FeedSnapshot>;
  private notify?: () => void;
  constructor(readonly id: string) {}

  read = () => this.view;
  subscribe = (notify: () => void) => {
    this.notify = notify;
    const off = api().feed!.onChange((key) => {
      if (key === this.id) void this.run({ kind: 'snapshot' });
    });
    void this.run({ kind: 'snapshot' });
    return () => {
      off();
      this.notify = undefined;
      if (!this.view.pending) this.sequence++;
      // Recheck the listener and actor before rendering any retained key.
      this.view = { ...this.view, snapshot: undefined };
    };
  };

  private update(change: Partial<View>) {
    this.view = { ...this.view, ...change };
    this.notify?.();
  }

  dismiss = () => this.update({ credential: undefined });

  // The lightweight indicator continues observing expiry while Live is closed.
  stopped() {
    if (!this.notify && !this.view.pending && this.view.credential) this.dismiss();
  }

  run = async (action: FeedAction) => {
    const modifying = action.kind !== 'snapshot';
    if (this.view.pending) {
      if (!modifying) this.refreshPending = true;
      // Clear closes the listener and invalidates in-flight approvals in main.
      // Send it immediately. An older result must never undo the clear.
      if (action.kind !== 'clear' || this.view.pending === 'clear') return;
    }
    const token = ++this.sequence;
    if (modifying)
      this.update({ pending: action.kind, error: undefined, readError: undefined, cleared: false });
    try {
      const request = api().feed!.request({ ...action, workspace: this.id });
      if (action.kind === 'issue') this.issuance = request;
      const { credential, ...snapshot } = await request;
      if (token !== this.sequence) return;
      const previous = this.view.credential;
      const keep =
        previous && snapshot.endpoint && snapshot.agents.some((a) => a.actor === previous.actor && a.enabled);
      this.update({
        snapshot: this.notify ? snapshot : undefined,
        credential: credential ?? (keep ? previous : undefined),
        readError: undefined,
        cleared: action.kind === 'clear' || (!modifying && this.view.cleared && !snapshot.endpoint),
      });
    } catch (error) {
      if (token !== this.sequence) return;
      this.update(modifying ? { error: message(error) } : { readError: message(error) });
      // A rejected clear may have left the original approval in force. Recover
      // its one-time reply and check the current listener before displaying it.
      if (action.kind === 'clear' && this.issuance) {
        const grant = await this.issuance.catch(() => undefined);
        if (grant?.credential) this.update({ credential: grant.credential, snapshot: undefined });
        this.refreshPending = true;
      }
    } finally {
      if (modifying && token === this.sequence) {
        this.issuance = undefined;
        this.update({ pending: undefined });
        if (this.refreshPending) {
          this.refreshPending = false;
          if (this.notify) void this.run({ kind: 'snapshot' });
        }
      }
    }
  };
}
