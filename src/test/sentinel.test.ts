// @vitest-environment node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectReinventions,
  sentinelMarkdown,
  type ReinventionSource,
  type SentinelResult,
} from '../shared/sentinel';
import { validate } from '../main/validation';
import { WorkspaceIndex } from '../main/core/index';
import { sentinel } from '../main/analysis/sentinel';
import { sentinelEvidence } from '../main/agents/sentinel';
import { browserProject, desktopProject } from './indexFixtures';

function writeFiles(root: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
}

function git(root: string, args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

describe('sentinel validation & anti-reinvention engine', () => {
  it('validates sentinel queries and rejects unsafe paths, extra keys, or bad refs', () => {
    expect(() => validate({ type: 'sentinel' })).not.toThrow();
    expect(() => validate({ type: 'sentinel', paths: ['src/a.ts'] })).not.toThrow();
    expect(() => validate({ type: 'sentinel', base: 'HEAD~1' })).not.toThrow();
    expect(() => validate({ type: 'sentinel', paths: [] })).toThrow();
    expect(() => validate({ type: 'sentinel', paths: ['../escape.ts'] })).toThrow();
    expect(() =>
      validate({ type: 'sentinel', paths: Array.from({ length: 25 }, (_, i) => `a${i}.ts`) }),
    ).toThrow();
    expect(() => validate({ type: 'sentinel', base: 'HEAD..main' })).toThrow();
    expect(() => validate({ type: 'sentinel', extra: true })).toThrow();
  });

  it('flags renamed/reimplemented utilities while ignoring wrappers and test-vs-impl pairs', () => {
    const files: Record<string, string> = {
      'src/shared/paths.ts': [
        'export function normalizeWorkspacePath(input: string): string {',
        '  const cleaned = input.trim().replaceAll("\\\\", "/").replace(/^\\.\\//, "");',
        '  const segments = cleaned.split("/").filter((part) => part.length > 0 && part !== ".");',
        '  if (segments.some((part) => part === "..")) {',
        '    throw new Error("Path traversal is not allowed");',
        '  }',
        '  return segments.join("/");',
        '}',
      ].join('\n'),
      'src/feature/newUpload.ts': [
        'export function sanitizeUploadPath(rawPath: string): string {',
        '  const trimmed = rawPath.trim().replaceAll("\\\\", "/").replace(/^\\.\\//, "");',
        '  const segments = trimmed.split("/").filter((part) => part.length > 0 && part !== ".");',
        '  if (segments.some((part) => part === "..")) {',
        '    throw new Error("Path traversal is not allowed");',
        '  }',
        '  return segments.join("/");',
        '}',
      ].join('\n'),
      'src/feature/wrapper.ts': [
        'import { normalizeWorkspacePath } from "../shared/paths";',
        'export function prepareUploadPath(rawPath: string): string {',
        '  const trimmed = rawPath.trim().replaceAll("\\\\", "/");',
        '  return normalizeWorkspacePath(trimmed);',
        '}',
      ].join('\n'),
      'src/shared/paths.test.ts': [
        'export function normalizeWorkspacePathFixture(input: string): string {',
        '  const cleaned = input.trim().replaceAll("\\\\", "/").replace(/^\\.\\//, "");',
        '  const segments = cleaned.split("/").filter((part) => part.length > 0 && part !== ".");',
        '  if (segments.some((part) => part === "..")) {',
        '    throw new Error("Path traversal is not allowed");',
        '  }',
        '  return segments.join("/");',
        '}',
      ].join('\n'),
    };
    const defs: Record<string, { name: string; kind: string; line: number }[]> = {
      'src/shared/paths.ts': [{ name: 'normalizeWorkspacePath', kind: 'function', line: 1 }],
      'src/feature/newUpload.ts': [{ name: 'sanitizeUploadPath', kind: 'function', line: 1 }],
      'src/feature/wrapper.ts': [{ name: 'prepareUploadPath', kind: 'function', line: 2 }],
      'src/shared/paths.test.ts': [{ name: 'normalizeWorkspacePathFixture', kind: 'function', line: 1 }],
    };
    const source: ReinventionSource = {
      paths: () => Object.keys(files),
      definitions: (p) => defs[p] ?? [],
      readSource: (p) => files[p] ?? '',
    };

    const reimpl = detectReinventions(source, ['src/feature/newUpload.ts']);
    expect(reimpl.hits.length).toBeGreaterThanOrEqual(1);
    expect(reimpl.hits[0]).toMatchObject({
      path: 'src/feature/newUpload.ts',
      symbol: 'sanitizeUploadPath',
      existingPath: 'src/shared/paths.ts',
      existingSymbol: 'normalizeWorkspacePath',
    });

    // Wrapper that already delegates to normalizeWorkspacePath should NOT trigger.
    const wrapped = detectReinventions(source, ['src/feature/wrapper.ts']);
    expect(wrapped.hits).toEqual([]);

    // Test file should NOT be flagged against production implementation.
    const testOnly = detectReinventions(source, ['src/shared/paths.test.ts']);
    expect(testOnly.hits).toEqual([]);
  });

  it('ignores kind mismatches (function vs type) and bodyless interface signatures', () => {
    const files: Record<string, string> = {
      'src/lex.ts': 'export type Token = { kind: string; raw: string; line: number; offset: number };\n',
      'src/iface.ts': 'export interface RepoSource {\n  paths(): Iterable<string>;\n}\n',
      'src/tokenizer.ts': [
        'export function tokenizeDomain(raw: string): string[] {',
        '  const kind = raw.trim().toLowerCase();',
        '  return kind.split(/\\s+/).filter(Boolean);',
        '}',
      ].join('\n'),
      'src/graph.ts': [
        'export function firstPaths(items: string[], limit: number): string[] {',
        '  return items.slice(0, Math.max(0, limit));',
        '}',
      ].join('\n'),
    };
    const defs: Record<string, { name: string; kind: string; line: number }[]> = {
      'src/lex.ts': [{ name: 'Token', kind: 'type', line: 1 }],
      'src/iface.ts': [{ name: 'paths', kind: 'method', line: 2 }],
      'src/tokenizer.ts': [{ name: 'tokenizeDomain', kind: 'function', line: 1 }],
      'src/graph.ts': [{ name: 'firstPaths', kind: 'function', line: 1 }],
    };
    const source: ReinventionSource = {
      paths: () => Object.keys(files),
      definitions: (p) => defs[p] ?? [],
      readSource: (p) => files[p] ?? '',
      // Even with identical mock embeddings for Token vs tokenizeDomain (and paths vs firstPaths), kind mismatch and bodyless interface signatures must be ignored.
      embed: (text) =>
        text.includes('path') ? new Float32Array([0, 1, 0, 0]) : new Float32Array([1, 0, 0, 0]),
    };

    expect(detectReinventions(source, ['src/tokenizer.ts']).hits).toEqual([]);
    expect(detectReinventions(source, ['src/iface.ts']).hits).toEqual([]);
  });

  it('uses local semantic embeddings to detect differently worded utilities with similar meaning', () => {
    const files: Record<string, string> = {
      'src/auth/header.ts': [
        'export function createBearerHeader(secret: string): Record<string, string> {',
        '  const encoded = secret.trim();',
        '  if (!encoded) throw new Error("missing secret");',
        '  return { Authorization: "Bearer " + encoded };',
        '}',
      ].join('\n'),
      'src/client/request.ts': [
        'export function makeAuthCredentials(apiKey: string): Record<string, string> {',
        '  const token = apiKey.trim();',
        '  if (!token) throw new Error("missing key");',
        '  return { Authorization: "Bearer " + token };',
        '}',
      ].join('\n'),
    };
    const source: ReinventionSource = {
      paths: () => Object.keys(files),
      definitions: (p) =>
        p === 'src/auth/header.ts'
          ? [{ name: 'createBearerHeader', kind: 'function', line: 1 }]
          : [{ name: 'makeAuthCredentials', kind: 'function', line: 1 }],
      readSource: (p) => files[p] ?? '',
      // Deterministic mock embedding placing both auth header builders in the same semantic direction.
      embed: (text) =>
        text.includes('Bearer') || text.includes('Authorization')
          ? new Float32Array([0.96, 0.25, 0.12, 0.04])
          : new Float32Array([0.05, 0.98, 0.1, 0.15]),
    };

    const res = detectReinventions(source, ['src/client/request.ts']);
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0].basis).toBe('semantic');
    expect(res.hits[0].existingSymbol).toBe('createBearerHeader');
  });

  it('matches desktop and browser anti-reinvention results and renders markdown', async () => {
    const files = {
      'src/utils/currency.ts': [
        'export function formatMoneyCents(cents: number, currency = "USD"): string {',
        '  const negative = cents < 0;',
        '  const whole = Math.floor(Math.abs(cents) / 100);',
        '  const frac = String(Math.abs(cents) % 100).padStart(2, "0");',
        '  return `${negative ? "-" : ""}${currency} ${whole}.${frac}`;',
        '}',
      ].join('\n'),
      'src/checkout/display.ts': [
        'export function renderPriceCents(amountCents: number, currency = "USD"): string {',
        '  const negative = amountCents < 0;',
        '  const whole = Math.floor(Math.abs(amountCents) / 100);',
        '  const frac = String(Math.abs(amountCents) % 100).padStart(2, "0");',
        '  return `${negative ? "-" : ""}${currency} ${whole}.${frac}`;',
        '}',
      ].join('\n'),
    };
    const browser = await browserProject(files);
    const browserRes = browser.execute({
      type: 'sentinel',
      paths: ['src/checkout/display.ts'],
    }) as SentinelResult;
    expect(browserRes.reinventions.length).toBeGreaterThanOrEqual(1);
    expect(browserRes.reinventions[0].existingPath).toBe('src/utils/currency.ts');

    desktopProject(files, (db, root) => {
      const deskRes = sentinel(
        root,
        db,
        { type: 'sentinel', paths: ['src/checkout/display.ts'] },
        { git: false, memory: false },
      );
      expect(deskRes.reinventions.length).toBeGreaterThanOrEqual(1);
      expect(deskRes.reinventions[0].existingPath).toBe('src/utils/currency.ts');
      expect(deskRes.reinventions[0].existingSymbol).toBe('formatMoneyCents');
    });

    const md = sentinelMarkdown(browserRes);
    expect(md).toContain('### Architectural Sentinel');
    expect(md).toContain('Possible reinventions');
    expect(md).toContain('renderPriceCents');
    expect(md).toContain('formatMoneyCents');
  });
});

