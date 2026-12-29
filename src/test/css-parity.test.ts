// @vitest-environment node
import { Buffer, File as NodeFile } from 'node:buffer';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { cssParity as agentCssParity } from '../main/agents/cssParity';
import { auditCss } from '../main/analysis/cssParity';
import { WorkspaceIndex } from '../main/core/index';
import { validate } from '../main/validation';
import { select } from '../renderer/browser/files';
import { MemoryIndex } from '../renderer/browser/memory';
import { MAX_BYTES } from '../shared/exclusions';
import { cssLimits } from '../shared/cssParity/audit';
import { rules } from '../shared/cssParity/rules';
import { browserProject, desktopProject } from './indexFixtures';

it('keeps the UI and MCP rule catalog in sync with the bundled engine and its source', () => {
  const engine = new WebAssembly.Module(readFileSync('src/shared/cssParity/engine.wasm'));
  expect(WebAssembly.Module.imports(engine)).toEqual([]);
  const config = readFileSync('tools/css-parity/src/config.rs', 'utf8');
  const ids = Array.from(config.matchAll(/\bid:\s*"([a-z-]+)"/g), (match) => match[1]);
  expect(ids.sort()).toEqual(Object.keys(rules).sort());
  const settings = Object.fromEntries(ids.map((id) => [id, 'off']));
  desktopProject(
    {
      'css-parity.config.json': JSON.stringify({ rules: settings }),
      'button.css': '.btn { color: red !important; padding: 13px }',
    },
    (index) => {
      expect(auditCss(index, '').findings).toEqual([]);
    },
  );
});

const fixture = {
  'theme.css': ':root { --brand: #3b82f6; }',
  'app/card.css': '/* café */\r.card {\r  color: #3b82f6;\r  background: var(--missing);\r}',
  'app/page.tsx': 'export const Page = () => <div className="p-[13px]" style={{ color: "red" }} />;',
  'app/form.sass': '.button\n  z-index: 99999',
  'skip.min.css': '.skip { color: red }',
  'types.d.ts': 'type Color = string;',
};

it('uses the same engine over desktop and browser snapshots with navigable locations and previews', async () => {
  const browser = await browserProject(fixture);
  await browser.loadCssParity();
  desktopProject(fixture, (index, root) => {
    const report = auditCss(index, '');
    expect(report).toEqual(browser.execute({ type: 'cssParity', dir: '' }));
    expect(report.summary).toMatchObject({ filesScanned: 4, stylesheetsScanned: 3, markupFilesScanned: 1 });
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: 'app/card.css',
          ruleId: 'undefined-var',
          line: 4,
          severity: 'error',
        }),
        expect.objectContaining({ file: 'app/page.tsx', ruleId: 'tailwind-arbitrary-value' }),
        expect.objectContaining({ file: 'app/form.sass', ruleId: 'z-index-chaos', line: 2 }),
        expect.objectContaining({
          file: 'app/card.css',
          ruleId: 'hardcoded-color',
          line: 3,
          patch: expect.objectContaining({ oldText: '#3b82f6', newText: 'var(--brand)' }),
        }),
      ]),
    );
    expect(report).not.toHaveProperty('instructionsForAgent');
    for (const finding of report.findings) {
      expect(finding).not.toHaveProperty('context');
      expect(index.source(finding.file, finding.line, 1)).toHaveLength(1);
    }
    expect(readFileSync(join(root, 'app/card.css'), 'utf8')).toBe(fixture['app/card.css']);
    expect(JSON.stringify(report)).not.toContain(root);
  });
});

it('scopes cross-file evidence, handles empty folders and observes stale file stamps', () => {
  desktopProject(
    {
      ...fixture,
      'app/package.json': '{}',
      'apple/outside.css': '.other { color: var(--absent) }',
    },
    (index, root) => {
      const scoped = auditCss(index, 'app');
      expect(scoped.summary.filesScanned).toBe(3);
      expect(scoped.findings.every((f) => f.file.startsWith('app/'))).toBe(true);
      expect(auditCss(index, 'unknown').summary.filesScanned).toBe(0);
      const report = auditCss(index, '');
      expect(
        report.findings.find((f) => f.ruleId === 'hardcoded-color' && f.file === 'app/card.css'),
      ).toMatchObject({ patch: null });
      writeFileSync(join(root, 'app/card.css'), '.edited {}');
      expect(() => auditCss(index, 'app')).toThrow(/changed/);
    },
  );
});

