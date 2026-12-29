import type { Session } from '../session.js';
import type { Repositories } from './repositories.js';
import { samePackageMappings } from '../../shared/repositories.js';

// A different worker can commit without advancing this session's local
// revision. Query each participating cache after an asynchronous wait, then
// repeat the synchronous revision and file checks before using the result.
export async function checkGenerations(primary: Session, snapshots: readonly { session: Session }[] = []) {
  const sessions = new Set([primary, ...snapshots.map(({ session }) => session)]);
  await Promise.all([...sessions].map((session) => session.checkGeneration?.()));
}

// Keep the original session as well as its counter. A replacement worker can
// have the same revision, and idle reconciliations do not advance the counter.
export function pinRevision(
  session: Session,
  active: () => Session | undefined = () => session,
  message = 'Evidence changed. Refresh and review the source again.',
) {
  const revision = session.indexRevision;
  return () => {
    if (active() !== session || session.indexRevision !== revision) throw new Error(message);
    // A worker can be reconciling newer evidence before its reply advances
    // indexRevision. A no-op completion leaves this pin usable on retry.
    if (session.status?.().updating) throw new Error('Wait for indexing to finish and try again.');
  };
}

export function pinRepositories(repos: Repositories, aliases?: string[]) {
  const listed = repos.list({ forVerification: true });
  const participants = new Set(aliases ?? listed.map(({ alias }) => alias));
  const checks = [...participants].map((alias) =>
    pinRevision(repos.resolve(alias), () => repos.resolve(alias)),
  );
  // All aliases can affect resolution, including a previously unrelated
  // checkout acquiring a duplicate package name.
  function checkRevision() {
    const current = repos.list({ forVerification: true });
    if (!samePackageMappings(listed, current))
      throw new Error('Package resolution changed. Review the source again.');
    for (const check of checks) check();
  }
  return { listed, checkRevision };
}
