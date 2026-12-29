//! Exercise runtime definitions through both the auditor and the actual fixer.
use super::Project;

struct Script<'a>(&'a str);

impl Script<'_> {
    fn project(&self, css: &str) -> Project {
        Project::new(&[("app.ts", self.0), ("app.css", css)])
    }

    fn missing(&self, css: &str, names: &[&str]) {
        self.project(css).missing(names);
    }

    fn fixed(&self, css: &str, expected: &str) {
        let project = self.project(css);
        let report = project.audit(&["--fix"]);
        assert_eq!(project.read("app.css"), expected, "{report}");
    }
}

#[test]
fn typed_entries_resolve_only_the_key() {
    for expr in ["'--' + k", "`--${k}`"] {
        Script(&format!("const p = {{ ink: 'blue' }};
            Object.entries(p).forEach(([k,v]: [string,string]) =>
                document.documentElement.style.setProperty({expr},v));"))
            .missing(".x{color:var(--ink);background:var(--inkk)}", &["inkk"]);
    }
}

#[test]
fn typed_runtime_overrides_block_fixes() {
    let css = ":root{--ink:red}.x{color:red}";
    for expr in ["'--' + k", "`--${k}`"] {
        Script(&format!("const p = {{ ink: 'blue' }};
            Object.entries(p).forEach(([k,v]: [string,string]) =>
                document.documentElement.style.setProperty({expr},v));"))
            .fixed(css, css);
    }
}

#[test]
fn named_exports_resolve_the_module_binding_before_checking_overrides() {
    let css = ":root{--ink:red}.card{color:red;background:var(--paper);border-color:var(--paperr)}";
    for source in [
        "export const palette = { ink: 'blue', paper: 'yellow' };",
        "const palette = { ink: 'blue', paper: 'yellow' }; export { palette };",
        "export { colors as palette }; const colors = { ink: 'blue', paper: 'yellow' };
         function example() { const colors = { paperr: 'black' }; }",
    ] {
        let p = Project::new(&[
            ("colors.js", source),
            ("app.js", "import { palette as theme } from './colors.js';
                for (const [key, value] of Object.entries(theme)) {
                    document.documentElement.style.setProperty('--' + key, value);
                }"),
            ("app.css", css),
        ]);
        p.missing(&["paperr"]);
        p.audit(&["--fix"]);
        assert_eq!(p.read("app.css"), css, "{source}");
    }
}

#[test]
fn reexports_and_type_exports_do_not_expose_same_named_local_objects() {
    Project::new(&[
        ("colors.ts", "const palette = { ghost: 'red' }; const types = { typo: 'red' };
            export { palette } from './other'; export { type types };"),
        ("app.ts", "import { palette, types } from './colors';
            Object.keys(palette).forEach(k => el.style.setProperty('--' + k, v));
            Object.keys(types).forEach(k => el.style.setProperty('--' + k, v));"),
        ("app.css", ".card{color:var(--ghost);fill:var(--typo)}"),
    ]).missing(&["ghost", "typo"]);
}

#[test]
fn literal_registrations_block_only_the_registered_property() {
    let script = Script(r#"window.CSS.registerProperty({
        syntax: '<color>', inherits: false, "name": '--ink', initialValue: 'blue'
    });
    // CSS.registerProperty({ name: '--paper' });
    const example = "CSS.registerProperty({ name: '--paper' })";
    other.registerProperty({ name: '--paper' });
    function demo(CSS) { CSS.registerProperty({ name: '--paper' }); }"#);
    script.fixed(":root{--ink:red;--paper:white}.card{color:red;background:white}",
        ":root{--ink:red;--paper:white}.card{color:red;background:var(--paper)}");
    script.missing(".card{color:var(--ink);fill:var(--paper)}", &["paper"]);
}

#[test]
fn typed_keys_and_function_parameters_keep_template_typos_visible() {
    Script("const p = { ink: 'blue' };
        Object.keys(p).forEach((k: string, i: number) => el.style.setProperty(`--a-${k}`,p[k]));
        Object.entries(p).forEach(function ([k,v]: [string,string]) {
            el.style.setProperty('--b-' + k,v);
        });")
        .missing(".x{color:var(--a-ink);fill:var(--b-ink);stroke:var(--a-inkk)}", &["a-inkk"]);
}

const NESTED: &str = "const p = { ink: 'red' };
    Object.keys(p).forEach(k => ['paper'].forEach(k =>
        document.documentElement.style.setProperty('--'+k,'blue')));";

#[test]
fn nested_literal_keys_replace_the_shadowed_binding() {
    Script(NESTED).missing(
        ".x{color:var(--ink);fill:var(--paper);stroke:var(--paperr)}",
        &["ink", "paperr"],
    );
}

#[test]
fn nested_setter_blocks_only_the_written_token() {
    Script(NESTED).fixed(
        ":root{--ink:red;--paper:white}.x{color:red;background:white}",
        ":root{--ink:red;--paper:white}.x{color:var(--ink);background:white}",
    );
}

#[test]
fn unknown_callbacks_shadow_only_their_own_parameters_and_body() {
    Script("const p = { ink: 'red' };
        Object.keys(p).forEach(k => {
            items.map(k => el.style.setProperty('--a-' + k,v));
            items.forEach((v,k: number) => el.style.setProperty(`--b-${k}`,v));
            items.map(([k,v]) => el.style.setProperty('--c-' + k,v));
            items.forEach(v => el.style.setProperty('--d-' + k,v));
            el.style.setProperty('--e-' + k,v);
        });").missing(
        ".x{color:var(--a-ink);fill:var(--b-ink);stroke:var(--c-ink);background:var(--d-ink);border:var(--e-ink)}",
        &["a-ink", "b-ink", "c-ink"],
    );
}

#[test]
fn direct_arrays_are_distinct_from_indexed_access() {
    Script("['paper', 'ink',].forEach((k: string) => el.style.setProperty(`--ui-${k}`,v));
        lookup['ghost'].forEach(k => el.style.setProperty('--ui-' + k,v));")
        .missing(".x{color:var(--ui-paper);fill:var(--ui-ink);stroke:var(--ui-ghost);border:var(--ui-inkk)}",
            &["ui-ghost", "ui-inkk"]);
}
