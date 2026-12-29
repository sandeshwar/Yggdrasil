'use strict';

const { isDeepStrictEqual } = require('node:util');
const { connect, stale, UserError } = require('./client.cjs');
const { settings, citations, relativePath } = require('./files.cjs');
const { referenceProvider, symbolAt } = require('./references.cjs');

function plain(text, limit = 140) {
  return typeof text === 'string'
    ? text
        .slice(0, limit)
        .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replaceAll('$(', '$ (')
    : '';
}

function limits(result) {
  return [
    result.partial && 'partial',
    result.truncated && 'truncated',
    ...result.reasons.map((reason) => plain(reason, 40)),
  ]
    .filter(Boolean)
    .join(' · ');
}

function summary(status) {
  const date = status.data.scannedAt;
  return [
    'Yggdrasil',
    Number.isSafeInteger(date) && 'indexed ' + new Date(date).toLocaleTimeString(),
    'snapshot ' + plain(status.snapshot, 8),
    limits(status),
  ]
    .filter(Boolean)
    .join(' · ');
}

function staticRows(result, proofs, source, baseline) {
  const { data } = result;
  const rows = [];
  for (const item of data.items.slice(0, 50)) {
    try {
      if (result.mode === 'git' && (!item.indexed || item.binary || item.status === 'D')) continue;
      const citation = proofs.cite(item);
      const info = [
        plain(item.role),
        item.typeOnly && 'type only',
        plain(item.kind),
        plain(item.name),
        plain(item.status),
        Array.isArray(item.evidence) && item.evidence.map((reason) => plain(reason, 40)).join(', '),
        item.uncertain && 'possible helper',
        Number.isInteger(item.depth) && 'depth ' + item.depth,
        source &&
          plain(
            item.start && typeof item.text === 'string'
              ? item.text.split('\n')[citation.line - item.start]
              : item.text,
          ),
      ].filter(Boolean);
      rows.push({ ...citation, detail: info.join(' · ') });
      if (!baseline.has(item.path)) baseline.set(item.path, new Set());
      baseline.get(item.path).add(citation.line);
    } catch {
      // Retain independent static evidence if a single citation cannot be checked.
    }
  }
  const count = data.candidates ?? data.total ?? data.items.length;
  const notice = (current) =>
    [
      current.length + ' of ' + (data.lowerBound ? 'at least ' : '') + count,
      count > current.length && count - current.length + ' omitted',
      data.items.length > current.length && 'unverified locations',
      limits(result),
    ]
      .filter(Boolean)
      .join(' · ');
  return { rows, notice };
}

async function pick(vscode, title, sections, proofs) {
  const items = [];
  const targets = new Map();
  // An earlier result may have changed during a later tool or provider call.
  const verified = new Map();
  for (const section of sections) {
    const rows = section.rows.filter(({ file }) => {
      if (!verified.has(file)) {
        try {
          proofs.verify(file);
          verified.set(file, true);
        } catch {
          verified.set(file, false);
        }
      }
      return verified.get(file);
    });
    const { label, notice } = section;
    const counts = typeof notice === 'function' ? notice(rows) : notice;
    items.push({
      kind: vscode.QuickPickItemKind.Separator,
      label: rows.length ? label + ' · ' + counts : label,
    });
    if (!rows.length) items.push({ label: counts, alwaysShow: true });
    for (const row of rows) {
      const item = {
        label: plain(row.file.path, 4096) + ':' + row.line,
        description: label,
        detail: row.detail,
      };
      targets.set(item, row);
      items.push(item);
    }
  }
  const selected = await vscode.window.showQuickPick(items, {
    title,
    placeHolder: 'Choose a citation to open its saved location',
    matchOnDetail: true,
    matchOnDescription: true,
  });
  return targets.get(selected);
}

