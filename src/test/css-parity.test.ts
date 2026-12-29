// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { cssParity as agentCssParity } from '../main/agents/cssParity';
import { auditCss } from '../main/analysis/cssParity';
import { validate } from '../main/validation';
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
      'many.css': Array.from({ length: 510 }, (_, i) => '.s' + i + ' { color: var(--invalid); }').join('\n'),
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
    { 'nested.scss': ':root{--brand:red}' + parents + '{' + children + '{color:red}}' },
    (index) => {
      const report = auditCss(index, '');
      expect(report.warnings.join(' ')).toMatch(/selector/i);
      expect(report.partial).toBe(true);
      expect(report.summary.autoFixable).toBe(0);
      expect(report.findings.find((f) => f.ruleId === 'hardcoded-color')?.patch).toBeNull();
    },
  );
});
