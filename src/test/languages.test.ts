import { describe, expect, it, vi } from 'vitest';
import {
  analyze,
  builtins,
  createRegistry,
  createResolver,
  languageFor,
  type LanguagePlugin,
} from '../main/languages/index.js';

describe('language registry', () => {
  it('supports exact names, case-insensitive extensions and an empty fallback', () => {
    expect(languageFor('/x/Makefile')).toBe('Makefile');
    expect(languageFor('View.TSX')).toBe('TypeScript');
    expect(languageFor('unrecognized.xyz')).toBe('Text');
    expect(analyze('unrecognized.xyz', 'import foo')).toEqual({ imports: [], symbols: [] });
  });

  it('isolates registries, filters invalid facts and accepts only known paths as destinations', () => {
    const example: LanguagePlugin = {
      name: 'Example',
      extensions: ['.demo'],
      analyze: () => ({
        symbols: [{ name: 'Run', kind: 'task', line: 0 }],
        imports: [{ specifier: 'tasks.demo', line: 1 }],
      }),
      createResolver: (workspace) => {
        expect(workspace.readConfig('../other')).toBeUndefined();
        return (_from, id) => id;
      },
    };
    const registry = createRegistry([...builtins, example]);
    const read = vi.fn();
    const resolve = registry.createResolver(['index.demo', 'tasks.demo'], read);
    expect(registry.languageFor('index.demo')).toBe('Example');
    expect(languageFor('index.demo')).toBe('Text');
    expect(registry.analyze('index.demo', '').symbols).toEqual([]);
    expect(resolve('index.demo', 'tasks.demo')).toBe('tasks.demo');
    expect(resolve('index.demo', '../other')).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects invalid registrations and collisions before indexing', () => {
    expect(() => createRegistry([{ name: 'Example', extensions: ['*'] }])).toThrow(/extension/);
    expect(() => createRegistry([...builtins, builtins[0]])).toThrow(/duplicate/);
    expect(() => createRegistry([...builtins, { name: 'Other', extensions: ['.ts'] }])).toThrow(
      /Conflicting/,
    );
  });
});

