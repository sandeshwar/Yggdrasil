# Framework discovery

Workspace details show framework names alongside the files that led to each match. This is a quick way to locate the web application, API or desktop shell in a repository. Follow an evidence path to confirm which package belongs to the component you are exploring.

The [framework registry](../src/shared/frameworks.ts) runs in the desktop index worker and the in-memory browser worker. It inspects eligible filenames and selected manifest declarations in the current workspace. It does not execute scripts, evaluate configuration code, install packages, expand XML entities or contact a registry. Framework metadata never affects the dependency graph.

## What counts as evidence

| Source | Examples of detection rules |
| --- | --- |
| Exact configuration filenames | Angular, Next.js, Nuxt, Vue, Svelte, Astro, Remix, NestJS, React Native, Tauri |
| npm `package.json` dependency sections, including development, peer and optional dependencies | React, React Native, Angular, Vue, Svelte, SvelteKit, Next.js, Remix, Nuxt, Astro, Electron, Express, NestJS, Fastify, Tauri |
| `requirements.txt`, `pyproject.toml`, `Pipfile` | Django, Flask, FastAPI |
| JVM `pom.xml`, `build.gradle`, `build.gradle.kts` | Spring, Spring Boot, Ktor |
| .NET project SDK or reference attributes in `.csproj` | ASP.NET Core |
| Go `require` entries in `go.mod` | Gin, Echo |
| Ruby `Gemfile` and PHP `composer.json` | Rails, Sinatra, Symfony, Laravel |
| Cargo dependency tables in `Cargo.toml` | Axum, Actix Web, Rocket, Tauri |

A package can be an unused dependency or only needed for tests. An example configuration inside the repository also counts. The result describes potential technology usage and provides no evidence that a framework is installed, enabled, secure or running. Scripted declarations, unusual TOML or XML layouts, dependency aliases, version catalogs and generated manifests may be missed. Literal declarations inside block comments in build scripts can cause false positives. The rules for non-JSON manifests are deliberately limited to common forms.

The detector scans all indexed paths for exact configuration names. It requests at most 512 eligible manifests, prioritizing shorter paths with lexicographic tie-breaking. The text budget is 8,388,608 UTF-16 code units across manifests, with a per-manifest limit of 524,288. The line scanners skip lines above 4,096 units. Each detected framework keeps up to five evidence paths, ordered by length and then lexicographically. On desktop, changing a manifest, adding a path or removing a path triggers fresh detection. A scan without relevant changes reuses the prior result.

## Extend the catalog

Add a declarative rule to `frameworkPlugins` under a unique name. Package identifiers are specific to each ecosystem. Configuration names are exact basenames, and matching a filename never causes the detector to open it. Both kinds of evidence are optional independently.

```ts
const detector = createFrameworkDetector([
  ...frameworkPlugins,
  {
    name: 'Example',
    detail: 'Application server',
    packages: { npm: ['@example/server'], python: ['example-server'] },
    configurations: ['example.config.ts']
  }
])
```

For a new manifest format, add its parser and recognition rule to the same module. Return only matched names and relative evidence paths. Increment `LANGUAGE_VERSION` in `src/main/languages/index.ts` whenever persisted detection rules change. Check recognition, false positives, ignored files and bounds with `npm run test:run -- src/test/frameworks.test.ts src/test/browser.test.ts src/test/core.test.ts`.
