# Language plugins

Yggdrasil indexes local files and resolves imports against that same snapshot. A symbol is a declaration with a one-based line number. An import records the spelling of a source dependency, its line and, when resolution succeeds, a path in this workspace. The dependency map, impact and route views use resolved imports. A route shows a static relationship between files. It cannot prove that a path ran or rule out other runtime dependencies.

## Coverage

The desktop and browser workers share 21 analyzers and 20 additional file classifications. Exact extension and filename rules live in [the registry](../src/main/languages/index.ts). Unrecognized readable files remain available as text. Syntax highlighting in the source view has its own language coverage.

| Language | Extraction | Local resolution and limits |
| --- | --- | --- |
| TypeScript, JavaScript, including JSX and TSX | TypeScript syntax tree for named declarations, methods, top-level bindings, named arrows, import declarations, re-exports, import types, literal dynamic imports and CommonJS calls | Relative paths, directory entries, JS-to-TS suffixes, nearest TS/JS config, path aliases, workspace package names, simple package exports. Partial shadowing detection for `require`. No type checking, computed imports, global binding analysis or arbitrary bundler rules. |
| Vue, Svelte | Script blocks with original line numbers and literal script sources. Metadata attributes such as `data-src` leave the inline script intact. | Same resolution as JS. Template bindings, external preprocessors and generated code are outside the analyzer. |
| Python | Lezer syntax tree for classes, functions, type aliases, uppercase constants, imports, aliases and grouped relative imports | Relative dots, script directories, inferred package roots and conventional `src/` layouts. For `from pkg import name` a matching local child module takes priority over the package initializer. Attribute existence, re-exports and interpreter search paths remain unverified. |
| Go | Lezer syntax tree for grouped types, package variables, constants, functions, methods, interface methods and imports | The source and target must share the closest `go.mod` and the import must use its module prefix. Without a module, the resolver checks workspace-relative package directories. Package links skip test files and filenames starting with a dot or underscore. The resolver prefers a file matching the package directory name, then the lexicographically first eligible file. [Go call tracing](knowledge.md) uses this representative. No build tags or replacement directives. |
| Rust | Lezer syntax tree for functions, types, modules, traits, macros, constants, statics and nested import groups | File modules, inline module context and common `crate`, `self` and `super` paths. Ambiguous module files and explicit `#[path]` overrides have no inferred file-module edge. No macro expansion, Cargo feature evaluation or external crate lookup. |
| Java | Lezer syntax tree for annotations, records, classes, interfaces, fields, methods, constructors and imports | Qualified names, including static member imports, matched against conventional paths. Package wildcards stay unresolved. No build-system context. |
| Kotlin, Scala | Common type and method declarations and imports | Matches qualified names against conventional source paths. No build-system contexts or wildcard expansion. |
| C# | Common types, methods and using directives | Matches qualified names and unambiguous namespace directories. Project-specific root namespaces and partial types can obscure links. |
| C and C++ | Lezer C++ syntax tree for classes, structs, enums, unions, type aliases, namespaces, macros, function declarations, definitions and literal includes | Relative files, project paths and unique header names under include directories. Conditional branches may both contribute links. No preprocessor evaluation or toolchain include paths. C extensions and compiler attributes can affect recognition. |
| Objective-C | Common types, functions, macros and literal include/import directives | Same header lookup as C and C++. |
| Swift | Common types, functions and module import names | Imports remain unresolved without a project model. |
| PHP | Lezer syntax tree for classes, traits, interfaces, enums, methods, functions, grouped namespace imports and literal file loads, including `__DIR__` concatenation | Relative paths and PSR-4 class imports using the nearest indexed `composer.json`. No vendor loading, classmaps, runtime include path or arbitrary expressions. |
| Ruby | Common declarations and literal file loads | Relative files and Ruby library paths. No autoloaders or dynamic expressions. |
| CSS, Sass, SCSS, Less | Leading class selectors, literal import/use/forward directives | Relative files, matching extensions and common Sass partials. No generated selectors. |
| HTML, JSON, TOML, YAML, Markdown, XML, Shell, PowerShell, SQL, GraphQL, Protocol Buffers, Dockerfile, Makefile, Terraform, Dart, Lua, Elixir, R, Zig, Haskell | File classification and text navigation | No built-in symbol or import extraction. |

Syntax trees associate identifiers with their owning declarations across comments, wrapped lines and grouped statements. Lezer can recover from incomplete syntax, so results around a parse error may be partial. Kotlin, Scala, C#, Objective-C, Swift, Ruby and stylesheets still use line-oriented heuristics. Multiline or multiple declarations, unfamiliar quoted strings, conditional code, syntax errors and conventions that disagree with filenames can yield missing or incorrect links. Verify an edge by opening its source line. Ambiguous package names and header basenames are left unresolved. Unknown dependencies can be external libraries, missing files, ignored files or unsupported syntax.

## Processing and limits

