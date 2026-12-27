#!/usr/bin/env node
import { randomBytes, createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { hubServer } from '../dist-electron/main/main/hub/server.js';
import { hashed } from '../dist-electron/main/main/hub/access.js';
import { Client, connection, privateFile } from '../dist-electron/main/main/hub/client.js';
import { catalogId, validDefinition } from '../dist-electron/main/shared/catalog.js';
import { WorkspaceIndex } from '../dist-electron/main/main/core/index.js';
import { reader, resolve as revision } from '../dist-electron/main/main/analysis/gitReader.js';
import { cacheFile } from './cache.mjs';

const [mode, location, arg, filter] = process.argv.slice(2);
const port = Number(process.env.YGGDRASIL_HUB_PORT || 7643);
const usage =
  'hub init NEW_DIRECTORY PROJECT | serve DIRECTORY | publish CONNECTION CHECKOUT | search CONNECTION NAME [PROJECT] | audit CONNECTION';
function commit(root) {
  return revision(reader(root), 'HEAD', 'checkout');
}

async function publish(config, root) {
  const client = new Client(config);
  const index = new WorkspaceIndex(root, cacheFile(root));
  const project = config.project;
  let generation;
  try {
    const head = commit(root);
    const summary = index.refresh();
    let expected = 0;
    const hash = createHash('sha256');
    for (const d of index.catalogDefinitions())
      if (validDefinition(d)) {
        expected++;
        hash.update(JSON.stringify(d));
      }
    const digest = hash.digest('hex');
    const updated = () => index.summary().updated !== summary.updated || commit(root) !== head;
    if (updated()) throw new Error('Checkout changed during publication.');

    const started = await client.send({
      kind: 'begin',
      project,
      revision: head,
      files: summary.files,
      expected,
      digest,
      partial: expected !== summary.symbols || !!summary.warnings?.length,
    });
    if (started?.unchanged && started.revision === head && started.symbols === expected) {
      console.log(
        JSON.stringify({
          project,
          head,
          files: summary.files,
          reused: summary.reused,
          symbols: expected,
          uploaded: 0,
        }),
      );
      return;
    }
    generation = started?.generation;
    if (typeof generation !== 'string' || generation.length !== 36) throw new Error('Invalid upload lease.');
    let offset = 0;
    const page = [];
    const sent = createHash('sha256');
    async function flush() {
      if (!page.length) return;
      const result = await client.send({ kind: 'append', project, generation, offset, definitions: page });
      offset += page.length;
      if (result?.offset !== offset) throw new Error('Incorrect upload acknowledgement.');
      page.length = 0;
    }
    for (const d of index.catalogDefinitions()) {
      if (!validDefinition(d)) continue;
      sent.update(JSON.stringify(d));
      page.push(d);
      if (page.length === 200) await flush();
    }
    await flush();
    if (offset !== expected || sent.digest('hex') !== digest || updated())
      throw new Error('Checkout or index changed. Rerun on an isolated snapshot.');
    const saved = await client.send({ kind: 'commit', generation, project });
    if (saved?.revision !== head || saved.symbols !== offset)
      throw new Error('Incorrect publication acknowledgement.');
    generation = undefined;
    console.log(
      JSON.stringify({
        project,
        head,
        files: summary.files,
        reused: summary.reused,
        symbols: offset,
        uploaded: offset,
      }),
    );
  } finally {
    index.close();
    if (typeof generation === 'string')
      await client.send({ kind: 'abort', project, generation }).catch(() => {});
    client.close();
  }
}
async function main() {
  if (!location || !Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error(usage);
  if (mode === 'init') {
    if (!catalogId(arg)) throw new Error(usage);
    const dir = resolve(location);
    mkdirSync(dir, { mode: 0o700 });
    const save = (file, value) =>
      writeFileSync(join(dir, file), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    const members = ['reviewer', 'publisher'].map((role) => {
      const token = randomBytes(32).toString('base64url');
      save(role + '.json', { endpoint: 'http://127.0.0.1:' + port, token, project: arg });
      return { name: role, tokenHash: hashed(token), projects: { [arg]: role } };
    });
    save('access.json', { retentionDays: 30, members });
    console.log(
      'Created private access policy, reviewer.json and publisher.json. Protect both connection files.',
    );
  } else if (mode === 'serve') {
    const dir = realpathSync.native(location);
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077)))
      throw new Error('Use a private service directory.');
    const db = join(dir, 'team.sqlite');
    for (const suffix of ['', '-wal', '-shm']) {
      const item = lstatSync(db + suffix, { throwIfNoEntry: false });
      if (item && (!item.isFile() || item.nlink !== 1)) throw new Error('Invalid storage path.');
    }
    const server = hubServer(db, () => privateFile(join(dir, 'access.json'), 1048576));
    server.listen(port, '127.0.0.1', () => console.log('Team service listening on 127.0.0.1:' + port));
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
  } else if (mode === 'publish' && arg) {
    const root = realpathSync.native(arg);
    await publish(connection(location, [root]), root);
  } else if (mode === 'search' && arg) {
    console.log(JSON.stringify(await new Client(connection(location)).search(arg, filter || '')));
  } else if (mode === 'audit') {
    const config = connection(location);
    console.log(JSON.stringify(await new Client(config).send({ kind: 'audit', project: config.project })));
  } else throw new Error(usage);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