it('honors suppressions, severity settings, ignored files and indexed DTCG token suggestions', () => {
  desktopProject(
    {
      'css-parity.config.json': JSON.stringify({
        tokenFiles: ['theme/tokens.json'],
        ignorePatterns: ['unused/**'],
        rules: { 'hardcoded-color': 'error' },
      }),
      'theme/tokens.json': '{"brand":{"primary":{"$value":"#3b82f6"}}}',
      'unused/panel.css': '.unused { color: var(--oops) }',
      'card.css': '/* css-parity-ignore-next-line hardcoded-color */\n.a{color:red}\n.b{color:#3b82f6}',
    },
    (index) => {
      const report = auditCss(index, '');
      expect(report.summary.filesScanned).toBe(1);
      expect(report.findings).toHaveLength(1);
      expect(report.findings[0]).toMatchObject({
        ruleId: 'hardcoded-color',
        severity: 'error',
        line: 3,
        patch: null,
        expected: expect.stringContaining('brand'),
      });
    },
  );
});

it('rejects non-indexed token paths, malformed settings and unsupported IPC options', () => {
  for (const dir of ['..', '../private', 'app//x', '/absolute', 'C:\\outside'])
    expect(() => validate({ type: 'cssParity', dir })).toThrow();
  expect(() => validate({ type: 'cssParity', dir: '', fix: true })).toThrow();
  for (const config of ['{', '{"tokenFiles":["../private.json"]}', '{"rules":{"not-a-rule":"error"}}']) {
    desktopProject({ 'css-parity.config.json': config, 'a.css': '.a { color: red }' }, (index) => {
      expect(() => auditCss(index, '')).toThrow();
    });
  }
});

it('labels input omissions and caps the result without changing aggregate counts', () => {
  desktopProject(
    {
      'large.css': ' '.repeat(cssLimits.file + 1),
      'many.css': Array.from({ length: 510 }, (_, i) => '.s' + i + ' { color: red; }').join('\n'),
    },
    (index) => {
      const report = auditCss(index, '');
      expect(report.partial).toBe(true);
      expect(report.warnings.join(' ')).toContain('omitted');
      expect(report.summary).toMatchObject({ filesScanned: 1, totalFindings: 510, truncated: true });
      expect(report.findings).toHaveLength(500);
    },
  );
});

it('resolves the renderer runtime palette without masking misspellings on either host', async () => {
  const files = {
    'renderer/Appearance.tsx': readFileSync('src/renderer/Appearance.tsx', 'utf8'),
    'renderer/theme.ts': readFileSync('src/renderer/theme.ts', 'utf8'),
    'renderer/card.css': [
      '.card { color: var(--ink); background: var(--paper); border-color: var(--outline) }',
      '.muted { color: var(--dim); background: var(--panel); border-color: var(--secondary) }',
      '.selected { color: var(--inverse); background: var(--signal); border-color: var(--caller) }',
      '.typo { color: var(--inkk) }',
    ].join('\n'),
  };
  const browser = await browserProject(files);
  await browser.loadCssParity();
  desktopProject(files, (index, root) => {
    const report = auditCss(index, 'renderer');
    expect(report).toEqual(browser.execute({ type: 'cssParity', dir: 'renderer' }));
    expect(report.findings.filter((f) => f.ruleId === 'undefined-var')).toEqual([
      expect.objectContaining({ file: 'renderer/card.css', line: 4, severity: 'error' }),
    ]);

    // Renaming a key in both schemes must invalidate the previously resolved name.
    const palette = files['renderer/theme.ts'].replace(/\bink:/g, 'renamedInk:');
    writeFileSync(join(root, 'renderer/theme.ts'), palette);
    index.refresh();
    const updated = auditCss(index, 'renderer');
    expect(
      updated.findings
        .filter((f) => f.ruleId === 'undefined-var')
        .map((f) => f.actual)
        .sort(),
    ).toEqual(['var(--ink)', 'var(--inkk)']);
  });
});

const ink = ':root { --ink: red; }';
const card = '.card { color: red; }';

it.each([
  "export const palette = { ink: 'blue', paper: 'yellow' };",
  "const palette = { ink: 'blue', paper: 'yellow' }; export { palette };",
])('checks runtime overrides and typos for %s', async (palette) => {
  const files = {
    'colors.js': palette,
    'app.js': `import { palette } from './colors.js';
      for (const [key, value] of Object.entries(palette)) {
        document.documentElement.style.setProperty('--' + key, value);
      }`,
    'main.css': [ink, card, '.card { background: var(--paper); border-color: var(--paperr); }'].join('\n'),
  };
  const browser = await browserProject(files);
  await browser.loadCssParity();
  desktopProject(files, (index) => {
    const report = auditCss(index, '');
    expect(browser.execute({ type: 'cssParity', dir: '' })).toEqual(report);
    expect(report).toMatchObject({ partial: false, summary: { autoFixable: 0 } });
    expect(report.findings.find((f) => f.ruleId === 'hardcoded-color')).toMatchObject({
      confidence: 'high',
      patch: null,
    });
    expect(report.findings.filter((f) => f.ruleId === 'undefined-var').map((f) => f.actual)).toEqual([
      'var(--paperr)',
    ]);
  });
});