The index first extracts facts per file, then resolves imports against a complete path set. A grouped Python import can yield multiple occurrences. Each member keeps its own line so that different submodules can resolve independently. Several names can link to the same file. Resolution tables are initialized once per resolver factory per pass. This allows a newly added file to satisfy older imports without reparsing their sources. The workers never run workspace configuration scripts or install a project's dependencies.

The registry drops empty strings, NUL-bearing strings and invalid line numbers. Names, kinds and import specifiers are limited to 512, 64 and 2,048 UTF-16 code units respectively. To bound repeated prefixes in grouped imports, the Lezer analyzers limit expanded import text to 4,194,304 UTF-16 units per file. Rust module lookup limits ancestor traversal to 128 syntax nodes. Line scanners skip declaration matching on lines over 4,096 code units while maintaining their comment state. A per-file parser exception leaves the source searchable and adds a warning subject to the worker's warning limit.

The JavaScript and TypeScript resolver also follows these links:

- Path aliases inherited through `extends`, including arrays and shared packages, and those of projects under `references`.
- Workspace packages whose manifest points at build output such as `dist`. The link leads to the matching source file.
- Private `#imports` and export patterns such as `./*`.
- Workers created with `new Worker(new URL('./worker.ts', import.meta.url))`.

A relative path, alias or workspace package that matches no file is counted as unresolved. Impact warns when such an import could name a file in the answer.

For plain JavaScript `require` calls, indexed runtime files and directory entries take precedence over TypeScript and bundler fallbacks. The JS resolver distinguishes literal CommonJS calls and TypeScript import assignments from ES imports when selecting package export conditions. It follows ordered `node`, `import`, `require` and `default` branches up to 16 levels deep. Bare Node built-ins stay external. When a named package declares an export map, a missing subpath, a null entry or a missing loader condition leaves the import unresolved. A named package root resolves inside the package directory even if a sibling file has the same basename. The JS resolver reads indexed `tsconfig.json`, `jsconfig.json` and `package.json` files. Go reads `go.mod`. PHP accepts PSR-4 strings or arrays from `autoload` and `autoload-dev`, chooses the most specific matching namespace prefix and leaves ambiguous matches unresolved. It skips mappings with more than 64 candidate roots. Manifest text above 512 Ki UTF-16 code units is ignored. Relative config inheritance follows up to 16 indexed TS/JS configurations, with cycle detection. Path rules accept exact keys and up to 1,024 single-wildcard keys, using up to 16 targets each. Configurations with other filenames, package-based inheritance, export patterns, custom conditions and virtual files require additional resolver support.

## Users of one declaration

In JavaScript, TypeScript and Python, impact and `affected` follow single top-level declarations. A change to one function lists the files that use that function and leaves out those that only import its neighbors. Other languages follow the whole file.

In Python, a changed decorated function also counts as a change to its module, because decorators such as `@app.route` register it when the module loads. Common wrappers such as `@property` and `@functools.lru_cache` do not. The analyzer follows the whole file when it cannot know the names in it. That happens after a syntax error or when `globals()`, `exec` or `__getattr__` appears at module level. Some valid syntax that the grammar does not accept has the same effect, such as `with open(a) as (b, c):`.

These Python links are not followed:

- Names in strings, such as Django settings or `importlib.import_module("app.tasks")`.
- Classes that a base class or metaclass collects when they are defined.
- Pytest fixtures. `affected` lists a changed `conftest.py` under `untraced`.

## Checks on real source

The [Flask and Django checkouts](field-test.md) were compared with CPython 3.12.14's `ast.parse`. For declarations the comparison used file, name and line. For imports it used distinct triples of file, imported member line and normalized module specifier. The parser matched both sets in these samples.

| Checkout | Python files compared | Named classes and functions | Distinct import locations and specifiers |
| --- | ---: | ---: | ---: |
| Flask 3.1.0 | 83 | 1,577 | 677 |
| Django 5.1.4 | 2,787 | 39,618 | 14,507 |

One additional Django file could not be parsed by CPython and was excluded from the comparison. These checks assess source extraction. Runtime binding and package selection require separate verification.

On [google/uuid at 2d3c2a9](https://github.com/google/uuid/tree/2d3c2a9cc518326daf99a383f07c4d3c44317e4d), the Go call graph for `uuid.go` linked `MustParse` to `Parse` at line 195 and `String` and `URN` to `encodeHex` at lines 274 and 283. Lezer recovered from two grammar errors elsewhere in that file, so the snapshot was marked partial.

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
4. Exercise valid and malformed code, comments, boundaries, ambiguous names and large input in `src/test/languages.test.ts` and `src/test/parserNavigation.test.ts`. Check browser compatibility in `src/test/browser.test.ts`. Run `npm run test:run -- src/test/languages.test.ts src/test/parserNavigation.test.ts src/test/goKnowledge.test.ts src/test/browser.test.ts`, `npm run typecheck` and `npm run build`.
