//! Focused end-to-end checks for the script and markup scanners.
use super::Project;
use crate::count;
use std::fs;

#[test]
fn ignores_inert_css_and_keeps_live_references() {
    Project::new(&[
        ("a.css", r#".x { content: "var(--example)"; background: url("var(--url)"); color: var(--live); }"#),
        ("a.ts", r#"const sheet = css`
            /* var(--comment) */
            // var(--line)
            content: 'var(--text)';
            color: var(--active);
        `;
        const demo = "/* --live: blue; var(--dead) */";
        const other = { color:// var(--ignored)
            'var(--actual)' };
        const re = /var(--regex)/;
        "#),
        ("b.astro", "---\nconst foo = 1\n---\n<style>/* var(--hidden) */</style><script>// var(--also-hidden)\n</script>"),
    ]).missing(&["live", "active", "actual"]);
}

#[test]
fn text_examples_do_not_count_as_uses_or_hide_unused_tokens() {
    let p = Project::new(&[
        ("index.html", r#"<button title="var(--unused)" data-demo="var(--data)" aria-label="var(--label)"
            style="color:var(--ink)">Help</button><svg><rect fill="var(--brand)"/></svg>"#),
        ("app.js", r#"el.textContent = 'Try var(--example)';
            el.innerText = `Try var(--hint)`;
            el.style.color = 'var(--live)';
            el.style.setProperty('background', 'var(--paper)');"#),
        ("page.tsx", r#"<div title="var(--tip)" data-demo={'var(--sample)'} style={{color: 'var(--jsx)'}} />"#),
        ("a.css", ":root{--unused:red}"),
    ]);
    p.missing(&["ink", "brand", "live", "paper", "jsx"]);
    assert_eq!(p.rule("unused-token").len(), 1);
}

#[test]
fn text_content_can_still_install_a_stylesheet_override() {
    Project::new(&[
        ("a.css", ":root{--ink:red}.card{color:red}"),
        ("app.js", "const sheet = document.createElement('style'); sheet.textContent = ':root{--ink:blue}';"),
    ]).assert_untouched("a.css");
}

#[test]
fn component_styles_keep_case_and_ignore_comments() {
    let p = Project::new(&[
        ("panel.svelte", r#"<div style:--myInk={ink} style:color={'red'}></div>
            <style>.x { color: var(--myInk); background: var(--myink); }</style>"#),
        ("a.html", r#"<b style="/* var(--ghost); color: red; */ padding: 12px; color: VAR(--real)"></b>"#),
        ("b.vue", r#"<div :style="[base, { color: 'blue' }]"/>"#),
        ("c.tsx", r#"const node = <i style={ok ? { color: ('green') } : theme} />"#),
    ]);
    p.missing(&["myink", "real"]);
    let out = p.audit(&[]);
    assert_eq!(count(&out, "inline-style-leak"), 4, "{out}");
    assert!(out.contains("padding: 12px") && !out.contains("color: VAR("), "{out}");
}

#[test]
fn read_apis_and_unrelated_strings_do_not_define_names() {
    Project::new(&[
        ("a.ts", r#"el.style.getPropertyValue('--read');
        el.style.removeProperty('--removed');
        el.style.setProperty( /* note */ '--set', value);
        const docs = "el.style.setProperty('--demo', value)";
        const flag = ok ? '--choose' : '--other';"#),
        ("a.css", ".x{color:var(--read);background:var(--removed);border:var(--demo);fill:var(--set)}"),
    ]).missing(&["read", "removed", "demo"]);
}

#[test]
fn palette_inference_tracks_shadowing_and_loop_extent() {
    Project::new(&[
        ("a.ts", r#"const palette = { outer: 'red' };
        function apply(palette: Record<string,string>) {
            Object.keys(palette).forEach(k => el.style.setProperty(`--param-${k}`, palette[k]));
        }
        Object.keys(palette).forEach(k => {
            { const k = 'x'; el.style.setProperty('--block-' + k, value); }
            items.forEach((k) => { el.style.setProperty('--inner-' + k, value); });
            el.style.setProperty('--ok-' + k, value);
        });
        for (const k of Object.keys(palette)) log(k)
        el.style.setProperty('--later-' + k, value);
        "#),
        ("a.css", ".x{color:var(--param-outer);background:var(--block-outer);fill:var(--inner-outer);stroke:var(--later-outer);border:var(--ok-outer)}"),
    ]).missing(&["param-outer", "block-outer", "inner-outer", "later-outer"]);
}

#[test]
fn palette_forms_keep_exact_names_and_packages() {
    Project::new(&[
        ("ui/package.json", "{}"),
        ("ui/a.ts", r#"const theme = { ink: 'red' };
        Object.entries(theme).forEach(([key, value], i) => el.style.setProperty(`--ui-${key}-fg`, value));
        Object.keys(theme).forEach(function (k) { el.style.setProperty('--ui-' + k + '-bg', theme[k]); });
        const vars = { '--paper': 'white' };
        for (const [k,v] of Object.entries(vars)) el.style.setProperty(k,v);
        "#),
        ("ui/a.css", ".x{color:var(--ui-ink-fg);background:var(--ui-ink-bg);fill:var(--paper);stroke:var(--ui-typo-fg)}"),
        ("other/package.json", "{}"),
        ("other/a.css", ".x{color:var(--ui-ink-fg);background:var(--ui-ink-bg);fill:var(--paper)}"),
    ]).missing(&["ui-typo-fg", "ui-ink-fg", "ui-ink-bg", "paper"]);
}

#[test]
fn arrow_returning_a_template_cannot_break_tag_matching() {
    let out = Project::new(&[("a.ts", "const message = n => n < 1 ? n : (x => `hello ${n}`); const Box = styled.div`color: red;`;")]).audit(&[]);
    assert_eq!(count(&out, "hardcoded-color"), 1, "{out}");
}

#[test]
fn only_class_attributes_are_rewritten() {
    let file = "view.tsx";
    let p = Project::new(&[
        ("theme.css", ":root { --red: #ff0000; }"),
        (file, r#"const subclass="bg-[#ff0000]";
        const view = <div data-class="bg-[#ff0000]" className = "bg-[#ff0000]" />;"#),
    ]);
    p.audit(&["--fix"]);
    let result = fs::read_to_string(p.0.join(file)).unwrap();
    assert!(result.contains(r#"subclass="bg-[#ff0000]""#), "{result}");
    assert!(result.contains(r#"data-class="bg-[#ff0000]""#), "{result}");
    assert!(result.contains(r#"className = "bg-[var(--red)]""#), "{result}");
}

#[test]
fn component_script_palette_is_independent_of_markup_and_other_scripts() {
    Project::new(&[("view.vue", r#"
        <template><p>`example</p></template>
        <script>const colors = { wrong: 'red' };</script>
        <script setup>
          const colors = { right: 'blue' };
          Object.keys(colors).forEach(k => root.style.setProperty(`--theme-${k}`, colors[k]));
        </script>
        <style>.card { color: var(--theme-right); background: var(--theme-wrong); }</style>
    "#)]).missing(&["theme-wrong"]);
}

#[test]
fn unrelated_key_and_shadowed_object_do_not_infer_a_palette() {
    Project::new(&[
        ("app.ts", r#"const theme = { ink: 'red' };
            Object.keys(theme).forEach(k => el.style.setProperty(`--ui-${other}`, theme[k]));
            function apply(Object) {
                Object.keys(theme).forEach(k => el.style.setProperty(`--x-${k}`, theme[k]));
            }"#),
        ("a.css", ".a { color: var(--ui-ink); background: var(--x-ink); }"),
    ]).missing(&["ui-ink", "x-ink"]);
}

#[test]
fn jsx_fixes_only_rendered_class_literals() {
    let source = r#"const mode = "p-[13px]";
const className = "p-[13px]";
const a = <div className={mode === "p-[13px]" ? "on" : "off"} />;
const b = <div className={"p-[13px]" !== mode ? "p-[13px]" : ("m-[13px]")} />;
const c = <div className={clsx(check("p-[13px]"), mode === "p-[13px]" && "p-[13px]")} />;
const d = <div className={`p-[13px] ${mode === "p-[13px]" ? "on" : "off"}`} />;
const e = <div className={"p-[13px]"} />;
const f = <div className={lookup["p-[13px]"]} />;"#;
    let p = Project::new(&[("theme.css", ":root { --space-m: 13px; }"), ("view.tsx", source)]);
    let out = p.audit(&[]);
    assert_eq!(count(&out, "tailwind-arbitrary-value"), 5, "{out}");
    p.audit(&["--fix"]);
    let fixed = fs::read_to_string(p.0.join("view.tsx")).unwrap();
    assert_eq!(fixed, source
        .replace(r#"? "p-[13px]" : ("m-[13px]")"#, r#"? "p-[var(--space-m)]" : ("m-[var(--space-m)]")"#)
        .replace(r#"&& "p-[13px]""#, r#"&& "p-[var(--space-m)]""#)
        .replace("`p-[13px] ", "`p-[var(--space-m)] ")
        .replace(r#"className={"p-[13px]"}"#, r#"className={"p-[var(--space-m)]"}"#));
}

#[test]
fn nested_selector_limit_warns_only_when_combinations_are_omitted() {
    let parents = ".a,.b,.c,.d,.e,.f,.g,.h";
    let children = "&-1,&-2,&-3,&-4,&-5,&-6,&-7,&-8";
    let exact = format!("{parents} {{ {children} {{ color: red }} }}");
    let over = format!("{parents},.i {{ {children} {{ color: blue }} }} .after {{ color: green }}");
    let p = Project::new(&[("exact.css", &exact), ("over.scss", &over)]);
    let out = p.audit(&[]);
    assert!(!out.contains("warning: exact.css"), "{out}");
    assert!(out.lines().any(|line| line.contains("warning: over.scss") && line.contains("selector")
        && line.contains("64") && line.contains("partial")), "{out}");
    assert_eq!(count(&out, "hardcoded-color"), 3, "{out}");
}

#[test]
fn repeated_globstars_match_deep_paths_without_retrying_partitions() {
    let deep = "dir/".repeat(26);
    let patterns = format!("{}missing.css\nkeep.css/**\nsub/**/skip.css\ninside/**\n!inside/keep.css\n", "**/".repeat(8));
    let p = Project::new(&[
        (".gitignore", &patterns),
        (&format!("{deep}keep.css"), ".a { color: var(--deep) }"),
        (&format!("{deep}missing.css"), ".b { color: var(--ignored) }"),
        ("keep.css", ".a { color: var(--root) }"),
        ("sub/skip.css", ".b { color: var(--ignored) }"),
        ("sub/a/b/skip.css", ".b { color: var(--ignored) }"),
        ("inside/ignore.css", ".b { color: var(--ignored) }"),
        ("inside/keep.css", ".a { color: var(--included) }"),
    ]);
    p.missing(&["deep", "root", "included"]);
}
