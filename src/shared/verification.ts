// Only the desktop controller creates these snapshots. Paths are virtual names,
// never absolute filenames. Unchanged supporting modules use identical text.
export interface VerificationFile {
  path: string;
  before: string;
  after: string;
  /** Indexed relative imports whose targets are also in this desktop selection. */
  relativeImports?: Map<string, string>;
}

export interface VerificationOutcome {
  status: 'passed' | 'failed' | 'error' | 'syntax-only';
  message: string;
  diagnostics: string[];
  /** The proposal stopped exercising the original failure. Review the probe before retrying. */
  coverageLost?: boolean;
}

export interface VerificationResult {
  before: VerificationOutcome;
  after: VerificationOutcome;
}

export const probeLimit = 8000;
export const verificationFileLimit = 12;