describe('desktop sentinel: Git co-change twins, contract drift, memory privacy & MCP', () => {
  it('surfaces anti-reinvention, forgotten co-change twins, contract drift and memory triggers while keeping memory private from MCP', () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-sentinel-')));
    try {
      git(dir, ['init', '-q']);
      git(dir, ['config', 'user.email', 'test@example.com']);
      git(dir, ['config', 'user.name', 'Test']);

      writeFiles(dir, {
        'src/shared/money.ts': [
          'export function formatLedgerCents(cents: number, code = "USD"): string {',
          '  const neg = cents < 0;',
          '  const major = Math.floor(Math.abs(cents) / 100);',
          '  const minor = String(Math.abs(cents) % 100).padStart(2, "0");',
          '  return `${neg ? "-" : ""}${code} ${major}.${minor}`;',
          '}',
        ].join('\n'),
        'src/billing.ts': [
          'export function calculateTax(amount: number, rate: number): number {',
          '  return Math.round(amount * rate);',
          '}',
          'export function totalWithTax(amount: number, rate: number): number {',
          '  return amount + calculateTax(amount, rate);',
          '}',
        ].join('\n'),
        'src/invoice.ts': [
          'import { totalWithTax } from "./billing";',
          'export function buildInvoice(subtotal: number): string {',
          '  return "Total: " + totalWithTax(subtotal, 0.1);',
          '}',
        ].join('\n'),
      });
      git(dir, ['add', '.']);
      git(dir, ['commit', '-q', '-m', 'init']);

      // Create 3 more commits co-changing src/billing.ts and src/invoice.ts together (4/4 = 100% co-change).
      for (let i = 1; i <= 3; i++) {
        writeFiles(dir, {
          'src/billing.ts': [
            'export function calculateTax(amount: number, rate: number): number {',
            `  // rev ${i}`,
            '  return Math.round(amount * rate);',
            '}',
            'export function totalWithTax(amount: number, rate: number): number {',
            '  return amount + calculateTax(amount, rate);',
            '}',
          ].join('\n'),
          'src/invoice.ts': [
            'import { totalWithTax } from "./billing";',
            'export function buildInvoice(subtotal: number): string {',
            `  // rev ${i}`,
            '  return "Total: " + totalWithTax(subtotal, 0.1);',
            '}',
          ].join('\n'),
        });
        git(dir, ['add', '.']);
        git(dir, ['commit', '-q', '-m', `cochange ${i}`]);
      }

      // Now edit ONLY src/billing.ts:
      // 1) Remove exported calculateTax -> contract drift
      // 2) Add reinvented formatBillCents duplicating src/shared/money.ts -> anti-reinvention
      // 3) Leave src/invoice.ts untouched -> forgotten co-change twin
      writeFiles(dir, {
        'src/billing.ts': [
          'export function formatBillCents(cents: number, code = "USD"): string {',
          '  const neg = cents < 0;',
          '  const major = Math.floor(Math.abs(cents) / 100);',
          '  const minor = String(Math.abs(cents) % 100).padStart(2, "0");',
          '  return `${neg ? "-" : ""}${code} ${major}.${minor}`;',
          '}',
          'export function totalWithTax(amount: number, rate: number): number {',
          '  return amount + Math.round(amount * rate);',
          '}',
        ].join('\n'),
      });

      const db = new WorkspaceIndex(dir, ':memory:');
      try {
        db.refresh();
        // Save a private Auri repository memory decision citing a dependent FIRST and src/billing.ts SECOND.
        // Direct match must take priority over dependent match regardless of ref order.
        db.recall({
          type: 'recall',
          workspace: 'current',
          action: 'save',
          draft: {
            title: 'Tax rounding invariant',
            note: 'Keep calculateTax exported and synced with invoice formatting.',
            refs: [
              { path: 'src/invoice.ts', line: 1 },
              { path: 'src/billing.ts', line: 1 },
            ],
          },
        });

        const desktopRes = sentinel(dir, db, { type: 'sentinel' }, { git: true, memory: true });
        expect(desktopRes.targets).toContain('src/billing.ts');
        expect(desktopRes.reinventions.some((r) => r.existingPath === 'src/shared/money.ts')).toBe(true);
        expect(desktopRes.twins).toContainEqual(
          expect.objectContaining({
            path: 'src/billing.ts',
            twinPath: 'src/invoice.ts',
            confidence: 100,
          }),
        );
        expect(desktopRes.contracts).toContainEqual(
          expect.objectContaining({
            path: 'src/billing.ts',
            name: 'calculateTax',
            change: 'removed',
          }),
        );
        expect(desktopRes.decisions).toContainEqual(
          expect.objectContaining({
            title: 'Tax rounding invariant',
            citedPath: 'src/billing.ts',
            relation: 'direct',
          }),
        );

        // Privacy boundary: memory: false must never return private Auri notes.
        const publicRes = sentinel(dir, db, { type: 'sentinel' }, { git: true, memory: false });
        expect(publicRes.decisions).toEqual([]);
        expect(publicRes.twins.length).toBeGreaterThan(0);

        // Scanning an UNEDITED file explicitly must not false-alarm forgotten co-change twins.
        const cleanFileRes = sentinel(
          dir,
          db,
          { type: 'sentinel', paths: ['src/invoice.ts'] },
          { git: true, memory: false },
        );
        expect(cleanFileRes.twins).toEqual([]);

        // MCP adapter returns reinventions, twins, contracts, and NEVER leaks memory decisions.
        const mcpRes = sentinelEvidence(dir, db, { source: true, git: true }, { type: 'sentinel' }, () => {});
        expect(JSON.stringify(mcpRes)).not.toContain('Tax rounding invariant');
        expect(
          (mcpRes.data.items as { existingPath: string }[]).some(
            (i) => i.existingPath === 'src/shared/money.ts',
          ),
        ).toBe(true);
        expect(
          (mcpRes.data.twins as { twinPath: string }[]).some((t) => t.twinPath === 'src/invoice.ts'),
        ).toBe(true);
        expect(mcpRes.data.contracts as { name: string; line: number }[]).toContainEqual(
          expect.objectContaining({ name: 'calculateTax' }),
        );

        // MCP rejects unknown explicit paths with NOT_FOUND.
        expect(() =>
          sentinelEvidence(
            dir,
            db,
            { source: true, git: true },
            { type: 'sentinel', paths: ['src/missing.ts'] },
            () => {},
          ),
        ).toThrow('NOT_FOUND');
      } finally {
        db.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
