# Change impact reports

Open **Impact** for a file. Select a finding's evidence path to inspect the cited source line. **Export report** saves the static impact results and findings as JSON. The export includes relative paths and may contain import text. Review these before sharing outside the project.

| Check | Trigger | How to use the evidence |
| --- | --- | --- |
| Local imports | An import has no resolved target and explicitly uses a relative path, Python leading dots or a Rust `crate`, `self` or `super` prefix. | Inspect the import line. Check path spelling, generated sources and exclusions. Unsupported resolution rules can also produce a warning. |
| Test selection | Direct or indirect importers match test filenames or directories such as `*.spec.ts`, `test_*.py`, `*_test.go`, `*Test.java`, `tests/` or `__tests__/`. | Review the closest matches first. A direct match opens the import when its line is available. Otherwise the link opens line one. Test helpers can match, and tests with other naming conventions may be absent. No tests run automatically. |
| Change scope | Eight or more distinct direct importers span at least three parent folders, excluding likely tests and the selected file. | Review a sample of import lines from different folders before changing a public API. The thresholds are review heuristics. They do not determine ownership or guarantee a breaking change. |

The report uses only the file details and impact traversal already loaded. Truncated results can omit relevant links. [Language coverage](languages.md) also affects both dependency and report accuracy. An empty report cannot establish that a change is safe.

## Add a report check

Report plugins are synchronous, trusted functions shipped with the application. Keep them deterministic, inexpensive and free of I/O. Never execute plugins from a selected repository. Each receives a frozen copy of the supplied facts. The host catches exceptions and validates findings. A worker or permission boundary does not protect the app from hostile plugin code or infinite loops.

```ts
import { createReporter, reportPlugins, type ReportPlugin } from './index.js'

const example: ReportPlugin = {
  name: 'Generated modules',
  analyze(detail) {
    const dependency = detail.imports.find(item =>
      item.target?.startsWith('generated/'))
    if (!dependency) return []
    return [{
      level: 'info',
      title: 'Check generated inputs',
      description: 'Review the source schema before editing generated code.',
      locations: [{ path: detail.path, line: dependency.line }]
    }]
  }
}

const customReport = createReporter([...reportPlugins, example])
```

Register the plugin in `reportPlugins` in `src/shared/reports/index.ts` to include it in the default report. The first valid registration for each name wins. Return plain data with a short title, an actionable description and one or more evidence locations that point to supplied workspace paths. Lines are one-based. The host accepts up to three findings per plugin and twelve total. For each finding, the first twenty proposed locations are checked and up to five distinct valid locations are shown. Test the check with `npm run test:run -- src/test/reports.test.ts`.