async function ready(vscode, call, refresh) {
  const initial = await call(refresh ? 'ygg_refresh' : 'ygg_status');
  if (initial.data.ready) return initial;
  return vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Yggdrasil is indexing this folder',
      cancellable: true,
    },
    async (_, token) => {
      let status = initial;
      while (!token.isCancellationRequested) {
        if (status.data.state === 'unavailable')
          throw new UserError('Index unavailable. Try Refresh the Index.');
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (token.isCancellationRequested) return;
        status = await call('ygg_status');
        if (status.data.ready && !token.isCancellationRequested) return status;
      }
    },
  );
}

async function input(vscode, action, policy) {
  const { window } = vscode;
  if (action === 'refresh') return {};
  if (action === 'changes') {
    if (!policy.git) throw new UserError('Enable yggdrasil.allowGit in User Settings to review changes.');
    const scope = await window.showQuickPick(['unstaged', 'staged', 'committed'], {
      title: 'Select Git comparison',
    });
    return scope && { scope };
  }
  if (action === 'search') {
    const mode = await window.showQuickPick(
      policy.source ? ['symbols', 'files', 'text'] : ['symbols', 'files'],
      { title: 'Search the Yggdrasil index' },
    );
    if (!mode) return;
    const query = await window.showInputBox({
      prompt: 'Search ' + mode,
      validateInput: (value) =>
        !value.trim() ||
        value.length > 256 ||
        /[\x00-\x1f\x7f]/.test(value) ||
        (mode === 'text' && [...value].length < 3)
          ? 'Enter a single line up to 256 characters. Text needs at least three characters.'
          : undefined,
    });
    return query && { mode, query };
  }
  if (action === 'references' && !policy.language)
    throw new UserError('Enable yggdrasil.languageEvidence in User Settings to use trusted providers.');
  const editor = window.activeTextEditor;
  const doc = editor?.document;
  const path = relativePath(vscode, policy.root, doc?.uri);
  if (!path || doc.isDirty) throw new UserError('Open a saved, local workspace file to inspect it.');
  const position = editor.selection.active;
  const version = doc.version;
  const symbol = symbolAt(doc, position);
  const task = await window.showInputBox({
    prompt: 'What are you investigating?',
    value: symbol?.name ?? path.slice(-256),
    validateInput: (value) =>
      !value.trim() || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)
        ? 'Enter a single line up to 256 characters.'
        : undefined,
  });
  if (!task) return;
  return { path, line: position.line + 1, symbol, doc, version, task };
}

async function inspect(vscode, session, call, references, action, args, status) {
  const { policy, cutoff } = session;
  const { snapshot } = status;
  const proofs = citations(vscode, policy, cutoff);
  const baseline = new Map();
  const sections = [];
  let origin;
  let comparison;

  function ensureCurrent() {
    session.check();
    if (origin) proofs.verify(origin);
  }
  async function read(tool, params) {
    ensureCurrent();
    const result = await call(tool, { ...params, expectedSnapshot: snapshot });
    if (result.snapshot !== snapshot) throw stale();
    return result;
  }
  async function fresh() {
    const current = await call('ygg_status');
    if (!current.data.ready || current.snapshot !== snapshot) throw stale();
    ensureCurrent();
  }
  function add(label, result) {
    sections.push({ label, ...staticRows(result, proofs, policy.source, baseline) });
  }
  if (action === 'search') {
    add('Static ' + args.mode, await read('ygg_search', args));
  } else if (action === 'changes') {
    const result = await read('ygg_changes', args);
    comparison = result.data.comparison;
    if (typeof comparison !== 'string' || !comparison || result.data.scope !== args.scope) throw stale();
    add('Git ' + args.scope + ' · open working file', result);
  } else {
    const { task, path, line, symbol, doc, version } = args;
    origin = proofs.capture(path);
    if (origin.pin?.doc !== doc || origin.pin.version !== version) throw stale();
    const focus = policy.source && symbol && [...symbol.name].length >= 3 ? { focus: symbol.name } : {};
    const context = await read('ygg_context', {
      task,
      path,
      line,
      ...focus,
      ...(policy.source && { includeSource: true }),
    });
    add('Static context', context);
    add('Candidate tests', await read('ygg_tests', { path, ...focus }));
    if (action === 'references') {
      const lookup = async (path) => {
        const result = await read('ygg_search', { mode: 'files', query: path });
        return result.data.items.some((item) => item.path === path);
      };
      const evidence = await references({
        root: policy.root,
        origin,
        symbol,
        proofs,
        baseline,
        lookup,
        ensureCurrent,
      });
      sections.push({ label: 'VS Code references · ' + plain(doc.languageId), ...evidence });
    }
  }

  await fresh();
  const selected = await pick(vscode, summary(status), sections, proofs);
  if (!selected) return;
  const { file, line, column } = selected;
  async function recheck() {
    if (comparison) {
      const result = await read('ygg_changes', { ...args, expectedComparison: comparison });
      if (result.data.comparison !== comparison) throw stale();
    }
    await fresh();
  }

  await recheck();
  proofs.verify(file);
  const doc = await vscode.workspace.openTextDocument(file.uri);
  const pin = file.pin ?? { doc, version: doc.version };
  if (pin.doc !== doc) throw stale();
  await recheck();
  proofs.verify(file, pin);
  if (line > doc.lineCount || column > doc.lineAt(line - 1).text.length) throw stale();
  const position = new vscode.Position(line - 1, column);
  await vscode.window.showTextDocument(doc, { selection: new vscode.Range(position, position) });
}

