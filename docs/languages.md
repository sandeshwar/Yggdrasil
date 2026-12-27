# Language plugins

Yggdrasil indexes local files and resolves imports against that same snapshot. A symbol is a declaration with a one-based line number. An import records the spelling of a source dependency, its line and, when resolution succeeds, a path in this workspace. The dependency map, impact and route views use resolved imports. A route shows a static relationship between files. It cannot prove that a path ran or rule out other runtime dependencies.

## Coverage

The desktop and browser workers share 21 analyzers and 20 additional file classifications. Exact extension and filename rules live in [the registry](../src/main/languages/index.ts). Unrecognized readable files remain available as text. Syntax highlighting in the source view has its own language coverage.

| Language | Extraction | Local resolution and limits |
| --- | --- | --- |
| TypeScript, JavaScript, including JSX and TSX | TypeScript syntax tree for named declarations, methods, top-level bindings, named arrows, import declarations, re-exports, import types, literal dynamic imports and CommonJS calls | Relative paths, directory entries, JS-to-TS suffixes, nearest TS/JS config, path aliases, workspace package names, simple package exports. Partial shadowing detection for `require`. No type checking, computed imports, global binding analysis or arbitrary bundler rules. |
| Vue, Svelte | Script blocks with original line numbers, literal script sources | Same resolution as JS. Template bindings, external preprocessors and generated code are outside the analyzer. |
| Python | Classes, functions, uppercase constants, imports, aliases and grouped relative imports | Relative dots, script directories, inferred package roots and conventional `src/` layouts. For `from pkg import name` and `from . import name`, a matching local child module takes priority. Otherwise the link points to the module or package initializer. Attribute existence, re-exports and interpreter search paths are not verified. |
| Go | Types, functions, methods, variables, constants and single or grouped imports | Closest `go.mod` module prefix. A package links to one representative file, preferring the package directory basename, then the lexicographically first non-test file. Other files in the package may also be relevant. No build tags or replacement directives. |
| Rust | Functions, types, modules, traits, constants and static declarations | File modules and common `crate`, `self`, `super` use paths. Grouped imports may stop at the shared prefix. No macros, Cargo features or external crates. |
| Java, Kotlin, Scala | Common type and method declarations and imports | Matches qualified names against conventional source paths. No build-system contexts or wildcard expansion. |
| C# | Common types, methods and using directives | Matches qualified names and unambiguous namespace directories. Project-specific root namespaces and partial types can obscure links. |
| C, C++, Objective-C | Common types, functions, macros and literal include/import directives | Relative files, project paths and unique header names under include directories. No preprocessor evaluation or toolchain include paths. |
| Swift | Common types, functions and module import names | Imports remain unresolved without a project model. |
| Ruby, PHP | Common declarations and literal file loads | Relative file lookup and Ruby library paths. No autoloaders or dynamic file expressions. |
| CSS, Sass, SCSS, Less | Leading class selectors, literal import/use/forward directives | Relative files, matching extensions and common Sass partials. No generated selectors. |
| HTML, JSON, TOML, YAML, Markdown, XML, Shell, PowerShell, SQL, GraphQL, Protocol Buffers, Dockerfile, Makefile, Terraform, Dart, Lua, Elixir, R, Zig, Haskell | File classification and text navigation | No built-in symbol or import extraction. |

Outside the JS family the analyzers use line-oriented syntax heuristics. Multiline or multiple declarations, unfamiliar quoted strings, conditional code, syntax errors and conventions that disagree with filenames can yield missing or incorrect links. Verify an edge by opening its source line. Ambiguous package names and header basenames are left unresolved. Unknown dependencies can be external libraries, missing files, ignored files or unsupported syntax.

## Processing and limits

The index first extracts facts per file, then resolves imports against a complete path set. A grouped Python import can yield multiple occurrences. Each member keeps its own line so that different submodules can resolve independently. Several names can link to the same file. Resolution tables are initialized once per resolver factory per pass. This allows a newly added file to satisfy older imports without reparsing their sources. The workers never run workspace configuration scripts or install a project's dependencies.

The registry drops empty strings, NUL-bearing strings and invalid line numbers. Names, kinds and import specifiers are limited to 512, 64 and 2,048 UTF-16 code units respectively. Line scanners skip declaration matching on lines over 4,096 code units while maintaining their comment state. A per-file parser exception leaves the source searchable and adds a warning subject to the worker's warning limit.

The JS resolver reads indexed `tsconfig.json`, `jsconfig.json` and `package.json` files. Go reads `go.mod`. Manifest text above 512 Ki UTF-16 code units is ignored. Relative config inheritance follows up to 16 indexed TS/JS configurations, with cycle detection. Path rules accept exact keys and up to 1,024 single-wildcard keys, using up to 16 targets each. Configurations with other filenames, package-based inheritance, export patterns, custom conditions and virtual files require additional resolver support.

## Add a language

Plugins are reviewed TypeScript modules shipped with the application. The registry checks registration conflicts and the shape of emitted facts. It does **not** isolate hostile plugin code. Never load a plugin or executable parser configuration from a scanned project. Keep plugins deterministic and synchronous, avoid network and filesystem calls, and account for large or malformed inputs.

A small example implements a fictional format whose use statements reference workspace-relative paths.

```ts
import { createRegistry, builtins, type LanguagePlugin } from './index.js'

const example: LanguagePlugin = {
  name: 'Example',
  extensions: ['.example'],
  analyze(_file, source) {
    const symbols = []
    const imports = []
    let line = 0
    for (const text of source.split(/\r\n?|\n/)) {
      line++
      const task = /^task (\w+)/.exec(text)
      const use = /^use (\S+)/.exec(text)
      if (task) symbols.push({ name: task[1], kind: 'task', line })
      if (use) imports.push({ specifier: use[1], line })
    }
    return { symbols, imports }
  },
  createResolver({ files }) {
    return (_from, id) => files.has(id) ? id : undefined
  }
}

const registry = createRegistry([...builtins, example])
const facts = registry.analyze('a.example', 'task run\nuse b.example')
const resolve = registry.createResolver(['a.example', 'b.example'])
resolve('a.example', facts.imports[0].specifier) // b.example
```

1. Place the plugin in `src/main/languages/`. Import its type from `./registry.js` to avoid a cycle with the built-in list.
2. Register it in `builtins` in `index.ts`. Each plugin needs a unique name and at least one lowercase dotted extension or exact filename. For a manifest-dependent plugin, coordinate the desktop allowlist and its change detection in `src/main/core/scan.ts`.
3. Increment `LANGUAGE_VERSION` for any classification, extraction or resolver change. This invalidates stale persisted analysis.
4. Exercise valid and malformed code, comments, boundaries, ambiguous names and large input in `src/test/languages.test.ts`. Check browser compatibility in `src/test/browser.test.ts`. Run `npm run test:run -- src/test/languages.test.ts src/test/browser.test.ts`, `npm run typecheck` and `npm run build`.
