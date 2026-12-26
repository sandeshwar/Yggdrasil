import { describe, expect, it, vi } from 'vitest';
import {
  createFrameworkDetector,
  detectFrameworks,
  frameworkPlugins,
  isFrameworkManifest,
} from '../shared/frameworks.js';

const names = (path: string, text: string) => detectFrameworks([path], () => text).map((f) => f.name);

describe('framework detection', () => {
  it('attributes evidence to exact workspace files without executing configuration', () => {
    const read = vi.fn((path: string) => {
      if (path === 'web/package.json')
        return '{"dependencies":{"next":"15","react":"19"},"devDependencies":{"electron":"45"}}';
      if (path === 'server/requirements.txt') return '# django==2.0\nfastapi[standard]>=0.9\n';
      throw new Error('Unexpected read');
    });
    const frameworks = detectFrameworks(
      [
        'server/.env',
        'server/requirements.txt',
        'web/package.json',
        'web/next.config.js',
        'web/App.tsx',
        'web/not-a-package.json',
      ],
      read,
    );
    expect(frameworks.map((f) => f.name)).toEqual(['React', 'Next.js', 'Electron', 'FastAPI']);
    expect(frameworks.find((f) => f.name === 'Next.js')?.evidence).toEqual([
      'web/package.json',
      'web/next.config.js',
    ]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(isFrameworkManifest('web/App.tsx')).toBe(false);
    expect(isFrameworkManifest('web/package.json')).toBe(true);
  });

  it.each([
    [
      'package.json',
      '{"peerDependencies":{"@angular/core":"^18"},"optionalDependencies":{"@nestjs/core":"10"}}',
      ['Angular', 'NestJS'],
    ],
    ['package.json', '{"name":"react","scripts":{"dev":"next"},"dependencies":{"flask":"3"}}', []],
    ['package.json', '{"dependencies":null}', []],
    ['package.json', '{"dependencies":{"next":"15"}', []],
    ['composer.json', '{"require":{"laravel/framework":"^10"}}', ['Laravel']],
    ['Pipfile', '[packages]\nflask = "*"\n# django = "*"', ['Flask']],
    [
      'pyproject.toml',
      '[project]\ndescription = "flask"\ndependencies = [\n  "Django>=4",\n  "fastapi[standard]"\n]',
      ['Django', 'FastAPI'],
    ],
    ['pyproject.toml', '[tool.poetry.dependencies]\nFlask = "^3"\n[tool.flask]\ndjango = true', ['Flask']],
    [
      'Cargo.toml',
      '[package]\nname = "rocket"\n[dependencies]\naxum = "0.8"\nactix-web = { version = "4" }',
      ['Axum', 'Actix Web'],
    ],
    ['go.mod', 'module example.test\nrequire (\n github.com/gin-gonic/gin v1.3.0\n)\n', ['Gin']],
    ['Gemfile', "gem 'rails', '~> 8.0'\n# gem 'sinatra'", ['Rails']],
    ['App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>', ['ASP.NET Core']],
    [
      'pom.xml',
      '<!-- <groupId>org.springframework</groupId> -->\n<groupId>org.springframework.boot</groupId>',
      ['Spring Boot'],
    ],
    ['build.gradle.kts', 'implementation("io.ktor:ktor-server-core:1.0")', ['Ktor']],
    ['build.gradle', "implementation 'org.springframework:spring-context:6.0'", ['Spring']],
  ])('recognizes simple declarations in %s', (file, content, expected) => {
    expect(names('app/' + file, content)).toEqual(expected);
  });

  it('bounds manifest probing and keeps deterministic evidence in monorepos', () => {
    const paths = Array.from({ length: 10000 }, (_, i) => 'services/' + i + '/package.json');
    const read = vi.fn(() => '{"dependencies":{"react":"*"}}');
    const first = detectFrameworks(paths, read);
    expect(read).toHaveBeenCalledTimes(512);
    expect(first[0].evidence).toHaveLength(5);
    expect(detectFrameworks(paths.reverse(), read)).toEqual(first);
    expect(names('requirements.txt', 'django\n' + ' '.repeat(512 * 1024))).toEqual([]);
    const budget = vi.fn(() => ' '.repeat(512 * 1024));
    detectFrameworks(paths, budget);
    expect(budget).toHaveBeenCalledTimes(16);
  });

  it('allows new declarative rules without giving plugins direct file access', () => {
    const extra = {
      name: 'Example',
      detail: 'Build tools',
      packages: { npm: ['@example/core'] },
      configurations: ['example.config.ts'],
    };
    const detector = createFrameworkDetector([...frameworkPlugins, extra]);
    const result = detector(
      ['example.config.ts', 'package.json'],
      () => '{"dependencies":{"@example/core":"*"}}',
    );
    expect(result).toEqual([
      { name: 'Example', detail: 'Build tools', evidence: ['package.json', 'example.config.ts'] },
    ]);
    expect(() => createFrameworkDetector([extra, extra])).toThrow(/duplicate/);
  });
});
