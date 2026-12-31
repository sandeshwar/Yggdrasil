# Find CSS issues with CSS parity

Open **More → Architecture → CSS parity** in the desktop app or browser. Desktop also has a shortcut in **Review**. Try the bundled demo and filter for `hardcoded-color` to see findings in `styles/components.css`.

![CSS parity in Yggdrasil with the seven demo findings and a link to the first hardcoded color](screenshots/css-parity.png)

Use **Folder** to narrow a large scan. Choose **All folders** to return to the workspace. Severity and rule counts cover the whole scan. If a result exceeds 500 locations, choosing a rule or severity can fetch matches beyond that limit. Text search runs locally over the loaded locations. You can search by file, line, selector, property or message.

The panel displays 25 findings per page. Open a file location in Source and use **Back** to return to the same finding, or choose **Ask Auri** for that location. **Preview replacement** shows a read-only suggestion.

A missing file can define a variable, use a token or override a value in another theme. On a partial scan, the panel withholds replacement previews and the score. It marks `undefined-var`, `unused-token` and `theme-parity-gap` as **not checked** and leaves them out of the counts and findings. Check the warnings before changing any values.

**Export JSON** saves the unfiltered report for the submitted folder, including the first 500 locations at most. It can include internal paths, token values, selectors and short source fragments. Inspect it before sharing.

## What the analyzer checks

| Question                                                        | Rule IDs                                                                                  |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Where do literal values bypass design tokens?                   | `hardcoded-color`, `hardcoded-spacing`, `hardcoded-typography`, `hardcoded-radius-shadow` |
| Are variables undefined, unused or inconsistent between themes? | `undefined-var`, `unused-token`, `theme-parity-gap`                                       |
| Where can declarations conflict?                                | `duplicate-selector-drift`, `important-override`, `z-index-chaos`                         |
| Which styles bypass the shared scale or mix units?              | `inline-style-leak`, `tailwind-arbitrary-value`, `unit-inconsistency`                     |

CSS Parity 0.3.0 scans indexed CSS, SCSS, Sass, Less, HTML, Vue, Svelte, Astro, JavaScript and TypeScript, including JSX, TSX and supported CSS-in-JS templates. It skips minified CSS and JS and TypeScript declaration files ending in `.d.ts`. A rule can point to a design decision worth checking even when the page looks correct. The score is a heuristic based on finding counts, severity and file counts.

CSS custom property names are case-sensitive. The analyzer reads `--\69 nk` and `--ink` as the same name in declarations and `var()` references. A dark theme that sets `--\69 nk: blue` can therefore block a preview that would replace `red` with `var(--ink)`. Locations and preview offsets still refer to the original source. If an escape leaves the name uncertain, the scan is partial.

The analyzer skips `var()` examples in text attributes such as `title`, `data-*` and `aria-*`, and in strings assigned directly to `textContent` or `innerText`. It checks inline styles and SVG presentation attributes such as `fill`.

The analyzer generally assumes that styles in the same package are available together. A token defined only in `<style media="print">` or `@media print` cannot supply an exact replacement. For a local `@import "tokens.css" print`, the importing sheet needs an unconditional path to the token before the panel offers a preview. This check follows nested imports and covers `supports()` conditions. A cascade layer alone does not restrict when the sheet loads.

Check the cascade, import order and dynamic styling before acting. Static analysis cannot determine the final computed style. Verify color contrast, layout and responsive behavior in the running application.

### How runtime theme variables are checked

[Appearance.tsx](../src/renderer/Appearance.tsx) reads a palette from [theme.ts](../src/renderer/theme.ts) and sets CSS variables on the document root.

```ts
for (const [name, color] of Object.entries(themes[scheme])) {
  root.style.setProperty('--' + name, color);
}
```

The [analyzer](../tools/css-parity/src/runtime.rs) follows the named import and reads the literal keys of each possible scheme. It recognizes `--ink` but still reports `--inkk`. It also treats these values as mutable, so it won't offer a safe replacement that could change color when the theme switches.

The same check works with local object literals, relative named imports, `Object.keys` and `Object.entries` in `for...of` loops and arrow callbacks to `forEach`. The palette module can export the declaration directly or use a list such as `export { colors as palette }`. A fixed selection such as `themes.dark` uses only that palette. The definitions apply to the package that runs the setter. External JSON tokens can suggest a name, but only the CSS or script that defines it makes a custom property available.

A call to `CSS.registerProperty` with a literal name also blocks exact replacements with that property. For example, `inherits: false` can give a child the registered initial color even when the document root sets a different color.

Include the setter, palette and stylesheets in the scan. For example, run `node scripts/yggdrasil.mjs . css-parity src/renderer --no-cache`. The analyzer never executes application code. Names supplied by an API or a module outside the scan can remain unresolved. Check those sources before adding a declaration or ignoring a prefix, which can also hide typos.

## Configure the scan

