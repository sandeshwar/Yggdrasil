import type { Workspace } from '../shared/platform.js';
import type { Repositories } from './assistant/repositories.js';
import type { Session } from './session.js';

// Before activation we can discard a cancelled candidate. Once the primary
// worker is live, keep it and report any unfinished linked work on its latest snapshot.
export class OpenRequest {
  pending?: Session;
  linkedChanged = false;
  cancelled = false;
  latest?: Workspace;
  private refreshing?: Repositories;
  private warning?: string;

  cancel() {
    this.cancelled = true;
    this.pending?.cancel();
    this.refreshing?.cancel();
  }

  async bind(repositories: Repositories, workspace: Workspace, refresh: boolean) {
    try {
      await repositories.bind(workspace);
      if (refresh && !this.cancelled) {
        this.refreshing = repositories;
        await repositories.refreshAll(() => this.cancelled);
      }
    } catch (error) {
      this.warning = error instanceof Error ? error.message : 'Linked repositories unavailable.';
    } finally {
      this.refreshing = undefined;
      if (refresh && this.cancelled)
        this.warning =
          'Primary index refreshed. Linked refresh cancelled. Some linked indexes may be out of date.';
    }
  }

  result(primary: Workspace): Workspace {
    const workspace = this.latest ?? primary;
    if (!this.warning) return workspace;
    const { summary } = workspace;
    return { ...workspace, summary: { ...summary, warnings: [...(summary.warnings ?? []), this.warning] } };
  }
}