it.each(['print', 'screen'])('restricts style elements and nested media rules to %s', (media) => {
  for (const style of [
    `<style media="${media}">${ink}</style>`,
    `<style>@media ${media} { ${ink} }</style>`,
  ]) {
    desktopProject({ 'index.html': `${style}\n<style>${card}</style>` }, (index) => {
      const report = auditCss(index, '', { ruleId: 'hardcoded-color' });
      expect(report).toMatchObject({
        partial: false,
        summary: { autoFixable: 0 },
        findings: [{ line: 2, actual: 'red', patch: null }],
      });
      expect(report.findings[0].confidence).not.toBe('exact');
    });
  }
});

it.each([
  ['"./tokens.css" print', false],
  ['url(./tokens.css) layer(base) supports(display: grid)', false],
  ['"./tokens.css"', true],
  ['url("./tokens.css") layer(base) all', true],
] as const)('checks token availability for @import %s', (source, available) => {
  desktopProject({ 'main.css': `@import ${source};\n${card}`, 'tokens.css': ink }, (index) => {
    const report = auditCss(index, '', { ruleId: 'hardcoded-color' });
    expect(report).toMatchObject({
      partial: false,
      summary: { filesScanned: 2, autoFixable: Number(available) },
      findings: [{ file: 'main.css', line: 2, actual: 'red', autoFixable: available }],
    });
    const finding = report.findings[0];
    expect(finding.confidence === 'exact').toBe(available);
    if (available) expect(finding.patch).toMatchObject({ oldText: 'red', newText: 'var(--ink)' });
    else expect(finding.patch).toBeNull();
  });
});

it('withholds inherited colors for both JavaScript and CSS property registrations', () => {
  const css = `${ink}\n${card}`;
  const registration = '@property --ink { syntax: "<color>"; inherits: false; initial-value: blue; }';
  const script =
    "CSS.registerProperty({name: '--ink', syntax: '<color>', inherits: false, initialValue: 'blue'});";
  const fixtures: Record<string, string>[] = [
    { 'main.css': css, 'app.js': script },
    { 'main.css': `${registration}\n${css}` },
  ];
  for (const files of fixtures) {
    desktopProject(files, (index) => {
      const report = auditCss(index, '', { ruleId: 'hardcoded-color' });
      expect(report).toMatchObject({
        partial: false,
        summary: { autoFixable: 0 },
        findings: [{ actual: 'red', autoFixable: false, patch: null }],
      });
      expect(report.findings[0].confidence).not.toBe('exact');
    });
  }
});

it('distinguishes displayed var() examples from inline style and SVG references', () => {
  desktopProject(
    {
      'index.html': [
        '<button title="Example: var(--accent)" data-example="var(--brand)">Help</button>',
        '<button style="color:var(--accent)">Help</button>',
        '<svg><rect fill="var(--brand)" width="1" height="1"/></svg>',
      ].join('\n'),
      'app.js': "document.querySelector('.card').textContent = 'Try var(--brand) here';",
    },
    (index) => {
      expect(auditCss(index, '', { ruleId: 'undefined-var' })).toMatchObject({
        partial: false,
        findings: [
          { file: 'index.html', line: 2, actual: 'var(--accent)' },
          { file: 'index.html', line: 3, actual: 'var(--brand)' },
        ],
      });
    },
  );
});

it('selects locations before the 500 finding cap and preserves full counts on both hosts', async () => {
  const files = {
    'a.css': '.a { color: var(--missing) }\n'.repeat(510),
    'z.css': '.late { margin: 13px }\n.other { color: var(--optional, inherit) }',
  };
  const browser = await browserProject(files);
  await browser.loadCssParity();
  desktopProject(files, (index) => {
    const base = auditCss(index, '');
    expect(base.summary).toMatchObject({ totalFindings: 512, truncated: true });
    expect(base.findings.every((f) => f.file === 'a.css')).toBe(true);
    for (const selection of [
      { severity: 'warning' },
      { ruleId: 'hardcoded-spacing' },
      { severity: 'info', ruleId: 'undefined-var' },
    ] as const) {
      const report = auditCss(index, '', selection);
      expect(report).toEqual(browser.execute({ type: 'cssParity', dir: '', ...selection }));
      expect(report.summary).toEqual({ ...base.summary, matchedFindings: 1, truncated: false });
      expect(report.findings).toEqual([expect.objectContaining({ file: 'z.css', ...selection })]);
    }
    expect(auditCss(index, '', { severity: 'error' }).summary).toMatchObject({
      matchedFindings: 510,
      truncated: true,
    });
    expect(auditCss(index, '', { ruleId: 'undefined-var', severity: 'warning' }).findings).toEqual([]);
  });
});

