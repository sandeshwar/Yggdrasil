import { allEvents, type ActivityLog } from '../../shared/activity';
import type { Workspace } from '../../shared/platform';
import { sessionStore } from '../session';

export type LiveReplay = ActivityLog & { source: 'feed' | 'recording' | 'mixed' };
export type ReplaySession = {
  source: LiveReplay['source'] | 'import';
  log: ActivityLog;
  index: number;
  filters: typeof allEvents;
};

export const replays = sessionStore<ReplaySession>();

export function stageReplay(workspace: Workspace, { source, ...log }: LiveReplay) {
  replays.set(workspace, { source, log, index: 0, filters: allEvents });
}
