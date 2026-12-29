import type { EvidenceResult } from '../../shared/evidence/read.js';
import { Scope } from '../../shared/evidence/scope.js';
import { auditCss } from '../analysis/cssParity.js';
import type { WorkspaceIndex } from '../core/index.js';
import type { CssParityRequest } from './tools.js';

export function cssParity(index: WorkspaceIndex, q: CssParityRequest, check: () => void): EvidenceResult {
  const scope = new Scope(index, true, check);
  const { summary, partial, findings } = auditCss(index, q.dir ?? '', {
    ...q,
    check,
    readSource: (path) => scope.readSource(path, true)!,
  });
  if (partial) scope.incomplete('audit_incomplete');
  if (summary.truncated) scope.limit('finding_limit');

  // Keep source-derived text, patches, token values and raw warnings out of the reply.
  const limit = q.limit ?? 20;
  const items = [];
  for (const { file, line, ruleId, severity, agentGuidance } of findings) {
    check();
    if (items.length >= limit) {
      scope.limit('selection_limit', false);
      continue;
    }
    if (!scope.validLocation(file, line)) continue;
    items.push({ file, line, ruleId, severity, agentGuidance });
  }
  const {
    filesScanned,
    stylesheetsScanned,
    markupFilesScanned,
    totalFindings,
    parityScore,
    error,
    warning,
    info,
  } = summary;
  return scope.result(
    {
      summary: {
        filesScanned,
        stylesheetsScanned,
        markupFilesScanned,
        totalFindings,
        ...(partial ? {} : { parityScore }),
        error,
        warning,
        info,
      },
    },
    items,
    summary.matchedFindings ?? summary.totalFindings,
  );
}