it('validates folder exclusions, rules and severities before dispatching a CSS scan', () => {
  const scan = { type: 'cssParity', dir: 'styles', ruleId: 'undefined-var', severity: 'warning' };
  expect(() => validate(scan)).not.toThrow();
  for (const invalid of [
    { dir: 'src/node_modules/pkg' },
    { ruleId: '__proto__' },
    { ruleId: 'constructor' },
    { severity: 'off' },
    { severity: ['info'] },
    { ruleId: 'no-such-rule' },
  ])
    expect(() => validate({ ...scan, ...invalid })).toThrow();
});

it.each(['--ink', '--\\69 nk', '--\\000069nk', '\\2d -\\ink'])(
  'treats %s as the same overriding custom property on both hosts',
  async (name) => {
    const files = { 'style.css': ':root{--ink:red} .dark{' + name + ':blue} .a{color:red}' };
    const browser = await browserProject(files);
    await browser.loadCssParity();
    desktopProject(files, (index) => {
      const report = auditCss(index, '');
      expect(report).toEqual(browser.execute({ type: 'cssParity', dir: '' }));
      expect(report.partial).toBe(false);
      expect(report.summary).toMatchObject({ tokensDefined: 1, autoFixable: 0 });
      expect(report.findings.find((f) => f.ruleId === 'hardcoded-color')).toMatchObject({
        confidence: 'high',
        expected: expect.stringContaining('differs between themes'),
        patch: null,
      });
    });
  },
);

it('matches escaped CSS uses and aliases while retaining original byte offsets and case', () => {
  const source = [
    '/* café */ :root{--ink:red;--\\70 aper:blue;--space-s:var(--\\73 ize);--size:13px}',
    '.a{color:var(--\\69 nk);background:var(\\2d -paper);padding:13px;gap:var(--space-s)}',
    '.b{color:var(--\\49 nk, var(--\\69\r\nnk))}',
  ].join('\r\n');
  desktopProject({ 'style.css': source }, (index) => {
    const report = auditCss(index, '');
    expect(report.partial).toBe(false);
    expect(report.summary.byRule).toEqual({ 'undefined-var': 1, 'hardcoded-spacing': 1 });
    expect(report.findings.find((f) => f.ruleId === 'undefined-var')).toMatchObject({
      actual: 'var(--Ink)',
      severity: 'info',
      line: 3,
      column: 10,
    });
    const start = Buffer.from(source).lastIndexOf('13px');
    expect(report.findings.find((f) => f.ruleId === 'hardcoded-spacing')?.patch).toMatchObject({
      startOffset: start,
      endOffset: start + 4,
      oldText: '13px',
      newText: 'var(--space-s)',
    });
  });
});

it('checks escaped inline overrides and registrations without inserting decoded punctuation', () => {
  desktopProject(
    {
      'style.css': [
        ':root{--ink:red;--paper:blue;--a\\.b:green}',
        '@property --\\70 aper {syntax:"<color>";inherits:false;initial-value:white}',
        '.a{color:red;background:blue;border-color:green}',
        '.b{color:var(--ink);background:var(--paper);border-color:var(--a\\2e b)}',
      ].join('\n'),
      'index.html': '<div style="--\\69 nk:blue"></div>',
    },
    (index) => {
      const report = auditCss(index, '');
      expect(report.partial).toBe(false);
      expect(report.summary).toMatchObject({ tokensDefined: 3, autoFixable: 0 });
      expect(report.summary.byRule).toEqual({ 'hardcoded-color': 3 });
      expect(report.findings.every((f) => !f.patch && f.confidence !== 'exact')).toBe(true);
    },
  );
});

it('withholds previews when a custom property escape is incomplete', () => {
  desktopProject({ 'style.css': ':root{--ink:red}.dark{--i\\\nnk:blue}.a{color:red}' }, (index) => {
    expect(auditCss(index, '')).toMatchObject({
      partial: true,
      summary: { autoFixable: 0 },
      findings: [{ ruleId: 'hardcoded-color', patch: null }],
    });
  });
});

