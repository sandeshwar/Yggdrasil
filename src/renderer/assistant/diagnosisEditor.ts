import { scopeKey, type Diagnosis, type Scope } from '../../shared/diagnosis';
import type { ProjectChecks } from '../../shared/projectChecks';
import type { VerificationResult } from '../../shared/verification';

export type Draft = Scope & { revision?: string; index: number };
export type Editor = {
  drafts: Draft[];
  result?: Diagnosis;
  proposalRevision?: string;
  results?: VerificationResult;
  project?: ProjectChecks | 'interrupted';
};
type Action =
  | { type: 'reset' }
  | { type: 'repositoryRemoved'; alias: string }
  | { type: 'excerptRemoved'; file: Draft }
  | { type: 'excerptEdited'; file: Draft; changes: Pick<Draft, 'editable'> | { revision: string } }
  | { type: 'excerptReplaced'; file: Draft; discard?: Draft }
  | { type: 'proposalReceived'; result: Diagnosis; revision: string }
  | { type: 'proposalEdited' }
  | { type: 'proposalClosed' }
  | { type: 'verificationCleared' }
  | { type: 'verificationFinished'; id: string; results: VerificationResult }
  | { type: 'projectFinished'; id: string; project: ProjectChecks | 'interrupted' };

export function sameRange(a: Scope, b: Scope) {
  return a.start === b.start && a.text.split('\n').length === b.text.split('\n').length;
}

export function diagnosisEditor(state: Editor, action: Action): Editor {
  const { drafts, result } = state;
  switch (action.type) {
    case 'reset':
      return { drafts: [] };
    case 'repositoryRemoved':
      return { drafts: drafts.filter((f) => f.repo !== action.alias) };
    case 'excerptRemoved':
      return { drafts: drafts.filter((f) => f !== action.file) };
    case 'excerptEdited':
      return { drafts: drafts.map((f) => (f === action.file ? { ...f, ...action.changes } : f)) };
    case 'excerptReplaced': {
      const { file } = action;
      const previous = drafts.find((f) => scopeKey(f) === scopeKey(file));
      if (!previous) return { drafts: [...drafts, file] };
      const keep = sameRange(previous, file);
      // Acknowledgement belongs to the exact draft the user saw.
      if (!keep && previous.revision !== undefined && action.discard !== previous) return state;
      return {
        drafts: drafts.map((f) =>
          f === previous ? { ...file, revision: keep ? previous.revision : undefined } : f,
        ),
      };
    }
    case 'proposalReceived':
      return {
        drafts,
        result: action.result,
        proposalRevision: action.revision,
        results: action.result.repair?.verified,
      };
    case 'proposalClosed':
      return { drafts };
    case 'proposalEdited':
      return {
        drafts: drafts.map((file) => {
          const edit = result?.plan?.changes.find((change) => change.path === scopeKey(file));
          return edit ? { ...file, revision: edit.revision } : file;
        }),
      };
    case 'verificationCleared':
      return { ...state, results: undefined };
    case 'verificationFinished':
      return result?.plan?.id === action.id ? { ...state, results: action.results } : state;
    case 'projectFinished':
      return result?.plan?.id === action.id ? { ...state, project: action.project } : state;
  }
}
