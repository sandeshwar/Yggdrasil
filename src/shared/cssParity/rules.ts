import { includedReviewPath } from '../review.js';

export function validCssFolder(dir: unknown): dir is string {
  return dir === '' || (typeof dir === 'string' && includedReviewPath(dir + '/style.css'));
}

export const absenceRules = ['undefined-var', 'unused-token', 'theme-parity-gap'];

export const rules: Record<string, string> = {
  'hardcoded-color': 'Color literals bypass design tokens.',
  'hardcoded-spacing': 'Margins, padding or gaps bypass the spacing scale.',
  'hardcoded-typography': 'Font sizes or families bypass typography tokens.',
  'hardcoded-radius-shadow': 'Radii or shadows bypass surface tokens.',
  'tailwind-arbitrary-value': 'Arbitrary Tailwind values bypass the theme scale.',
  'undefined-var': 'A referenced custom property has no definition in scope.',
  'unused-token': 'A theme token has no references in scope.',
  'theme-parity-gap': 'A theme omits a token defined in another theme.',
  'duplicate-selector-drift': 'A selector sets conflicting values across files.',
  'important-override': 'An !important declaration overrides normal cascade order.',
  'z-index-chaos': 'A stacking value falls outside the z-index scale.',
  'inline-style-leak': 'Inline styles hardcode visual properties in markup.',
  'unit-inconsistency': 'Related properties mix length units.',
};