it('withholds replacement previews when an omitted stylesheet may override the token', () => {
  desktopProject(
    {
      'card.css': ':root { --ink: red } .card { color: red }',
      'dark.css': ' '.repeat(cssLimits.file) + '.dark { --ink: blue }',
    },
    (index) => {
      const result = auditCss(index, '');
      expect(result.partial).toBe(true);
      expect(result.summary.autoFixable).toBe(0);
      expect(result.findings.find((f) => f.ruleId === 'hardcoded-color')).toMatchObject({
        expected: 'var(--ink)',
        patch: null,
        autoFixable: false,
        confidence: 'medium',
      });
    },
  );
});

it('reports stale CSS reads through the MCP snapshot contract', () => {
  desktopProject({ 'app.css': '.a{color:red}' }, (index, root) => {
    writeFileSync(join(root, 'app.css'), '.new { color: var(--fresh) }');
    expect(() => agentCssParity(index, { type: 'css_parity' }, () => {})).toThrow('STALE_SNAPSHOT');
    expect(() => auditCss(index, '')).toThrow(/changed/);
  });
});

it('keeps map shading, the profile warning and CSS parity controls on defined theme tokens', () => {
  const paths = [
    'styles.css',
    'map/map.css',
    'profile/profile.css',
    'cssParity/cssParity.css',
    'theme.ts',
    'Appearance.tsx',
  ];
  const files = Object.fromEntries(paths.map((path) => [path, readFileSync('src/renderer/' + path, 'utf8')]));
  desktopProject(files, (index) => {
    const report = auditCss(index, '');
    expect(report.partial).toBe(false);
    expect(report.summary.byRule['hardcoded-color'] ?? 0).toBe(0);
    expect(report.findings.filter((f) => f.file === 'cssParity/cssParity.css')).toEqual([]);
    for (const name of ['--map-highlight', '--map-shade', '--warning-wash']) {
      expect(report.tokenInventory.colors.some((t) => t.name === name)).toBe(true);
    }
  });
});

it('marks truncated selector expansion as partial and never promises a safe replacement', () => {
  const parents = Array.from({ length: 9 }, (_, i) => '.p' + i).join(',');
  const children = Array.from({ length: 8 }, (_, i) => '.c' + i).join(',');
  desktopProject(
    {
      'nested.scss': ':root{--brand:red}.a{color:var(--unknown)}' + parents + '{' + children + '{color:red}}',
    },
    (index) => {
      const report = auditCss(index, '');
      expect(report.warnings.join(' ')).toMatch(/selector/i);
      expect(report.summary.byRule).not.toHaveProperty('undefined-var');
      expect(report.summary.byRule).not.toHaveProperty('unused-token');
      expect(report.partial).toBe(true);
      expect(report.summary.autoFixable).toBe(0);
      expect(report.findings.find((f) => f.ruleId === 'hardcoded-color')?.patch).toBeNull();
    },
  );
});

async function pickedProject(files: Record<string, string>) {
  const selected = select(
    Object.entries(files).map(([path, body]) => {
      const file = new NodeFile([body], path);
      Object.defineProperty(file, 'webkitRelativePath', { value: 'project/' + path });
      return file as unknown as File;
    }),
  );
  const browser = await MemoryIndex.build(selected);
  await browser.loadCssParity();
  return browser;
}

it.each([cssLimits.file, MAX_BYTES, MAX_BYTES + 1])(
  'handles CSS overrides and missing definitions consistently with a %i byte stylesheet',
  async (size) => {
    const partial = size > cssLimits.file;
    for (const [card, other] of [
      [':root { --ink: red } .card { color: red }', '.dark { --ink: blue }'],
      ['.card { color: var(--ink) }', ':root { --ink: red }'],
    ]) {
      const files = { 'card.css': card, 'dark.css': other.padEnd(size) };
      const browser = await pickedProject(files);
      desktopProject(files, (index) => {
        const report = auditCss(index, '');
        expect(browser.execute({ type: 'cssParity', dir: '' })).toEqual(report);
        expect(report.partial).toBe(partial);
        expect(report.summary).toMatchObject({ filesScanned: partial ? 1 : 2, autoFixable: 0 });
        expect(report.summary.byRule).not.toHaveProperty('undefined-var');
        expect(report.findings.every((f) => !f.patch && !f.autoFixable && f.confidence !== 'exact')).toBe(
          true,
        );
        const agent = agentCssParity(index, { type: 'css_parity' }, () => {});
        expect(agent.partial).toBe(partial);
        expect(agent.reasons).toEqual(partial ? ['audit_incomplete'] : []);
        expect(agent.data.items).not.toContainEqual(expect.objectContaining({ ruleId: 'undefined-var' }));
        if (partial) {
          expect(report.summary.parityScore).toBeNull();
          expect(report.summary.byRule).not.toHaveProperty('unused-token');
          expect(agent.data.summary).not.toHaveProperty('parityScore');
          expect(agent.data.items).not.toContainEqual(expect.objectContaining({ ruleId: 'unused-token' }));
        }
      });
    }
  },
);

