# Import boundaries

**Architecture → Boundaries** checks current resolved imports against a policy. Use **Refactoring simulator** to explore proposed moves or deletions separately.

In the demo, add a rule with the ID `ui`, **From** `src/App.tsx` and **To** `components`. Follow an import line to its source, open a target definition file, or choose **Ask Auri** to investigate the source line. The check itself sends no requests to a model or external service. Export the policy for CI or import a trusted JSON policy. Rules remain in this workspace session. An invalid replacement leaves the previous rules in place.

## Example policy

```json
{
  "version": 1,
  "rules": [
    {
      "id": "ui",
      "from": "src/App.tsx",
      "to": "components",
      "allow": ["components/Header.tsx"],
      "severity": "warning",
      "excludeTypes": false
    }
  ]
}
```

Each rule forbids a directed import from the given source into the given target. Both can be a file or folder. Folder matches include descendants with a complete path component. Names are case-sensitive and relative to the indexed root. Use forward slashes without leading or trailing slashes, dot components or wildcards. Rules can overlap. A link can violate multiple rules. Each resolved import occurrence counts separately.

- **id**, **from** and **to** are required. Use a unique ID of 1–64 ASCII letters, digits, dots, underscores or hyphens. Source and target must differ. Paths can have up to 512 characters.
- **severity** defaults to `error`. Use `warning` for advisory checks.
- **allow** can list up to eight distinct files or folders below the target. These exceptions apply only to this rule. Add exceptions to the JSON before importing it.
- **excludeTypes** defaults to `false`. Set it to `true` to omit imports explicitly marked as type-only by the index.
- Version 1 supports 1–64 rules in a regular UTF-8 JSON file up to 64 KiB. Unknown fields are rejected.

## CI

Build Yggdrasil with Node 24 using `npm ci` and `npm run build:main`. From that trusted checkout, run the built command against a separate project. Keep the policy in a trusted location outside unreviewed changes.

```sh
node scripts/boundaries.mjs /path/to/project /trusted/boundaries.json > report.json
```

The command performs a fresh in-memory scan. It reads the project and policy without running project build tools or writing a persistent index. Put the report outside the scanned project. Reports contain relative paths and line numbers that may be confidential.

| Exit | Meaning |
| --- | --- |
| 0 | No errors in the checked imports. Advisory warnings can still be present. |
| 1 | One or more errors. |
| 2 | Invalid input, failed scan or incomplete result. An incomplete result takes precedence over errors. |

A completed check prints one JSON report to stdout. Inspect `partial`, `missing`, per-rule counts and `findings`. Missing source, target or exception paths, index warnings and analysis limits mark the result incomplete. An unreadable source produces an index warning even if the rest of its folder was indexed. Intentionally excluded binary and non-UTF-8 files do not produce warnings. Input or execution errors go to stderr.

The rule pass considers up to one million indexed files, two million resolved imports, 134,217,728 path characters across files and import endpoints, and 16 million applicable rule checks. The first 200 violations are shown in index order. Counts include all inspected links. These budgets apply after indexing. Use a narrower root for very large projects and adjust the policy accordingly.

A successful result covers **direct, resolved imports** in the current index. Ignored and excluded files, unresolved imports, runtime loading, external packages and transitive paths are outside this check. A clean result does not establish isolation or prove that a build can succeed.
