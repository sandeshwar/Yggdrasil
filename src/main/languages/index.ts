import { createRegistry, type LanguagePlugin } from './registry.js';
import { javascriptPlugins } from './javascript.js';
import { compiledPlugins } from './compiled.js';
import { python } from './python.js';
import { go } from './go.js';
import { rust } from './rust.js';
import { otherPlugins } from './other.js';

export { createRegistry };
export { isResolverConfig } from './lookup.js';
export type { Analysis, Definition, Dependency, LanguagePlugin, Resolver, Workspace } from './registry.js';

/** Change alongside any analysis change so persisted indexes are invalidated. */
export const LANGUAGE_VERSION = '15';

export const builtins: readonly LanguagePlugin[] = [
  ...javascriptPlugins,
  python,
  go,
  rust,
  ...compiledPlugins,
  ...otherPlugins,
];

export const { languageFor, analyze, createResolver } = createRegistry(builtins);
