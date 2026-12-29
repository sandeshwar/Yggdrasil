# css-parity 0.3.0

Still zero dependencies. Same flags, rule IDs and MCP tool names. The single
`main.rs` is now split into modules under `src/`.

## Build and test

    cargo build --release
    cargo test --release
    # or, without cargo:
    rustc -O --edition 2021 src/main.rs -o css-parity

## Behaviour changes to check before upgrading CI

- Exit code 2 for: a missing target, a target with no stylesheets or components,
  an invalid or missing config/baseline/token file, an unknown rule, severity,
  format or flag.
- `--severity` only filters the report. It no longer weakens `--fail-on`.
- `--fix` changes much less. See below.
- `undefined-var` with a fallback is now `info`.
- Yggdrasil resolves runtime CSS names from loops over literal palettes in
  local code and named relative imports. It checks the resulting keys in
  the setter's package and excludes mutable tokens from safe fixes.
- Tokens from external JSON are suggested, never applied automatically.
- Symlinks are not followed.
- Agent JSON is `schemaVersion` 1.2 and has a `warnings` list.
- Baselines: regenerate once. Fingerprints for duplicate-selector-drift changed.
- `--render-views` will not overwrite an `index.html` it did not create.

## When --fix rewrites a literal to var(--x)

All of these must hold:

- the token is defined in CSS, on `:root`/`html`/a theme selector, unconditionally;
- it has the same value in every theme, scope and media query, and is not set
  at run time;
- it is in the same package, and exactly one token fits;
- number and unit match exactly (`1em` is not `16px`);
- the literal is not inside a string, `url()`, a Sass/Less function or arithmetic,
  or an at-rule that does not accept `var()`.

Otherwise the finding says which token fits and why it was not applied.

## Limits

- It generally assumes styles in a package load together. A sheet reached
  through a conditional local CSS import needs an unconditional path from the
  consumer to supply a safe replacement. Media queries are not evaluated.
- `el.style.x = ...` and style objects outside `style={{}}` or styled templates
  are not checked.
- Variables built from data outside the scan, such as a remote theme,
  can still be reported as undefined. Ignoring a prefix can hide typos.
- Spacing, typography, z-index and theme-parity rules are judgement calls.
  Expect noise on third-party code, and set severities to taste.

## Suppressing a finding

    /* css-parity-ignore-next-line hardcoded-color */
    /* css-parity-ignore-line */
    /* css-parity-ignore-file z-index-chaos */
