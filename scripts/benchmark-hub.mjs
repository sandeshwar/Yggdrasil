// Each checkout is read by an independent process using a private incremental cache.
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { hashed } from '../dist-electron/main/main/hub/access.js';
import { Client } from '../dist-electron/main/main/hub/client.js';
import { hubServer } from '../dist-electron/main/main/hub/server.js';
const roots = process.argv.slice(2).map((r) => realpathSync.native(r));
assert(
  roots.length > 0 && roots.length <= 4 && new Set(roots).size === roots.length,
  'Pass one to four distinct trusted checkouts.',
);
const temp = mkdtempSync(join(tmpdir(), 'team-benchmark-'));
const token = () => randomBytes(32).toString('base64url');
const access = token(),
  members = [],
  projects = {};
const config = roots.map((root, n) => {
  const project = 'project-' + n;
  projects[project] = 'reviewer';
  const key = token();
  members.push({ name: 'worker-' + n, projects: { [project]: 'publisher' }, tokenHash: hashed(key) });
  return { project, root, key };
});
members.push({ name: 'reader', tokenHash: hashed(access), projects });
const server = hubServer(join(temp, 'project.sqlite'), () => JSON.stringify({ retentionDays: 7, members }));
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  const reader = new Client({ endpoint, token: access, project: 'project-0' });
  for (const phase of ['cold', 'cached']) {
    const start = performance.now();
    const jobs = await Promise.all(
      config.map(async ({ project, root, key }) => {
        const path = join(temp, project + '.json');
        writeFileSync(path, JSON.stringify({ project, token: key, endpoint }), { mode: 0o600 });
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ['scripts/hub.mjs', 'publish', path, root],
          { timeout: 600000, env: { ...process.env, YGGDRASIL_CACHE_DIR: temp } },
        );
        return JSON.parse(stdout);
      }),
    );
    const elapsedMs = Math.round(performance.now() - start);
    const { projects } = await reader.search('', '');
    assert.equal(projects.length, roots.length);
    for (const job of jobs) {
      const p = projects.find((p) => p.id === job.project);
      assert.equal(p.revision, job.head);
      assert.equal(p.symbols, job.symbols);
      if (phase === 'cached') {
        assert.equal(job.reused, job.files);
        assert.equal(job.uploaded, 0);
      }
    }
    console.log(JSON.stringify({ phase, elapsedMs, jobs }));
  }
  const measures = [];
  for (let i = 0; i < 100; i++) {
    const now = performance.now();
    const result = await reader.search(['get', 's', 'test', 'z', 'flask'][i % 5], '');
    assert(result.hits.length <= 80);
    measures.push(performance.now() - now);
  }
  measures.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      queries: measures.length,
      medianMs: +measures[49].toFixed(2),
      p95Ms: +measures[94].toFixed(2),
      serverPeakMiB: Math.round(process.resourceUsage().maxRSS / 1024),
    }),
  );
} finally {
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
