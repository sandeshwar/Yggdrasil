//! End-to-end tests: each runs the real binary on a small project.

mod review;

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

struct Project(PathBuf);

impl Project {
    fn new(files: &[(&str, &str)]) -> Self {
        static N: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!("css-parity-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        fs::create_dir(&dir).unwrap();
        for (name, body) in files {
            let p = dir.join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, body).unwrap();
        }
        Project(dir)
    }

    fn run(&self, args: &[&str]) -> (i32, String, String) {
        let out = Command::new(env!("CARGO_BIN_EXE_css-parity")).current_dir(&self.0).args(args).output().unwrap();
        (
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
        )
    }

    fn scan(&self) -> String {
        self.run(&["."]).1
    }

    fn fixed(&self, file: &str) -> String {
        let (code, _, err) = self.run(&[".", "--fix"]);
        assert_eq!(code, 0, "{err}");
        self.read(file)
    }

    fn read(&self, file: &str) -> String {
        fs::read_to_string(self.0.join(file)).unwrap()
    }

    fn assert_untouched(&self, file: &str) {
        let before = self.read(file);
        assert_eq!(self.fixed(file), before, "--fix must not change {file}");
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn count(report: &str, rule: &str) -> usize {
    report.lines().filter(|l| l.contains(&format!("  {rule}  "))).count()
}

// ---- auto-fix safety -------------------------------------------------------

#[test]
fn fix_applies_a_truly_constant_token() {
    let p = Project::new(&[("a.css", ":root { --brand: #3b82f6; --space-4: 16px; }\n.a { color: #3B82F6; margin: 16px 0 16px 3px; border: 1px solid rgb(59, 130, 246); }\n")]);
    assert_eq!(
        p.fixed("a.css"),
        ":root { --brand: #3b82f6; --space-4: 16px; }\n.a { color: var(--brand); margin: var(--space-4) 0 var(--space-4) 3px; border: 1px solid var(--brand); }\n"
    );
    assert!(p.run(&[".", "--dry-run"]).1.contains("No safe"), "fixing twice must be a no-op");
}

#[test]
fn fix_skips_tokens_that_differ_by_theme() {
    let p = Project::new(&[("a.css", ":root { --bg: #ffffff; }\n.dark { --bg: #000000; }\n.btn { color: #ffffff; }\n")]);
    p.assert_untouched("a.css");
    assert!(p.scan().contains("differs between themes"));
}

#[test]
fn fix_skips_component_scoped_tokens() {
    Project::new(&[("b.css", ".card { --accent: #123456; }\n.footer { color: #123456; }\n")]).assert_untouched("b.css");
}

#[test]
fn fix_skips_tokens_overridden_elsewhere_or_at_runtime() {
    let css = ":root { --a: #111111; --b: #222222; --c: #333333; }\n@media (min-width: 1px) { :root { --a: red; } }\n.x { color: #111111; background: #222222; fill: #333333; }\n";
    let p = Project::new(&[("a.css", css), ("a.js", "el.style.setProperty('--b', v);"), ("b.tsx", "<div style={{ '--c': v }} />")]);
    p.assert_untouched("a.css");
}

#[test]
fn fix_never_edits_data_uris_or_strings() {
    let css = ":root { --white: #fff; }\n.i { background: url(\"data:image/svg+xml,<svg><path transform='rotate(4)' fill='#fff'/></svg>\"); }\n.j::before { content: \"#fff\"; }\n.k { background: url(data:image/svg+xml;utf8,<svg fill='#fff'/>); }\n";
    let p = Project::new(&[("c.css", css)]);
    p.assert_untouched("c.css");
    assert_eq!(count(&p.scan(), "hardcoded-color"), 0);
}

#[test]
fn fix_ignores_external_only_tokens() {
    let p = Project::new(&[("tokens.json", r##"{"brand":{"primary":{"$value":"#3b82f6"}}}"##), ("d.css", ".a { color: #3b82f6; }\n")]);
    p.run(&[".", "--tokens", "tokens.json", "--fix"]);
    assert_eq!(p.read("d.css"), ".a { color: #3b82f6; }\n");
}

#[test]
fn fix_requires_the_same_unit() {
    let p = Project::new(&[("e.css", ":root { --space-4: 16px; --text-lg: 24px; }\nh1 { font-size: 1.5em; margin: 1em; padding: 1rem; }\n")]);
    p.assert_untouched("e.css");
}

#[test]
fn fix_respects_preprocessor_functions_and_font_face() {
    let scss = ":root { --w: #ffffff; }\n.a { background: mix(#ffffff, black, 50%); color: darken(#ffffff, 10%); }\n@font-face { font-family: \"Inter\"; }\n";
    let p = Project::new(&[("s.scss", scss)]);
    p.assert_untouched("s.scss");
    assert_eq!(count(&p.scan(), "hardcoded-typography"), 0);
}

#[test]
fn fix_leaves_preprocessor_arithmetic_alone() {
    let scss = ":root { --space-4: 16px; }\n.a { margin: 16px * 2; padding: 16px + 4px; gap: (16px / 2); row-gap: 16px - 2px; column-gap: 16px+2px; }\n";
    let p = Project::new(&[("a.scss", scss), ("b.less", ":root { --space-4: 16px; }\n.a { margin: 16px * 2; }\n")]);
    p.assert_untouched("a.scss");
    p.assert_untouched("b.less");
    let q = Project::new(&[("c.scss", ":root { --space-4: 16px; }\n.a { margin: 16px -16px; }\n")]);
    assert!(q.fixed("c.scss").contains("margin: var(--space-4) -16px;"));
}

#[test]
fn fix_stays_inside_a_package() {
    let p = Project::new(&[
        ("package.json", "{}"),
        ("apps/one/package.json", "{}"),
        ("apps/one/t.css", ":root { --one: #abcdef; }\n"),
        ("apps/two/package.json", "{}"),
        ("apps/two/t.css", ".a { color: #abcdef; }\n"),
    ]);
    p.assert_untouched("apps/two/t.css");
}

#[test]
fn fix_does_not_use_shared_tokens_in_standalone_html() {
    let p = Project::new(&[("t.css", ":root { --r: #ff0000; }\n"), ("mail.html", "<style>.a { color: #ff0000; }</style>\n")]);
    p.assert_untouched("mail.html");
}

#[test]
fn tailwind_fix_only_in_class_positions() {
    let src = "const id = 'bg-[#ff0000]';\nexport const A = () => <p className=\"md:bg-[#ff0000] text-[14px] bg-[#ff0000]/50\" />;\n// bg-[#ff0000] in a comment\n";
    let p = Project::new(&[("t.css", ":root { --red: #ff0000; --text-sm: 14px; }\n"), ("a.tsx", src)]);
    assert_eq!(
        p.fixed("a.tsx"),
        "const id = 'bg-[#ff0000]';\nexport const A = () => <p className=\"md:bg-[var(--red)] text-[length:var(--text-sm)] bg-[#ff0000]/50\" />;\n// bg-[#ff0000] in a comment\n"
    );
}

#[test]
fn fix_single_file_keeps_crlf_and_bom() {
    let p = Project::new(&[("one.css", "\u{feff}:root{--a:#123456}\r\n.b { color: #123456; }\r\n")]);
    let (code, out, err) = p.run(&["one.css", "--fix"]);
    assert_eq!(code, 0, "{out}{err}");
    assert_eq!(p.read("one.css"), "\u{feff}:root{--a:#123456}\r\n.b { color: var(--a); }\r\n");
}

// ---- false "all clear" -----------------------------------------------------

#[test]
fn missing_or_empty_target_is_an_error() {
    let p = Project::new(&[("readme.md", "x")]);
    assert_eq!(p.run(&["./no-such-dir"]).0, 2);
    assert_eq!(p.run(&["."]).0, 2);
}

#[test]
fn theme_detection_is_exact() {
    let p = Project::new(&[("f.css", ".lightbox { color: #ff0000; }\n.darken-overlay { background: #000000; }\n@media (prefers-color-scheme: dark) { .card { color: #abcdef; } }\n.dark .x { color: #010203 }\n")]);
    let out = p.scan();
    assert_eq!(count(&out, "hardcoded-color"), 4, "{out}");
    assert_eq!(count(&out, "theme-parity-gap"), 0, "{out}");
}

#[test]
fn indented_sass_is_parsed() {
    let p = Project::new(&[("h.sass", "// .x\n//   color: red\n.a\n  color: #ff0000\n  &:hover\n    z-index: 99999\n")]);
    let out = p.scan();
    assert_eq!((count(&out, "hardcoded-color"), count(&out, "z-index-chaos")), (1, 1), "{out}");
}

#[test]
fn gitignore_negation_and_anchoring() {
    let p = Project::new(&[
        (".gitignore", "*\n!*/\n!*.css\n/gen/\n"),
        ("src/a.css", ".a{color:#f00}"),
        ("gen/b.css", ".b{color:#f00}"),
        ("src/gen/c.css", ".c{color:#f00}"),
    ]);
    let out = p.scan();
    assert!(out.contains("src/a.css") && out.contains("src/gen/c.css") && !out.contains("\ngen/b.css"), "{out}");
}

#[test]
fn css_in_js_keeps_declarations_around_nesting_and_interpolation() {
    let src = "const A = styled.div<{ $on: boolean }>`\n  &:hover { opacity: 1; }\n  color: #ff0000;\n  width: ${w}px;\n  ${mixin}\n  background: #00ff00;\n  font-family: ${font};\n  margin: ${m}px 13px;\n`;\nconst B = styled(Button).attrs({ a: 1 })`border-color: #0000ff;`;\n";
    let out = Project::new(&[("j.ts", src)]).scan();
    assert_eq!(count(&out, "hardcoded-color"), 3, "{out}");
    assert_eq!(count(&out, "hardcoded-spacing"), 1, "{out}");
    assert_eq!(count(&out, "hardcoded-typography"), 0, "{out}");
}

#[test]
fn jsx_styles_with_commas_and_ternaries() {
    let src = "export const A = () => <div style={{ boxShadow: '0 0 4px rgba(0,0,0,.5)', fontFamily: 'Inter, sans-serif', color: on ? '#fff' : theme.x, padding: x }} />;\n";
    let out = Project::new(&[("k.tsx", src)]).scan();
    assert!(out.contains("boxShadow: 0 0 4px rgba(0,0,0,.5)") && out.contains("fontFamily: Inter, sans-serif") && out.contains("color: #fff"), "{out}");
}

#[test]
fn apostrophes_and_regexes_do_not_derail_the_scanner() {
    let src = "const r = /['\"`]/g;\nexport const A = () => <><p>Don't</p><div className=\"p-[13px]\" />{/* it's */}<p>Can't</p><i style={{ color: 'red' }}>a</i></>;\n";
    let out = Project::new(&[("a.tsx", src)]).scan();
    assert_eq!((count(&out, "tailwind-arbitrary-value"), count(&out, "inline-style-leak")), (1, 1), "{out}");
}

#[test]
fn component_style_blocks_and_bindings_are_scanned() {
    let p = Project::new(&[
        ("a.vue", "<template><div :style=\"{ color: 'red' }\" class=\"p-[13px]\"></div></template>\n<style scoped lang=\"scss\">\n.a { .b { color: #ff0000; } }\n</style>\n"),
        ("b.svelte", "<div style:color=\"blue\" on:click={() => a > b} style='margin: 13px'></div>\n<style>.c { z-index: 9999 }</style>\n"),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "hardcoded-color"), 1, "{out}");
    assert_eq!(count(&out, "inline-style-leak"), 3, "{out}");
    assert_eq!(count(&out, "tailwind-arbitrary-value"), 1, "{out}");
    assert_eq!(count(&out, "z-index-chaos"), 1, "{out}");
}

#[test]
fn named_colors_in_shorthands_but_not_in_names() {
    let css = ".a { border: 1px solid rebeccapurple; background: linear-gradient(red, transparent); }\n.b { grid-area: red; color: var(--red, blue); transition: color 1s; }\n";
    let out = Project::new(&[("a.css", css)]).scan();
    assert_eq!(count(&out, "hardcoded-color"), 2, "{out}");
}

#[test]
fn undefined_vars_outside_stylesheets_and_computed_names() {
    let p = Project::new(&[
        ("a.tsx", "const k = 1; el.style.setProperty(`--size-${k}`, v); export const A = () => <p className=\"bg-[var(--typo)]\" />;\n"),
        ("b.scss", ".a { width: var(--size-3); height: var(--c-#{$x}); }\n"),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "undefined-var"), 1, "{out}");
    assert!(out.contains("--typo"));
}

#[test]
fn unused_token_understands_tailwind_and_top_level_usage() {
    let p = Project::new(&[
        ("o.css", "@theme { --color-brand: #123456; }\n:root { --gap-x: 4px; --w: 1px; --c-1: red; --dead: 1px; }\n"),
        ("o.scss", "$g: var(--gap-x);\n"),
        ("o.tsx", "const n = 1; <div className=\"bg-brand w-[--w]\" style={{ color: `var(--c-${n})` }} />;\n"),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "unused-token"), 1, "{out}");
    assert!(out.contains("--dead"));
}

#[test]
fn suppression_comments() {
    let css = "/* css-parity-ignore-next-line hardcoded-color */\n.a { color: #ff0000; }\n.b { color: #ff0000; } /* css-parity-ignore-line */\n.c { color: #ff0000; }\n";
    assert_eq!(count(&Project::new(&[("a.css", css)]).scan(), "hardcoded-color"), 1);
}

#[test]
fn configuration_and_flag_mistakes_are_errors() {
    let p = Project::new(&[("a.css", ".a{color:#f00}")]);
    for args in [&["--rule", "hardcoded-colour"][..], &["--fail-on", "eror"], &["--format", "xml"], &["--config", "nope.json"], &["--baseline", "nope.json"], &["--tokens", "nope.json"], &["a.css", "b.css"], &["--live-url", "--x"]] {
        assert_eq!(p.run(args).0, 2, "{args:?}");
    }
    fs::write(p.0.join("css-parity.config.json"), "{ \"rules\": {},, }").unwrap();
    assert_eq!(p.run(&["."]).0, 2);
}

#[test]
fn severity_filter_does_not_weaken_fail_on() {
    let p = Project::new(&[("u.css", ".a { width: 1px !important; }\n")]);
    assert_eq!(p.run(&[".", "--fail-on", "warning", "--severity", "error"]).0, 1);
}

#[test]
fn variables_set_from_scripts_are_not_reported_undefined() {
    let p = Project::new(&[
        ("a.js", "const s = i`\n  :host {\n    --track: 6px;\n  }\n`; const list = ['--m', '--mx']; el.style.cssText = '--gap: 4px;';\n"),
        ("a.css", ".a { width: var(--track); margin: var(--m) var(--mx); gap: var(--gap); top: var(--nope, 2px); left: var(--typo); }\n"),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "undefined-var"), 2, "{out}");
    assert!(out.lines().any(|l| l.contains("info") && l.contains("--nope")), "{out}");
}

#[test]
fn duplicate_selectors_compare_values_not_spelling() {
    let p = Project::new(&[
        ("a.css", ".a { color: #FFF; box-shadow: 0px 0 .08em 0.50rem #000; font-family: 'Inter', serif; width: 1px; }"),
        ("b.css", ".a { color: white; box-shadow: 0 0 0.08em .5rem black; font-family: \"Inter\",serif; width: 2px; }"),
    ]);
    assert_eq!(count(&p.scan(), "duplicate-selector-drift"), 1);
}

// ---- baseline, watch, renderer ---------------------------------------------

#[test]
fn baseline_survives_line_shifts_and_reports_new_duplicates() {
    let p = Project::new(&[("1.css", ".a { color: #111111; }\n"), ("2.css", ".a { color: #222222; }\n")]);
    p.run(&[".", "--write-baseline", "base.json"]);
    fs::write(p.0.join("1.css"), "\n\n.a { color: #111111; }\n").unwrap();
    let (code, out, _) = p.run(&[".", "--baseline", "base.json"]);
    assert!(code == 0 && out.contains("No CSS parity issues"), "{out}");
    fs::write(p.0.join("1.css"), ".a { color: #111111; }\n.a { color: #111111; }\n").unwrap();
    assert_eq!(p.run(&[".", "--baseline", "base.json"]).0, 1);
}

#[test]
fn watch_does_not_react_to_its_own_output() {
    let p = Project::new(&[("q.css", ".a { color: #ff0000; }\n")]);
    let child = Command::new(env!("CARGO_BIN_EXE_css-parity"))
        .current_dir(&p.0)
        .args([".", "--render-views", "./views", "--watch"])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    std::thread::sleep(Duration::from_millis(1200));
    fs::write(p.0.join("q.css"), ".a { color: #00ff00; }\n").unwrap();
    std::thread::sleep(Duration::from_millis(2500));
    let mut child = child;
    child.kill().unwrap();
    let err = String::from_utf8_lossy(&child.wait_with_output().unwrap().stderr).into_owned();
    assert_eq!(err.matches("Change detected").count(), 1, "{err}");
}

#[test]
fn renderer_will_not_overwrite_your_index_html() {
    let p = Project::new(&[("a.css", ".a{color:#f00}"), ("site/index.html", "<h1>mine</h1>")]);
    assert_eq!(p.run(&[".", "--render-views", "site"]).0, 2);
    assert_eq!(p.read("site/index.html"), "<h1>mine</h1>");
}

#[test]
fn sarif_uses_partial_fingerprints_and_encoded_paths() {
    let out = Project::new(&[("my styles.css", ".a{color:#f00}")]).run(&[".", "--format", "sarif"]).1;
    assert!(out.contains("\"partialFingerprints\"") && out.contains("my%20styles.css"), "{out}");
}

// ---- MCP -------------------------------------------------------------------

fn mcp(p: &Project, lines: &[String]) -> (bool, Vec<String>) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_css-parity"))
        .current_dir(&p.0)
        .arg("--mcp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    for l in lines {
        writeln!(stdin, "{l}").unwrap();
    }
    drop(stdin);
    let out = child.wait_with_output().unwrap();
    (out.status.success(), String::from_utf8_lossy(&out.stdout).lines().map(String::from).collect())
}

#[test]
fn mcp_survives_bad_input_and_reports_tool_errors() {
    let p = Project::new(&[("a.css", ".a{color:#f00}")]);
    let call = |id: u32, name: &str, args: &str| format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"method\":\"tools/call\",\"params\":{{\"name\":\"{name}\",\"arguments\":{args}}}}}");
    let (ok, out) = mcp(
        &p,
        &[
            "{bad".to_string(),
            format!("{{\"method\":\"ping\",\"id\":1,\"p\":{}}}", "[".repeat(200_000)),
            call(2, "scan_css_parity", "{\"targetDir\":\"/nope\"}"),
            call(3, "scan_css_parity", "{}"),
            call(4, "render_view_overlays", "{\"targetDir\":\".\",\"outputDir\":\"v\",\"liveUrl\":\"--renderer-cmd-prefix=x\"}"),
            call(5, "scan_css_parity", "{\"targetDir\":\".\"}"),
        ],
    );
    assert!(ok && out.len() == 6, "{out:?}");
    assert!(out[0].contains("-32700") && out[1].contains("-32700"));
    for r in &out[2..5] {
        assert!(r.contains("\"isError\":true"), "{r}");
    }
    assert!(out[5].contains("\"isError\":false"));
}

// ---- robustness ------------------------------------------------------------

#[test]
fn random_input_never_crashes() {
    const BITS: &[&str] = &[
        "{", "}", "(", ")", "[", "]", ";", ":", ",", "'", "\"", "`", "${", "#{", "@{", "/*", "*/", "//", "\\", "\n", " ", "  ", "<", ">", "=", "/", "?", "!", "&", "-", "--x", "var(", "url(", "rgb(", "#fff", "12px", "color", "margin", ".dark", ":root", "@media", "@apply", "style", "<style>", "</style>", "<script>", "<!--", "-->", "className=", "styled.div`", "css`", "é", "😀", "\u{feff}", "p-[", "class=\"",
    ];
    let mut seed = 0x2545_f491_4f6c_dd1du64;
    let mut next = move |n: usize| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % n as u64) as usize
    };
    for _round in 0..60 {
        let files: Vec<(String, String)> = ["css", "scss", "less", "sass", "ts", "tsx", "vue", "svelte", "html", "astro"]
            .iter()
            .map(|ext| {
                let len = next(400);
                (format!("f.{ext}"), (0..len).map(|_| BITS[next(BITS.len())]).collect())
            })
            .collect();
        let refs: Vec<(&str, &str)> = files.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
        let p = Project::new(&refs);
        let (code, _, err) = p.run(&[".", "--format", "json"]);
        assert!(matches!(code, 0 | 1) && !err.contains("panicked") && !err.contains("internal error"), "{err}\n{files:?}");
        let (code, _, err) = p.run(&[".", "--fix"]);
        assert!(code == 0 && !err.contains("panicked"), "{err}\n{files:?}");
    }
}

#[test]
fn runtime_palette_resolves_named_imports_and_keeps_typos_visible() {
    let p = Project::new(&[
        ("theme/index.ts", r#"export const themes = {
            light: { ink: '#111', 'on-paper': '#222' },
            dark: { ink: '#fff', 'on-paper': '#eee' },
        } as const;
        export const unrelated = { ghost: '#333' };"#),
        ("app/apply.ts", r#"import { type Scheme, themes as colors } from '../theme';
        function apply(scheme: Scheme) {
            for (const [key, value] of Object.entries(colors[scheme])) {
                root.style.setProperty('--' + key, value);
            }
        }"#),
        ("a.css", ".a { color: var(--ink); background: var(--on-paper); }\n.b { color: var(--inkk); }\n.c { color: var(--light); }\n.d { color: var(--ghost); }"),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "undefined-var"), 3, "{out}");
    for name in ["--inkk", "--light", "--ghost"] {
        assert!(out.contains(name), "{out}");
    }
}

#[test]
fn runtime_palette_limits_templates_to_the_selected_keys_and_package() {
    let p = Project::new(&[
        ("app/package.json", "{}"),
        ("app/theme.js", r#"const colors = { light: { paper: 'white' }, dark: { ink: 'black' } };
        Object.keys(colors.dark).forEach(key => root.style.setProperty(`--ui-${key}`, colors.dark[key]));"#),
        ("app/a.css", ".a { color: var(--ui-ink); }\n.b { color: var(--ui-inkk); }\n.c { color: var(--ui-paper); }"),
        ("other/a.css", ".a { color: var(--ui-ink); }"),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "undefined-var"), 3, "{out}");
    assert!(out.contains("--ui-inkk") && out.contains("--ui-paper") && out.contains("other/a.css"), "{out}");
}

#[test]
fn runtime_palette_overrides_are_never_safe_replacements() {
    let p = Project::new(&[
        ("palette.js", r#"const palette = { brand: '#000' };
        for (const [name, value] of Object.entries(palette)) {
            el.style.setProperty(`--${name}`, value);
        }"#),
        ("a.css", ":root { --brand: #3b82f6; }\n.a { color: #3b82f6; }\n"),
    ]);
    p.assert_untouched("a.css");
}

#[test]
fn runtime_palette_respects_lexical_scope_and_ignores_examples() {
    let p = Project::new(&[
        ("a.ts", r#"const palette = { outer: 'red' };
        function apply() {
            const palette: Record<string, string> = { ink: 'black', 'ink-alt': 'blue' };
            Object.entries(palette).forEach(([key, val]) => {
                target.style.setProperty('--theme-' + key, val);
            });
        }
        function elsewhere() { const palette = { ghost: 'red' }; }
        const unused = { test: 'red' };
        for (const [key, val] of Object.entries(unused)) { log(key, val); }
        target.style.setProperty('--theme-' + key, val);
        // for (const key of Object.keys(unused)) target.style.setProperty('--theme-' + key, value);
        const example = "Object.keys(unused).forEach(key => el.style.setProperty('--theme-' + key, val))";"#),
        ("a.css", ".a { color: var(--theme-ink); background: var(--theme-ink-alt) }\n.b { color: var(--theme-outer); }\n.c { color: var(--theme-ghost); }\n.d { color: var(--theme-test); }"),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "undefined-var"), 3, "{out}");
    for name in ["--theme-outer", "--theme-ghost", "--theme-test"] {
        assert!(out.contains(name), "{out}");
    }
}

#[test]
fn runtime_palette_requires_the_imported_export_and_bound_key() {
    let p = Project::new(&[
        ("ui/apply.ts", r#"import { theme, hidden } from '../colors.js';
        for (const key of Object.keys(theme['dark'])) {
            target.style.setProperty('--' + key, theme.dark[key]);
        }
        for (const [k, v] of Object.entries(hidden)) target.style.setProperty('--' + k, v);
        for (const [k, v] of Object.entries(theme.light)) target.style.setProperty('--' + other, v);"#),
        ("colors.ts", "export const theme = { light: { paper: 'white' }, dark: { ink: 'black' } }; const hidden = { secret: 'red' };"),
        ("shadow/colors.ts", "export const theme = { dark: { ghost: 'red' } };"),
        ("a.css", ".a { color: var(--ink); }\n.b { color: var(--paper); }\n.c { color: var(--secret); }\n.d { color: var(--ghost); }"),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "undefined-var"), 3, "{out}");
    for name in ["--paper", "--secret", "--ghost"] {
        assert!(out.contains(name), "{out}");
    }
}

#[test]
fn nested_runtime_palette_binds_the_innermost_key() {
    let p = Project::new(&[
        ("panel.vue", r#"<script setup>
            const groups = { group: 'one' };
            const colors = { ink: 'black' };
            for (const key of Object.keys(groups)) {
                for (const key of Object.keys(colors)) {
                    el.style.setProperty('--' + key, colors[key]);
                }
            }
        </script>
        <style>.a { color: var(--ink) } .b { color: var(--group) }</style>"#),
    ]);
    let out = p.scan();
    assert_eq!(count(&out, "undefined-var"), 1, "{out}");
    assert!(out.contains("--group"), "{out}");
}