it.each([
  ["'./extra.min.css'", 'extra.min.css', 0, true],
  ['url(./extra.css)', 'extra.css', 0, false],
  ['url("../app/extra.css?v=1#theme") layer(theme)', 'extra.css', 0, false],
  ['url("./extra.css")', 'extra.css', MAX_BYTES + 1, true],
  ['URL("../app/EXTRA.MIN.CSS?v=1#theme") layer(theme) screen', 'EXTRA.MIN.CSS', 0, true],
] as const)(
  'checks coverage for a direct CSS import of %s on both hosts',
  async (url, path, size, partial) => {
    const files = {
      'app/style.css': '@import ' + url + '; :root{--ink:red} .a{color:red;background:var(--missing)}',
      ['app/' + path]: '.dark{--ink:blue}'.padEnd(size),
    };
    const browser = await pickedProject(files);
    desktopProject(files, (index) => {
      const readSource = vi.fn((path: string) => index.readSource(path));
      const report = auditCss(index, 'app', { readSource });
      expect(report).toEqual(browser.execute({ type: 'cssParity', dir: 'app' }));
      expect(report.partial).toBe(partial);
      expect(report.summary).toMatchObject({ filesScanned: partial ? 1 : 2, autoFixable: 0 });
      const finding = report.findings.find((f) => f.ruleId === 'hardcoded-color');
      expect(finding?.patch).toBeNull();
      expect(finding?.confidence).not.toBe('exact');
      if (partial) {
        expect(readSource.mock.calls.flat()).toEqual(['app/style.css']);
        expect(report.summary.parityScore).toBeNull();
        expect(report.summary.byRule).toEqual({ 'hardcoded-color': 1 });
        expect(report.warnings.join(' ')).toMatch(/style\.css imports/i);
        if (size === 0) expect(report.warnings.join(' ')).toContain('minified');
        expect(agentCssParity(index, { type: 'css_parity', ruleId: 'unused-token' }, () => {})).toMatchObject(
          {
            partial: true,
            reasons: ['audit_incomplete'],
            data: { candidates: 0, items: [] },
          },
        );
      } else {
        expect(report.summary.byRule['undefined-var']).toBe(1);
        expect(report.summary.byRule['unused-token']).toBe(1);
      }
    });
  },
);

it('withholds theme gaps only where a scanned sheet imports an excluded dependency', () => {
  const css = ':root{--color-a:red;--color-b:blue}.dark{--color-a:black}.a{color:red}';
  desktopProject(
    {
      'app/main.css': '@IMPORT/**/url(../excluded/theme.min.css);' + css,
      'excluded/theme.min.css': '.dark{--color-b:black}',
      'other/main.css': css,
    },
    (index) => {
      const options = { ruleId: 'theme-parity-gap' };
      expect(auditCss(index, 'app', options)).toMatchObject({
        partial: true,
        summary: { matchedFindings: 0, byRule: { 'hardcoded-color': 1 } },
        findings: [],
      });
      expect(auditCss(index, 'other', options)).toMatchObject({
        partial: false,
        summary: { matchedFindings: 1 },
        findings: [{ property: '--color-b' }],
      });
    },
  );
});

it('ignores remote imports, import-like text and imports from excluded stylesheets', () => {
  desktopProject(
    {
      'css-parity.config.json': JSON.stringify({ ignorePatterns: ['generated/**'] }),
      'generated/output.css': '@import "../extra.min.css";',
      'extra.min.css': '.dark{--ink:blue}',
      'app.css': [
        '/* @import "./extra.min.css"; */',
        '@import url(https://example.org/extra.min.css);',
        '@import "//example.org/extra.min.css";',
        ':root{--ink:red}.a{color:red;content:"@import url(extra.min.css);"}',
      ].join('\n'),
    },
    (index) => {
      expect(auditCss(index, '')).toMatchObject({
        partial: false,
        summary: { filesScanned: 1, autoFixable: 1 },
      });
    },
  );
});

