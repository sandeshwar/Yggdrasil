# Change impact reports

Open **Impact** for a file. Choose a count to jump to all files, direct links, indirect links or likely tests. Filter by path and choose **Trace** beside a result to see how it reaches the selected file. To go the other way, use **Choose destination**. The five examples shown for a finding are a starting point. The likely tests filter searches the full set of results returned by the traversal.

The default includes type-only imports. In TypeScript, Vue and Svelte workspaces, clear **Include type-only imports and exports** to recalculate both directions, cycles and findings. The filter only excludes explicit type syntax. Mixed declarations still count. The Inspector and general workspace maps always show all indexed imports.

Open **Change brief** for the largest folder groups, an index timestamp and review guidance. **Download brief** saves plain text. **Export JSON** saves the full traversal and findings, including the type filter setting. Filtering the list by path or group changes neither export. Exports include relative paths and may contain import text. Review them before sharing outside the project.

| Check | Trigger | How to use the evidence |
| --- | --- | --- |
| Local imports | An import has no resolved target and explicitly uses a relative path, Python leading dots or a Rust `crate`, `self` or `super` prefix. | Inspect the import line. Check path spelling, generated sources and exclusions. Unsupported resolution rules can also produce a warning. |
| Test selection | Direct or indirect importers match test filenames or directories such as `*.spec.ts`, `test_*.py`, `*_test.go`, `*Test.java`, `tests/` or `__tests__/`. | Review the closest matches first. A direct match opens the import when its line is available. Otherwise the link opens line one. Test helpers can match, and tests with other naming conventions may be absent. No tests run automatically. |
| Change scope | Eight or more distinct direct importers span at least three parent folders, excluding likely tests and the selected file. | Review a sample of import lines from different folders before changing a public API. The thresholds are review heuristics. They do not determine ownership or guarantee a breaking change. |

The report uses only the file details and impact traversal already loaded. Truncated results can omit relevant links. [Language coverage](languages.md) also affects both dependency and report accuracy. An empty report cannot establish that a change is safe.

## Simulate removing a definition

Open **Simulate removing a symbol** on a JavaScript, TypeScript or Python file. Choose a callable definition. The incoming [knowledge graph](knowledge.md) identifies matched call sites and up to four levels of callers. Use the evidence links to inspect individual lines or export the scenario as JSON. The file-level counts above this section still describe the whole file. This simulation does not change the checkout, run a build or guarantee that a removal compiles.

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
