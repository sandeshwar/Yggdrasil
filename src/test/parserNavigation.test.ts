import { File as NodeFile } from 'node:buffer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceIndex } from '../main/core/index.js';
import { analyze, createResolver } from '../main/languages/index.js';
import { MemoryIndex } from '../renderer/browser/memory.js';
import { select } from '../renderer/browser/files.js';
import type { Detail } from '../shared/platform.js';

describe('syntax-based navigation', () => {
  it('preserves semicolon groups, dotted imports, type aliases, decorators and bare CR in Python', () => {
    const { symbols, imports } = analyze(
      'server.py',
      [
        'import os.path as system; from . import util',
        'class User:',
        '  @property',
        '  def nested(self): return "import fake"',
        'MAX = MIN = 0; ENABLED: bool = True',
        'type Result[T] = tuple[T, int]',
        'from ...service import (',
        '    load as fetch, # member',
        '    save,',
        ')',
      ].join('\r'),
    );
    expect(symbols).toEqual([
      { name: 'User', kind: 'class', line: 2 },
      { name: 'nested', kind: 'function', line: 4 },
      { name: 'MAX', kind: 'constant', line: 5 },
      { name: 'MIN', kind: 'constant', line: 5 },
      { name: 'ENABLED', kind: 'constant', line: 5 },
      { name: 'Result', kind: 'type', line: 6 },
    ]);
    expect(imports).toEqual([
      { specifier: 'os.path', line: 1 },
      { specifier: '.util', member: '.util', line: 1 },
      { specifier: '...service', member: 'load', line: 8 },
      { specifier: '...service', member: 'save', line: 9 },
    ]);
  });

  it('recognizes grouped Go names, aliases, receivers and interfaces without reporting locals', () => {
    const { symbols, imports } = analyze(
      'orders.go',
      [
        'package app',
        'import (alias "example/price"; _ `log`)',
        'type (Warehouse struct{}; Store interface { Save(int) error })',
        'const ( Low = iota; High )',
        'var Unused, Total int',
        'func (s *Warehouse)',
        ' Save(x int) error {var local int; return nil}',
      ].join('\n'),
    );
    expect(symbols.map((s) => s.name)).toEqual([
      'Warehouse',
      'Store',
      'Save',
      'Low',
      'High',
      'Unused',
      'Total',
      'Save',
    ]);
    expect(symbols).toContainEqual({ name: 'Save', kind: 'method', line: 7 });
    expect(imports).toEqual([
      { specifier: 'example/price', line: 2 },
      { specifier: 'log', line: 2 },
    ]);
  });

  it('expands Rust import groups at the leaf and resolves the inline module context', () => {
    const root = 'src/lib.rs';
    const { imports } = analyze(
      root,
      [
        'use crate::api::{self, Client as User,',
        '  auth::{Login, Logout},',
        '  log::*',
        '}; mod inner { mod r#type; use super::api::Client; }',
        '#[path = "other.rs"] mod redirected;',
        'mod collision;',
      ].join('\n'),
    );
    expect(imports.map((d) => [d.specifier, d.line])).toEqual([
      ['crate::api', 1],
      ['crate::api::Client', 1],
      ['crate::api::auth::Login', 2],
      ['crate::api::auth::Logout', 2],
      ['crate::api::log', 3],
      ['self::r#type', 4],
      ['super::api::Client', 4],
      ['self::collision', 6],
    ]);
    const api = 'src/api/mod.rs',
      auth = 'src/api/auth.rs';
    const resolve = createResolver([
      root,
      api,
      auth,
      'src/api/log.rs',
      'src/inner/type.rs',
      'src/type.rs',
      'src/collision/mod.rs',
      'src/collision.rs',
    ]);
    expect(imports.map((d) => resolve(root, d.specifier, d.member))).toEqual([
      api,
      api,
      auth,
      auth,
      'src/api/log.rs',
      'src/inner/type.rs',
      api,
      undefined,
    ]);
  });

  it('resolves static Java imports through comments and recognizes records and method names', () => {
    const { imports, symbols } = analyze(
      'Order.java',
      [
        'import com. /* break */ x.',
        ' Foo; import static io.log.Tools.*; import io.util.*;',
        'public record Order(int id) {',
        ' @Override public String',
        ' toString() { return "import fake;"; } static final int MAX=1, MIN=0; }',
      ].join('\r\n'),
    );
    const resolve = createResolver(['src/com/x/Foo.java', 'src/io/log/Tools.java', 'src/io/util.java']);
    expect(imports.map((d) => resolve('Order.java', d.specifier, d.member))).toEqual([
      'src/com/x/Foo.java',
      'src/io/log/Tools.java',
      undefined,
    ]);
    expect(symbols.map((s) => s.name)).toEqual(['Order', 'id', 'toString', 'MAX', 'MIN']);
    expect(symbols[2]).toEqual({ name: 'toString', kind: 'method', line: 5 });
  });

  it('distinguishes C function pointers, aliases, tag references and pointer returns', () => {
    const { imports, symbols } = analyze(
      'service.c',
      [
        '#define COUNT(x) ((x)+1)',
        '#include "orders.h"',
        'typedef unsigned long ID; typedef void (*Callback)(int);',
        'const char *',
        'find(int n) { return 0; }',
        'int (*other)(int);',
        'struct Item; struct Item* load();',
        '#include COMPUTED_HEADER',
      ].join('\n'),
    );
    expect(symbols.map((s) => s.name)).toEqual(['COUNT', 'ID', 'Callback', 'find', 'Item', 'load']);
    expect(symbols[3]).toEqual({ name: 'find', kind: 'function', line: 5 });
    expect(imports).toEqual([{ specifier: 'orders.h', line: 2 }]);
  });

  it('recognizes C++ templates, excluding apparent includes and functions inside raw strings', () => {
    const { imports, symbols } = analyze(
      'store.cpp',
      [
        'namespace service { template<class T> class Store { public: T find(); }; }',
        'const char *example = R"(',
        'int fake(){}',
        '#include <fake.h>',
        ')";',
        'template<class T> T service::Store<T>::find(){ return T(); }',
      ].join('\n'),
    );
    expect(imports).toEqual([]);
    expect(symbols.map((s) => s.name)).toEqual(['service', 'Store', 'find', 'find']);
    expect(symbols[3].line).toBe(6);
  });

  it('ignores HTML, PHP dynamic paths, aliases and ambiguous PSR-4 matches', () => {
    const root = 'app/index.php';
    const { imports, symbols } = analyze(
      root,
      [
        '<p>class Fake {}</p><?php',
        'use Store\\Ops\\{Client as C, Helpers\\Cart};',
        'include_once __DIR__ . "/file.php";',
        'require($base . "/file.php"); include "file" . ".php"; include "$variable.php";',
        'trait Logger { public static function info() {} }',
      ].join('\n'),
    );
    expect(symbols.map((s) => s.name)).toEqual(['Logger', 'info']);
    const config = vi.fn(() =>
      JSON.stringify({ autoload: { 'psr-4': { 'Store\\Ops\\': ['src/', 'lib/'] } } }),
    );
    const resolve = createResolver(
      [
        root,
        'app/composer.json',
        'app/src/Client.php',
        'app/lib/Client.php',
        'app/src/Helpers/Cart.php',
        'app/file.php',
      ],
      config,
    );
    expect(imports.map((d) => resolve(root, d.specifier, d.member))).toEqual([
      undefined,
      'app/src/Helpers/Cart.php',
      'app/file.php',
    ]);
    expect(config).toHaveBeenCalledTimes(1);
  });

  it('bounds repeated import prefixes and survives incomplete source without manufacturing links', () => {
    const prefix = 'p'.repeat(2000);
    expect(() => analyze('pkg.py', 'from ' + prefix + ' import (' + 'a,'.repeat(2200) + ')')).toThrow(
      /Expanded imports/,
    );
    expect(analyze('bad.rs', 'use crate::' + 'p'.repeat(2049) + '::{Item};').imports).toEqual([]);
    expect(analyze('bad.php', '<?php require $dynamic; /* require "fake.php";').imports).toEqual([]);
    expect(analyze('bad.go', 'package app\nimport "unfinished').imports).toEqual([]);
  });

  it('shares resolved parser facts across desktop and browser, relinking unchanged PHP after a manifest edit', async () => {
    const manifest = (folder: string) => JSON.stringify({ autoload: { 'psr-4': { 'Shop\\': folder } } });
    const sources: Record<string, string> = {
      'composer.json': manifest('src'),
      'index.php': '<?php use Shop\\Cart; $cart = new Cart();',
      'src/Cart.php': '<?php class Cart {}',
      'lib/Cart.php': '<?php class Cart {}',
      'src/lib.rs': 'mod inner { mod item; }',
      'src/inner/item.rs': 'pub struct Widget {}',
      'go.mod': 'module example.com/shop',
      'cmd/main.go': 'package main\nimport "example.com/shop/carts"',
      'carts/carts.go': 'package carts\nfunc Open() {}',
      'Order.java': 'import static model.Store.*; public class Order {}',
      'model/Store.java': 'package model; public class Store {}',
      'store.cpp': '#include <shop/common.h>\nint main() {}',
      'include/shop/common.h': 'void store();',
    };
    const selection = select(
      Object.entries(sources).map(([name, text]) => {
        const file = new NodeFile([text], path.basename(name));
        Object.defineProperty(file, 'webkitRelativePath', { value: 'project/' + name });
        return file as unknown as File;
      }),
    );
    const memory = await MemoryIndex.build(selection);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ygg-parsers-'));
    const index = new WorkspaceIndex(dir, ':memory:');
    try {
      for (const [file, text] of Object.entries(sources)) {
        const dest = path.join(dir, file);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, text);
      }
      expect(index.refresh().warnings).toEqual([]);
      for (const [file, target] of Object.entries({
        'index.php': 'src/Cart.php',
        'src/lib.rs': 'src/inner/item.rs',
        'cmd/main.go': 'carts/carts.go',
        'Order.java': 'model/Store.java',
        'store.cpp': 'include/shop/common.h',
      })) {
        const desktop = index.detail(file);
        const browser = memory.execute({ type: 'detail', path: file }) as Detail;
        expect(desktop.imports[0]?.target).toBe(target);
        expect(browser.imports).toEqual(desktop.imports);
        expect(browser.symbols).toEqual(desktop.symbols);
      }
      fs.writeFileSync(path.join(dir, 'composer.json'), manifest('lib/'));
      expect(index.refresh().reused).toBe(Object.keys(sources).length - 1);
      expect(index.detail('index.php').imports[0].target).toBe('lib/Cart.php');
    } finally {
      index.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
