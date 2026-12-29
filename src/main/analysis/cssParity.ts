import { readFileSync } from 'node:fs';
import { cssParity, type CssAuditOptions } from '../../shared/cssParity/audit.js';
import type { WorkspaceIndex } from '../core/index.js';

let engine: WebAssembly.Module | undefined;

export function auditCss(index: WorkspaceIndex, dir: string, options?: CssAuditOptions) {
  engine ??= new WebAssembly.Module(
    readFileSync(new URL('../../shared/cssParity/engine.wasm', import.meta.url)),
  );
  return cssParity(index.sources(''), dir, engine, !!index.summary().warnings?.length, options);
}