The optional workspace-root `css-parity.config.json` is read from the index. For example, to change severities, exclude generated styles and recognize a third-party prefix, use

```json
{
  "ignorePatterns": ["generated/**"],
  "ignoreVarPrefixes": ["--vendor-"],
  "allowedZIndex": [0, 1, 10, 100],
  "rules": {
    "hardcoded-color": "warning",
    "undefined-var": "error",
    "unused-token": "off"
  }
}
```

Severities are `error`, `warning`, `info` or `off`. For external design tokens, add `"tokenFiles": ["design/tokens.json"]` and supply an indexed DTCG JSON file such as `{"brand":{"primary":{"$value":"#3b82f6"}}}`. Paths must match workspace-relative indexed JSON paths, even during a folder scan. External tokens are suggestions only. For all settings see the [configuration parser](../tools/css-parity/src/config.rs).

To suppress a deliberate exception, place `/* css-parity-ignore-next-line hardcoded-color */` on the preceding line. The parser also supports `css-parity-ignore-line` and `css-parity-ignore-file`. Provide the rule name to avoid hiding unrelated findings.

## Terminal and agents

Build with `npm run build:main`, then use

```sh
node scripts/yggdrasil.mjs demo-project css-parity
node scripts/yggdrasil.mjs demo-project css-parity styles
```

The command builds an in-memory index and prints a JSON report. Read `summary`, `partial`, `warnings`, `summary.truncated` and `findings`. On partial scans, `summary.parityScore` is `null`. The report lists available previews with UTF-8 byte offsets into the indexed text. File lines and character columns start at one. A successful audit can include errors. The Yggdrasil command does not set a CI failure threshold.

With the [MCP host](agents.md) launched with `--source`, use `ygg_css_parity`. Replace the snapshot placeholder with the value from `ygg_status`.

```json
{
  "name": "ygg_css_parity",
  "arguments": { "dir": "styles", "ruleId": "hardcoded-color", "limit": 5, "expectedSnapshot": "SNAPSHOT" }
}
```

The optional `severity` and `ruleId` select exact matches before the location limit applies. The summary covers the whole scan. MCP returns 20 locations by default, up to 50 subject to the response budget. It omits patches, token values, selectors and raw warnings. Missing inputs set `partial` and the `audit_incomplete` reason. MCP omits the score in that case. Check the result flags before interpreting an empty list.

## Integration and limits

The language plugin continues to index selector names and stylesheet imports. CSS parity is an on-demand query. It adds no database tables or background tasks. The [desktop adapter](../src/main/analysis/cssParity.ts) and [browser worker](../src/renderer/browser/worker.ts) pass lazy indexed documents to [one shared adapter](../src/shared/cssParity/audit.ts). Desktop reads check the indexed file version. Browser reads use the selected in-memory snapshot. The nearest indexed `package.json` determines each file's package. A folder scan uses the root configuration and its referenced token files, even when they are outside the folder. Definitions and uses in source files outside the selected folder are excluded.

Both workers reuse a compiled WebAssembly module and create a fresh instance for each analysis pass. The module has no host imports, filesystem access or network access. The selected folder has a budget of 120,000 indexed paths, 2,000 source files, 512 KiB per file and 4 MiB of source. Stylesheets come first, followed by components and then scripts. The audit skips files that exceed the individual or remaining byte limit before reading them. Smaller files can still fit. Package detection checks up to 120,000 ancestor folders separately. The configuration limit is 64 KiB. Up to 16 token files may total 1 MiB. A report lists up to 500 findings. A partial scan, truncated result or empty folder cannot establish that a project is clean.

Both indexes track relevant files they cannot read, including files over the 1 MiB indexing limit. The indexes keep at most 512 omitted names and 32,768 characters of path metadata. If that record overflows, scans conservatively report partial coverage for every folder.

A direct `@import` of a local `.css` file makes the scan partial if the imported sheet is missing from the scanned package. For example, `@import "./extra.min.css";` triggers a warning even though the analyzer skips the minified file and reports no findings from it. The check recognizes quoted paths and `url()`. It skips remote URLs. Unrelated ignored files do not affect coverage.

### Maintaining the engine

Normal builds use the bundled [engine](../src/shared/cssParity/engine.wasm). Rust is needed only to rebuild the module or use the standalone [Rust project](../tools/css-parity/CHANGES.md). The native project retains its independent CLI, SARIF and Markdown output, baselines, write mode, watch mode, overlay rendering and standalone MCP server. Yggdrasil never starts those processes during an audit.

To rebuild from the repository root, install Rust 1.88.0 and its WebAssembly target, then run

```sh
rustup target add wasm32-unknown-unknown --toolchain 1.88.0
bash tools/css-parity/build-wasm.sh
cargo +1.88.0 test --locked --manifest-path tools/css-parity/Cargo.toml
npm run build
npm run test:run -- src/test/css-parity.test.ts src/test/css-parity-ui.test.tsx
npm run test:integration
```