it('keeps ignored and unrelated omissions out of the selected CSS scope on both hosts', async () => {
  const large = ' '.repeat(MAX_BYTES + 1);
  const files = {
    'css-parity.config.json': JSON.stringify({
      ignorePatterns: ['app/generated/**'],
      ignoreDirs: ['compiled'],
    }),
    'app/card.css': ':root { --brand:red } .card { color:red }',
    'app/generated/theme.css': large,
    'app/compiled/output.css': ' '.repeat(cssLimits.file + 1),
    'app/.gitignore': '*.ignored.css\nhidden/\n',
    'app/ignored.ignored.css': large,
    'app/hidden/override.tsx': large,
    'app/node_modules/external.css': large,
    'app/text.txt': large,
    'app/app.min.css': large,
    'app/types.d.ts': large,
    'apple/override.ts': large,
  };
  const browser = await pickedProject(files);
  desktopProject(files, (index) => {
    const report = auditCss(index, 'app');
    expect(report).toEqual(browser.execute({ type: 'cssParity', dir: 'app' }));
    expect(report.partial).toBe(false);
    expect(report.summary.autoFixable).toBe(1);
    expect(auditCss(index, '').partial).toBe(true);
    expect(auditCss(index, 'apple').partial).toBe(true);
    expect(agentCssParity(index, { type: 'css_parity', dir: 'app' }, () => {}).partial).toBe(false);
  });
});

it('retains omissions on incremental edits and invalidates a generation when only omitted paths change', () => {
  desktopProject(
    {
      'app.css': '.card { color:var(--ink) }',
      'big.css': ' '.repeat(MAX_BYTES + 1),
    },
    (index, root) => {
      writeFileSync(join(root, 'app.css'), '.card { background:var(--ink) }');
      const before = index.refresh(undefined, undefined, ['app.css']);
      expect(auditCss(index, '')).toMatchObject({ partial: true, findings: [] });
      renameSync(join(root, 'big.css'), join(root, 'big.txt'));
      const after = index.refresh();
      expect(after.skipped).toBe(before.skipped);
      expect(after.updated).toBeGreaterThan(before.updated);
      expect(auditCss(index, '')).toMatchObject({
        partial: false,
        findings: [{ ruleId: 'undefined-var' }],
      });
    },
  );
});

it('applies the path budget inside the folder and resolves config, tokens and package boundaries separately', async () => {
  const files = {
    'a/a.txt': '',
    'a/b.txt': '',
    'a/c.txt': '',
    'a/d.txt': '',
    'css-parity.config.json': JSON.stringify({
      tokenFiles: ['design/tokens.json'],
      rules: { 'hardcoded-color': 'info' },
    }),
    'design/tokens.json': '{"brand":{"$value":"#3b82f6"}}',
    'zz/package.json': '{}',
    'zz/ui/base.css': ':root { --ink:red } .shared { color:green }',
    'zz/ui/card.css': '.card { color:#3b82f6 }',
    'zz/ui/nested/package.json': '{}',
    'zz/ui/nested/card.css': '.shared { color:red }',
  };
  const browser = await pickedProject(files);
  const limit = cssLimits.paths;
  cssLimits.paths = 4;
  try {
    desktopProject(files, (index) => {
      const dir = 'zz/ui';
      const readSource = vi.fn((path: string) => index.readSource(path));
      const report = auditCss(index, dir, { readSource });
      expect(browser.execute({ type: 'cssParity', dir })).toEqual(report);
      expect(report.partial).toBe(false);
      expect(report.summary.filesScanned).toBe(3);
      expect(report.findings).toContainEqual(
        expect.objectContaining({
          file: 'zz/ui/card.css',
          severity: 'info',
          expected: expect.stringContaining('brand'),
        }),
      );
      expect(report.findings).toContainEqual(
        expect.objectContaining({
          file: 'zz/ui/nested/card.css',
          patch: null,
        }),
      );
      expect(readSource.mock.calls.flat()).toEqual([
        'css-parity.config.json',
        'design/tokens.json',
        'zz/ui/base.css',
        'zz/ui/card.css',
        'zz/ui/nested/card.css',
      ]);
      expect(agentCssParity(index, { type: 'css_parity', dir }, () => {})).toMatchObject({
        partial: false,
        data: { summary: { filesScanned: 3 } },
      });
      expect(auditCss(index, '').partial).toBe(true);
      // The nested manifest sorts after its stylesheet. Even a partial walk
      // must not merge their packages and invent a selector conflict.
      cssLimits.paths = 3;
      const clipped = auditCss(index, dir);
      expect(clipped.partial).toBe(true);
      expect(clipped.summary.byRule).not.toHaveProperty('duplicate-selector-drift');
      expect(clipped.summary.byRule).not.toHaveProperty('unused-token');
    });
  } finally {
    cssLimits.paths = limit;
  }
});