function register(vscode, context, create = connect) {
  const references = referenceProvider(vscode);
  let session;
  let busy = false;
  let generation = 0;
  function reset() {
    generation++;
    session?.client.dispose();
    session = undefined;
  }
  function authorize(expected) {
    try {
      const policy = settings(vscode);
      if (expected && !isDeepStrictEqual(policy, expected)) throw stale();
      return policy;
    } catch (error) {
      reset();
      throw error;
    }
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    try {
      const policy = authorize();
      // A picker can outlive the folder, settings or extension that opened it.
      const started = generation;
      const args = await input(vscode, action, policy);
      if (!args || generation !== started) return;
      authorize(policy);
      if (session && (session.client.closed || !isDeepStrictEqual(session.policy, policy))) reset();
      if (!session) {
        const cutoff = Date.now();
        const client = create(policy);
        session = {
          policy,
          client,
          cutoff,
          check() {
            if (session?.client !== client || client.closed) throw stale();
            authorize(policy);
          },
        };
        await client.initialize();
      }
      const current = session;
      async function call(tool, params) {
        current.check();
        const response = await current.client.call(tool, params);
        current.check();
        return response;
      }
      const refresh = action === 'refresh';
      // A refresh can coalesce with a scan already in progress. Only advance
      // the cutoff when the host could start a new scan.
      const alreadyIndexing = refresh && (await call('ygg_status')).data.state === 'indexing';
      const before = alreadyIndexing ? current.cutoff : Date.now();
      const status = await ready(vscode, call, refresh);
      if (!status) return;
      if (refresh) {
        current.cutoff = before;
        return vscode.window.showInformationMessage(summary(status));
      }
      await inspect(vscode, current, call, references, action, args, status);
    } catch (error) {
      vscode.window.showWarningMessage(
        error instanceof UserError
          ? error.message
          : 'Could not verify saved evidence. Check your folder, save files and refresh the index.',
      );
    } finally {
      busy = false;
    }
  }
  context.subscriptions.push(
    { dispose: reset },
    vscode.workspace.onDidChangeWorkspaceFolders(reset),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('yggdrasil')) reset();
    }),
  );
  for (const action of ['inspect', 'search', 'references', 'changes', 'refresh'])
    context.subscriptions.push(vscode.commands.registerCommand('yggdrasil.' + action, () => run(action)));
}

exports.activate = (context) => register(require('vscode'), context);
exports.register = register;
