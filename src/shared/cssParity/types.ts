export type CssSelection = { ruleId?: string; severity?: CssSeverity };
export type CssParityQuery = { type: 'cssParity'; dir: string } & CssSelection;
export type CssSeverity = 'error' | 'warning' | 'info';
export type CssFinding = {
  ruleId: string;
  category: string;
  severity: CssSeverity;
  file: string;
  line: number;
  column: number;
  selector: string | null;
  property: string | null;
  actual: string | null;
  expected: string | null;
  message: string;
  confidence: string;
  autoFixable: boolean;
  patch: { oldText: string; newText: string; startOffset: number; endOffset: number; file: string } | null;
  agentGuidance: string;
  fingerprint: string;
};
type Token = { name: string; value: string };
export type CssParityReport = {
  tool: 'css-parity';
  schemaVersion: '1.2';
  summary: {
    filesScanned: number;
    stylesheetsScanned: number;
    markupFilesScanned: number;
    tokensDefined: number;
    themesDetected: string[];
    totalFindings: number;
    /** Number before the location cap when a rule or severity was requested. */
    matchedFindings?: number;
    truncated: boolean;
    suppressedByBaseline: number;
    parityScore: number | null;
    error: number;
    warning: number;
    info: number;
    autoFixable: number;
    byRule: Record<string, number>;
  };
  partial: boolean;
  warnings: string[];
  tokenInventory: { colors: Token[]; spacing: Token[] };
  findings: CssFinding[];
};