describe('JavaScript family', () => {
  it('extracts declarations, reexports, type-only and literal imports with line numbers', () => {
    const result = analyze(
      'app.tsx',
      [
        "import type { State } from './state';",
        "export * from './all';",
        'export const View = () => <Button />;',
        "const model = require('./model');",
        "async function boot() { await import('./boot'); await import(variable); }",
        'interface Props { click(): void }',
        'type Alias = import("./types").Name;',
        'class Example { run() {} }',
        "// import './fake'",
        'const fake = "require(\'decoy\')";',
      ].join('\r\n'),
    );
    expect(result.imports).toEqual([
      { specifier: './state', line: 1, typeOnly: true },
      { specifier: './all', line: 2 },
      { specifier: './model', line: 4, member: 'require' },
      { specifier: './boot', line: 5 },
      { specifier: './types', line: 7, typeOnly: true },
    ]);
    expect(result.symbols).toEqual(
      expect.arrayContaining([
        { name: 'View', kind: 'function', line: 3 },
        { name: 'boot', kind: 'function', line: 5 },
        { name: 'Props', kind: 'interface', line: 6 },
        { name: 'Alias', kind: 'type', line: 7 },
        { name: 'Example', kind: 'class', line: 8 },
        { name: 'run', kind: 'method', line: 8 },
      ]),
    );
  });

  it('follows nested binding names and skips property keys, defaults, holes and local variables', () => {
    const { symbols } = analyze(
      'rates.js',
      [
        'export const { tax:',
        '  salesTax, region: { rate: localRate = defaultRate },',
        '  [key]: [first, , ...tail], ...rest } = rates;',
        'let [ , { value }, last = 0 ] = input;',
        'function run({ param }) { const { hidden } = input; }',
      ].join('\r\n'),
    );
    expect(symbols).toEqual([
      { name: 'salesTax', kind: 'constant', line: 2 },
      { name: 'localRate', kind: 'constant', line: 2 },
      { name: 'first', kind: 'constant', line: 3 },
      { name: 'tail', kind: 'constant', line: 3 },
      { name: 'rest', kind: 'constant', line: 3 },
      { name: 'value', kind: 'variable', line: 4 },
      { name: 'last', kind: 'variable', line: 4 },
      { name: 'run', kind: 'function', line: 5 },
    ]);
  });

  it.each(['vue', 'svelte'])('preserves script positions for %s', (extension) => {
    const facts = analyze(
      'View.' + extension,
      '<template>Sample</template>\n<script setup lang="ts">\nimport Panel from "./Panel.vue";\n</script>\n<script>function render() {}</script>',
    );
    expect(facts.imports).toEqual([{ specifier: './Panel.vue', line: 3 }]);
    expect(facts.symbols).toEqual([{ name: 'render', kind: 'function', line: 5 }]);
  });

  it('resolves JS extension replacements, mixed directory imports and package subpaths', () => {
    const config: Record<string, string> = {
      'tsconfig.json': '{// comment\n"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}',
      'lib/package.json': '{"name":"@lib/shared","exports":{".":"./entry.ts","./ui":{"import":"./ui.tsx"}}}',
      'other/package.json': '{',
    };
    const paths = [
      'src/a.ts',
      'src/b.ts',
      'src/styles.css',
      'src/views/index.tsx',
      'lib/entry.ts',
      'lib/ui.tsx',
      'other/index.js',
      ...Object.keys(config),
    ];
    const resolve = createResolver(paths, (name) => config[name]);
    expect(resolve('src/a.ts', './b.js')).toBe('src/b.ts');
    expect(resolve('src/a.ts', '@/styles.css?inline')).toBe('src/styles.css');
    expect(resolve('src/a.ts', '@/views')).toBe('src/views/index.tsx');
    expect(resolve('src/a.ts', '@lib/shared')).toBe('lib/entry.ts');
    expect(resolve('src/a.ts', '@lib/shared/ui')).toBe('lib/ui.tsx');
    expect(resolve('src/a.ts', '../other')).toBe('other/index.js');
    expect(resolve('src/a.ts', 'external')).toBeUndefined();
    expect(resolve('src/a.ts', '../../../other')).toBeUndefined();
  });

  it('uses the root manifest for dot paths, trailing slashes and package names', () => {
    const resolve = createResolver(
      ['package.json', 'index.js', 'lib.js', 'app.cjs', 'test/check.cjs', '..js'],
      () => '{"name":"root-lib","main":"./lib.js"}',
    );
    for (const id of ['.', './', './test/..', 'root-lib']) {
      expect(resolve('app.cjs', id, 'require')).toBe('lib.js');
    }
    expect(resolve('test/check.cjs', '../', 'require')).toBe('lib.js');
    expect(resolve('app.cjs', '../', 'require')).toBeUndefined();
  });

  it('does not select arbitrary workspace packages with duplicate names', () => {
    const paths = ['src/x.ts', 'a/package.json', 'a/index.ts', 'b/package.json', 'b/index.ts'];
    const resolve = createResolver(paths, () => '{"name":"duplicate"}');
    expect(resolve('src/x.ts', 'duplicate')).toBeUndefined();
  });
});