it('skips rejected files without opening them or charging their bytes to the CSS input limit', () => {
  const files = Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => ['a' + i + '.css', ' '.repeat(cssLimits.file + 1)]),
  );
  desktopProject({ ...files, 'z.css': '.card { color:red }' }, (index) => {
    const readSource = vi.fn((path: string) => index.readSource(path));
    const report = auditCss(index, '', { readSource });
    expect(readSource.mock.calls).toEqual([['z.css']]);
    expect(report.partial).toBe(true);
    expect(report.warnings.join(' ')).toContain('8 files omitted');
    expect(report.findings).toMatchObject([{ file: 'z.css', ruleId: 'hardcoded-color' }]);
    expect(agentCssParity(index, { type: 'css_parity' }, () => {})).toMatchObject({
      partial: true,
      data: { summary: { filesScanned: 1 }, returned: 1 },
    });
  });
});

it('suppresses absence rules before filtering and counting when a token use or definition could be missing', async () => {
  const files = {
    'css-parity.config.json': JSON.stringify({
      rules: { 'unused-token': 'error', 'hardcoded-color': 'warning' },
    }),
    'app.css':
      ':root { --unused:red } .card { color:blue }\n' + '.a { background:var(--missing) }\n'.repeat(510),
    'theme.tsx': '\0',
  };
  const browser = await pickedProject(files);
  desktopProject(files, (index) => {
    const report = auditCss(index, '');
    expect(browser.execute({ type: 'cssParity', dir: '' })).toEqual(report);
    expect(report).toMatchObject({
      partial: true,
      summary: { totalFindings: 1, warning: 1, error: 0, truncated: false, byRule: { 'hardcoded-color': 1 } },
      findings: [{ ruleId: 'hardcoded-color' }],
    });
    for (const ruleId of ['undefined-var', 'unused-token']) {
      expect(auditCss(index, '', { ruleId })).toMatchObject({
        partial: true,
        summary: { matchedFindings: 0, truncated: false },
        findings: [],
      });
      expect(agentCssParity(index, { type: 'css_parity', ruleId }, () => {})).toMatchObject({
        partial: true,
        reasons: ['audit_incomplete'],
        data: { candidates: 0, items: [] },
      });
    }
  });
});

it('keeps CSS coverage in the cache and treats a pre-upgrade index as incomplete until refreshed', () => {
  desktopProject({ 'app.css': ':root{--ink:red}.x{color:red}', 'old.css': '\0' }, (_, root) => {
    const cache = join(root, '.cache', 'index.sqlite');
    mkdirSync(join(root, '.cache'));
    const initial = new WorkspaceIndex(root, cache);
    try {
      initial.refresh();
    } finally {
      initial.close();
    }
    const reopened = new WorkspaceIndex(root, cache);
    try {
      expect(auditCss(reopened, '').partial).toBe(true);
    } finally {
      reopened.close();
    }
    const legacy = new DatabaseSync(cache);
    try {
      legacy.exec('ALTER TABLE metadata DROP COLUMN css_omissions');
    } finally {
      legacy.close();
    }
    renameSync(join(root, 'old.css'), join(root, 'old.txt'));
    const upgraded = new WorkspaceIndex(root, cache);
    try {
      expect(auditCss(upgraded, '')).toMatchObject({ partial: true, summary: { autoFixable: 0 } });
      const before = upgraded.summary();
      expect(upgraded.refresh().updated).toBeGreaterThan(before.updated);
      expect(auditCss(upgraded, '')).toMatchObject({ partial: false, summary: { autoFixable: 1 } });
    } finally {
      upgraded.close();
    }
  });
});

it('skips a file that does not fit the remaining bytes without blocking a smaller source', () => {
  const limit = cssLimits.bytes;
  cssLimits.bytes = 48;
  try {
    desktopProject(
      { 'a.css': ' '.repeat(30), 'b.css': ' '.repeat(19), 'c.css': '.c{color:red}' },
      (index) => {
        const readSource = vi.fn((path: string) => index.readSource(path));
        const report = auditCss(index, '', { readSource });
        expect(readSource.mock.calls.flat()).toEqual(['a.css', 'c.css']);
        expect(report).toMatchObject({ partial: true, findings: [{ file: 'c.css' }] });
      },
    );
  } finally {
    cssLimits.bytes = limit;
  }
});