describe('language-specific navigation', () => {
  it('indexes Python definitions, absolute, relative and aliased imports and skips docstrings', () => {
    const facts = analyze(
      'app/api/service.py',
      [
        '"""Example',
        'import fake',
        'class Fake:',
        '"""',
        'import os, logging as log',
        'from . import auth, model as m',
        'from ..users import User',
        'from shared.settings import config',
        'async def run():',
        '    return "import no"',
        'class Handler:',
        '    pass',
      ].join('\n'),
    );
    expect(facts.imports.map((dep) => dep.specifier)).toEqual([
      'os',
      'logging',
      '.auth',
      '.model',
      '..users',
      'shared.settings',
    ]);
    expect(facts.symbols).toEqual([
      { name: 'run', kind: 'function', line: 9 },
      { name: 'Handler', kind: 'class', line: 11 },
    ]);
    const resolve = createResolver([
      'app/api/service.py',
      'app/api/auth.py',
      'app/users/__init__.py',
      'src/shared/settings.py',
    ]);
    expect(resolve('app/api/service.py', '.auth')).toBe('app/api/auth.py');
    expect(resolve('app/api/service.py', '..users')).toBe('app/users/__init__.py');
    expect(resolve('app/api/service.py', 'shared.settings')).toBe('src/shared/settings.py');
    expect(resolve('app/api/service.py', 'os')).toBeUndefined();
  });

  it('requires a buildable Go representative and retains TypeScript resolution for import assignments', () => {
    const resolve = createResolver([
      'cmd/main.go',
      'pkg/.local.go',
      'pkg/_old.go',
      'pkg/pkg_test.go',
      'other/.local.go',
      'other/live.go',
      'app.ts',
      'config.js',
      'config.ts',
    ]);
    expect(resolve('cmd/main.go', 'pkg')).toBeUndefined();
    expect(resolve('cmd/main.go', 'other')).toBe('other/live.go');
    expect(resolve('app.ts', './config', 'require')).toBe('config.ts');
  });

  it('navigates Go imports through the closest module, ignoring tests and multiline strings', () => {
    const result = analyze(
      'cmd/main.go',
      [
        'package main',
        'import (',
        '   "fmt"',
        '   m "example.com/mod/model"',
        ')',
        '/*',
        'import "decoy"',
        '*/',
        'const Sample = \x60',
        'import "another"',
        '\x60',
        'func (s *Server) Start() {}',
      ].join('\n'),
    );
    expect(result.imports).toEqual([
      { specifier: 'fmt', line: 3 },
      { specifier: 'example.com/mod/model', line: 4 },
    ]);
    expect(result.symbols).toContainEqual({ name: 'Start', kind: 'method', line: 12 });
    const resolve = createResolver(
      ['go.mod', 'cmd/main.go', 'model/a_test.go', 'model/b.go', 'model/model.go'],
      () => 'module example.com/mod\ngo 1.24',
    );
    expect(resolve('cmd/main.go', 'example.com/mod/model')).toBe('model/model.go');
    expect(resolve('cmd/main.go', 'example.com/other/model')).toBeUndefined();
  });

  it('follows Rust crate, module and super imports', () => {
    const facts = analyze(
      'src/lib.rs',
      [
        'pub mod api;',
        'use crate::api::Client;',
        '// mod decoy;',
        'pub struct App {}',
        'pub(crate) async fn serve() {}',
      ].join('\n'),
    );
    expect(facts.imports).toEqual([
      { specifier: 'self::api', line: 1 },
      { specifier: 'crate::api::Client', line: 2 },
    ]);
    expect(facts.symbols).toContainEqual({ name: 'serve', kind: 'function', line: 5 });
    const resolve = createResolver(['src/lib.rs', 'src/api/mod.rs', 'src/api/network.rs', 'src/shared.rs']);
    expect(resolve('src/lib.rs', 'self::api')).toBe('src/api/mod.rs');
    expect(resolve('src/lib.rs', 'crate::api::Client')).toBe('src/api/mod.rs');
    expect(resolve('src/api/mod.rs', 'super::shared')).toBe('src/shared.rs');
    expect(resolve('src/api/mod.rs', 'self::network')).toBe('src/api/network.rs');
    expect(resolve('src/lib.rs', 'std::fs')).toBeUndefined();
  });

  it.each([
    [
      'App.java',
      'import com.example.Logger;',
      'public final class App {}',
      'App',
      'src/main/java/com/example/Logger.java',
    ],
    [
      'Main.kt',
      'import com.example.Logger',
      'suspend fun load() {}',
      'load',
      'src/main/kotlin/com/example/Logger.kt',
    ],
    ['Client.cs', 'using App.Services;', 'public sealed class Client {}', 'Client', 'App/Services/Api.cs'],
    ['main.cpp', '#include <lib/api.h>', 'int main() {}', 'main', 'lib/include/lib/api.h'],
    ['page.scss', '@use "colors";', '.label {', 'label', '_colors.scss'],
    ['app.rb', 'require_relative "utils"', 'def start()', 'start', 'utils.rb'],
    ['api.php', 'require_once("auth.php");', 'final class Api {}', 'Api', 'auth.php'],
  ])('links local dependencies in %s', (file, statement, declaration, name, target) => {
    const result = analyze(file, statement + '\n' + declaration);
    expect(result.symbols[0]).toMatchObject({ name, line: 2 });
    expect(createResolver([file, target])(file, result.imports[0].specifier)).toBe(target);
  });

  it('separates JVM and C# types while retaining static imports and unique namespaces', () => {
    const resolve = createResolver(['src/model/Order.cs', 'src/model/Order.java', 'src/model/Item.kt']);
    for (const from of ['Client.java', 'Client.kt', 'Client.kts', 'Client.scala']) {
      expect(resolve(from, 'model.Order')).toBe('src/model/Order.java');
      expect(resolve(from, 'model.Item.newItem')).toBe('src/model/Item.kt');
      expect(resolve(from, 'model')).toBeUndefined();
    }
    for (const from of ['Client.cs', 'Client.csx']) {
      expect(resolve(from, 'model.Order')).toBe('src/model/Order.cs');
      expect(resolve(from, 'model')).toBe('src/model/Order.cs');
    }
  });

  it('stops at an ambiguous qualified name even when a shorter prefix is unique', () => {
    const resolve = createResolver([
      'src/model.java',
      'a/src/model/Order.java',
      'b/src/model/Order.kt',
      'src/model.cs',
      'a/src/model/Order.cs',
      'b/src/model/Order.cs',
    ]);
    expect(resolve('Client.java', 'model.Order')).toBeUndefined();
    expect(resolve('Client.scala', 'model.Order.create')).toBeUndefined();
    expect(resolve('Client.cs', 'model.Order')).toBeUndefined();
    expect(resolve('Client.cs', 'model')).toBeUndefined();
  });

  it('does not infer a C header when the basename has multiple candidates', () => {
    const resolve = createResolver(['main.cpp', 'x/api.h', 'y/api.h']);
    expect(resolve('main.cpp', 'api.h')).toBeUndefined();
    expect(resolve('main.cpp', 'x/api.h')).toBe('x/api.h');
  });

  it('keeps manifest reads out of per-edge traversal on a 100k-path project', () => {
    const read = vi.fn(() => '{}');
    const paths = Array.from({ length: 100_000 }, (_, i) => 'src/file' + i + '.ts');
    const resolve = createResolver(['package.json', ...paths], read);
    for (let i = 0; i < 1000; ++i) {
      expect(resolve(paths[i], './file99999.js')).toBe(paths[99999]);
    }
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('accuracy and bounded input handling', () => {
  it('avoids treating require arguments, mocks and properties as static imports', () => {
    const result = analyze(
      'index.js',
      [
        'function execute(require) { require("./mock") }',
        '{ const require = spy(); require("./fake"); }',
        'deps.require("./property");',
        'require(moduleName);',
        'const text = "require(\\"./hidden\\")";',
        'require("./real");',
      ].join('\n'),
    );
    expect(result.imports).toEqual([{ specifier: './real', line: 6, member: 'require' }]);
  });

  it('supports exact alias precedence, inherited JSONC configuration and ignores cycles', () => {
    const records: Record<string, string> = {
      'pkg/tsconfig.json': '{"extends":"../tsconfig.json"}',
      'tsconfig.json':
        '{"extends":"./pkg/tsconfig.json","compilerOptions":{"paths":{"@/*":["fallback/*"],"@/version":["src/build"]}}}',
    };
    const resolve = createResolver(
      ['pkg/api.ts', 'fallback/version.ts', 'src/build.ts', ...Object.keys(records)],
      (file) => records[file],
    );
    expect(resolve('pkg/api.ts', '@/version')).toBe('src/build.ts');
    expect(resolve('pkg/api.ts', 'missing')).toBeUndefined();
    expect(resolve('pkg/api.ts', '/src/build.ts')).toBeUndefined();
  });

  it('keeps data scripts, commented code and generated lines out of the symbol index', () => {
    const facts = analyze(
      'Component.vue',
      [
        '<!-- <script>function fake(){}</script> -->',
        '<script type="application/json">{"name":"fake"}</script>',
        '<script src="./load.ts"/>',
        '<script setup>function real(){}</script>',
        '<script>'.repeat(50000),
      ].join('\r'),
    );
    expect(facts.symbols).toEqual([{ name: 'real', kind: 'function', line: 4 }]);
    expect(facts.imports).toEqual([{ specifier: './load.ts', line: 3 }]);
    expect(analyze('long.cpp', 'x'.repeat(900000) + '\nint main() {}').symbols).toEqual([
      { name: 'main', kind: 'function', line: 2 },
    ]);
  });

  it('preserves grouped Python imports and avoids implicit package-relative links', () => {
    const result = analyze(
      'src/app/index.py',
      [
        'from . import (',
        '  cache,',
        '  views as v,',
        ')',
        'import users, \\',
        '  config',
        'async def créer():',
        '    return 1',
      ].join('\n'),
    );
    expect(result.imports.map((d) => d.specifier)).toEqual(['.cache', '.views', 'users', 'config']);
    expect(result.symbols).toContainEqual({ name: 'créer', kind: 'function', line: 7 });
    const resolve = createResolver([
      'src/app/index.py',
      'src/app/__init__.py',
      'src/app/logging.py',
      'src/app/cache.py',
      'src/cache.py',
    ]);
    expect(resolve('src/app/index.py', 'logging')).toBeUndefined();
    expect(resolve('src/app/index.py', 'cache')).toBe('src/cache.py');
    expect(resolve('src/app/index.py', '.cache')).toBe('src/app/cache.py');
  });

  it('skips misleading Rust raw strings and nested comments and Go identifier prefixes', () => {
    const rust = analyze(
      'lib.rs',
      [
        'let text = r##"',
        'mod fake;',
        '"##;',
        '/*',
        '/* ignored */',
        'mod fake;',
        '*/',
        'pub mod real;',
      ].join('\n'),
    );
    expect(rust.imports).toEqual([{ specifier: 'self::real', line: 8 }]);
    expect(analyze('main.go', 'important := "not-an-import"').imports).toEqual([]);
  });
});
