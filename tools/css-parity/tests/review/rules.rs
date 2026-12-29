//! Focused regression tests against the same rules the in-memory adapter uses.
use super::Project;
use std::fs;

impl Project {
    fn fixed_sheet(&self) -> String {
        self.audit(&["--fix"]);
        self.read("a.css")
    }
}

#[test]
fn replacements_need_unconditional_document_scope() {
    let css = ".light{--a:red} :root:not(.dark){--b:blue} :host{--c:cyan}
        @media(prefers-color-scheme:light){:root{--d:pink}}
        :root, .dark{--ok:lime}
        .x{color:red;fill:blue;stroke:cyan;background:pink;border:1px solid lime;outline-color:gold}";
    let p = Project::new(&[("a.css", css), ("a.vue", "<style scoped>:root{--e:gold}</style>")]);
    assert_eq!(p.fixed_sheet(), css.replace("solid lime", "solid var(--ok)"));
}

#[test]
fn style_media_limits_definitions_and_imports_without_hiding_overrides() {
    let page = r#"<style media="print">@import "tokens.css"; :root{--ink:red;--paper:blue}</style>
        <style media="all">:root{--paper:white;--accent:lime}</style>
        <style>.card{color:red;background:white;fill:lime}</style>"#;
    let p = Project::new(&[
        ("index.html", page),
        ("tokens.css", ":root{--shadow:black}"),
        ("a.css", ".x{color:black}"),
    ]);
    assert_eq!(p.fixed("index.html"), page.replace("fill:lime", "fill:var(--accent)"));
    assert_eq!(p.read("a.css"), ".x{color:black}");
}

#[test]
fn conditional_imports_need_an_unconditional_path_from_the_consumer() {
    let css = r#"@import url("theme/index.css") layer(base) print;
        :root{--space-sm:var(--size)}.card{color:red;gap:13px}"#;
    let other = r#"@import "theme/index.css" layer(base);.card{color:red}"#;
    let p = Project::new(&[
        ("a.css", css),
        ("other.css", other),
        ("theme/index.css", "@import './tokens.css';"),
        ("theme/tokens.css", "@import './index.css';:root{--ink:red;--size:13px}"),
        ("view.tsx", r#"<div className="bg-[#f00]" />"#),
    ]);
    assert_eq!(p.fixed_sheet(), css);
    assert_eq!(p.read("other.css"), other.replace("color:red", "color:var(--ink)"));
    assert_eq!(p.read("view.tsx"), r#"<div className="bg-[#f00]" />"#);
}

#[test]
fn aliases_require_a_visible_css_target() {
    let css = ":root{--brand:var(--external);--gap-small:var(--dim);--text-xs:var(--size);--size:13px;--shade:blue}
        .dark{--shade:var(--remote)}
        .x{color:red;gap:7px;font-size:13px;fill:blue}";
    let p = Project::new(&[
        ("a.css", css),
        ("css-parity.config.json", r#"{"tokenFiles":["tokens.json"]}"#),
        ("tokens.json", r#"{"external":{"$value":"red"},"remote":{"$value":"blue"}}"#),
        ("other/package.json", "{}"),
        ("other/vars.css", ":root{--dim:7px}"),
    ]);
    assert_eq!(p.fixed_sheet(), css.replace("font-size:13px", "font-size:var(--text-xs)"));
}

#[test]
fn approximate_colors_are_suggestions_only() {
    let css = ":root{--ink:#0008;--hot:red;--shade:#808080}
        .x{color:rgb(0 0 0 / .534);fill:rgb(254.7 0 0);stroke:hsl(0 0% 50%);background:rgb(100% 0% 0%)}";
    let p = Project::new(&[("a.css", css)]);
    assert_eq!(p.fixed_sheet(), css.replace("rgb(100% 0% 0%)", "var(--hot)"));
}

#[test]
fn uniform_units_are_not_mixed_across_packages() {
    let p = Project::new(&[
        ("a.css", ".a{font-size:13px}.b{font-size:14px}.c{font-size:12px}.d{font-size:16px}"),
        ("other/package.json", "{}"),
        ("other/b.css", ".e{font-size:1rem}"),
    ]);
    assert!(p.rule("unit-inconsistency").is_empty());
}

#[test]
fn mixed_units_point_to_the_dimension() {
    let p = Project::new(&[("a.css", ".a{padding:12px 8px 16px\n  1rem}")]);
    let units = p.rule("unit-inconsistency");
    assert_eq!(units.len(), 1);
    assert!(units[0].starts_with("2:3 "), "{units:?}");
}

#[test]
fn literal_and_variable_locations_preserve_multiline_offsets() {
    let p = Project::new(&[("a.css", ".a{background:linear-gradient(\n  red,\n  var(--oops),\n  blue)}")]);
    let colors = p.rule("hardcoded-color");
    assert_eq!(colors.len(), 2);
    assert!(colors[0].starts_with("2:3 ") && colors[1].starts_with("4:3 "), "{colors:?}");
    assert!(p.rule("undefined-var")[0].starts_with("3:3 "));
}

#[test]
fn theme_gaps_use_crlf_offsets_and_exclude_other_packages() {
    let p = Project::new(&[
        ("a.css", ":root{--color-a:red;--color-b:pink}\r\n.dark{\r\n  --color-a:blue;\r\n  --color-c:green}"),
        ("other/package.json", "{}"),
        ("other/t.css", ":root{--color-c:white}"),
    ]);
    let gaps = p.rule("theme-parity-gap");
    assert_eq!(gaps.len(), 2, "{gaps:?}");
    assert!(gaps[0].starts_with("3:3 ") && gaps[1].starts_with("4:3 "), "{gaps:?}");
}

#[test]
fn drift_preserves_urls_and_custom_property_case_and_respects_fallbacks() {
    let p = Project::new(&[
        ("a.css", ".a{color:red;color:var(--Ink);background:url(icon-a.svg);display:block;display:flex}"),
        ("b.css", ".a{color:red;color:var(--ink);background:url(icon-b.svg);display:block;display:flex}"),
    ]);
    let drift = p.rule("duplicate-selector-drift");
    assert_eq!(drift.len(), 2, "{drift:?}");
    assert!(drift.iter().any(|s| s.contains("background")));
    assert!(drift.iter().all(|s| !s.contains("display")));
}

#[test]
fn uppercase_functions_are_tokens_and_at_rules_are_case_insensitive() {
    let p = Project::new(&[("a.css", "@FONT-FACE{font-family:Example}
        .a{font-family:VAR(--font);box-shadow:VAR(--shadow);color:var(--brand,red)}
        .b{font-family:Example;box-shadow:0 2px 3px gray;color:blue}")]);
    for rule in ["hardcoded-typography", "hardcoded-radius-shadow", "hardcoded-color"] {
        assert_eq!(p.rule(rule).len(), 1, "{rule}");
    }
}

#[test]
fn multiline_suppressions_work_at_declaration_and_literal() {
    let p = Project::new(&[("a.css", "/* css-parity-ignore-next-line hardcoded-color undefined-var */
.a{background:linear-gradient(
  red, var(--missing),
  blue)}
.b{background:linear-gradient(
  red, /* css-parity-ignore-line hardcoded-color */
  green)}")]);
    let colors = p.rule("hardcoded-color");
    assert_eq!(colors.len(), 1, "{colors:?}");
    assert!(colors[0].contains("green"));
    assert!(p.rule("undefined-var").is_empty());
}

#[test]
fn ids_and_worklet_names_are_not_colors_but_shadow_and_gradient_stops_are() {
    let css = ":root{--hot:red;--cold:#abc}
        .a{background-image:element(#abc);background:paint(red);filter:drop-shadow(0 0 2px red)}
        .b{border-image:linear-gradient(#abc,var(--hot)) 1}";
    let p = Project::new(&[("a.css", css)]);
    assert_eq!(p.fixed_sheet(), css.replace("2px red", "2px var(--hot)").replace("gradient(#abc", "gradient(var(--cold)"));
}

#[test]
fn redundant_cascade_values_do_not_introduce_drift() {
    let p = Project::new(&[("a.css", ".x{color:#fff;color:white}"), ("b.css", ".x{color:white}")]);
    assert!(p.rule("duplicate-selector-drift").is_empty());
}

#[test]
fn repeated_alias_overrides_are_bounded_and_cycles_are_unsafe() {
    // Nine levels of 16 identical branches would require 16^9 leaf visits.
    let mut css = String::from(":root{--space-a:var(--v1);--v10:8px;--gap-cycle:12px}");
    for i in 1..10 {
        let decl = format!("--v{i}:var(--v{});", i + 1);
        css.push_str(&format!(":root{{{}}}", decl.repeat(16)));
    }
    css.push_str(".dark{--gap-cycle:var(--loop);--loop:var(--gap-cycle)}.x{gap:8px;padding:12px}");
    let p = Project::new(&[("a.css", &css)]);
    assert_eq!(p.fixed_sheet(), css.replace("gap:8px", "gap:var(--space-a)"));
}

#[test]
fn package_definitions_and_references_do_not_hide_each_others_findings() {
    let p = Project::new(&[
        ("a.css", ":root{--shared:red;--dead:1px;--size-1:3px;--read:2px}.x{color:var(--remote)}"),
        ("other/package.json", "{}"),
        ("other/b.css", ":root{--shared:blue;--dead:4px;--remote:red}.b{color:var(--shared)}"),
        ("other/b.js", "el.style.getPropertyValue('--read'); const size = `var(--size-${i})`;"),
    ]);
    let missing = p.rule("undefined-var");
    assert_eq!(missing.len(), 1, "{missing:?}");
    assert!(missing[0].contains("--remote"));
    let unused = p.rule("unused-token");
    assert_eq!(unused.len(), 6, "{unused:?}");
    for name in ["--shared", "--remote", "--size-1", "--read"] {
        assert_eq!(unused.iter().filter(|s| s.contains(name)).count(), 1, "{unused:?}");
    }
    assert_eq!(unused.iter().filter(|s| s.contains("--dead")).count(), 2);
}

#[test]
fn mentions_runtime_styles_and_setter_prefixes_are_local_to_the_writer() {
    let css = ".x{color:var(--listed);fill:var(--set);stroke:var(--inline);width:var(--size-1)}";
    let p = Project::new(&[
        ("a.css", css),
        ("other/package.json", "{}"),
        ("other/a.css", css),
        ("other/a.html", r#"<p style="--inline:red"></p>"#),
        ("other/a.js", "const vars = ['--listed']; el.style.setProperty('--set', v); el.style.setProperty(`--size-${i}`, v);"),
    ]);
    let missing = p.rule("undefined-var");
    assert_eq!(missing.len(), 4, "{missing:?}");
    assert!(!p.audit(&["--rule", "undefined-var"]).contains("other/a.css"));
}

#[test]
fn local_values_and_runtime_overrides_control_fixes_but_remote_tokens_can_be_suggested() {
    let css = ":root{--ink:red;--accent:lime;--space-sm:var(--size);--size:8px}.x{color:red;fill:lime;stroke:blue;gap:8px}";
    let p = Project::new(&[
        ("a.css", css),
        ("other/package.json", "{}"),
        ("other/a.css", ":root{--ink:black;--sky:blue;--size:4px}"),
        ("other/a.js", "el.style.setProperty('--accent', v); el.style.setProperty(`--space-${i}`, v);"),
    ]);
    let colors = p.audit(&["--rule", "hardcoded-color"]);
    assert!(colors.contains("var(--sky)"), "{colors}");
    assert_eq!(p.fixed_sheet(), css.replace("color:red", "color:var(--ink)")
        .replace("fill:lime", "fill:var(--accent)").replace("gap:8px", "gap:var(--space-sm)"));
}

#[test]
fn only_a_local_css_spacing_scale_flags_on_scale_lengths() {
    let p = Project::new(&[
        ("a.css", ".x{gap:8px;padding:13px}"),
        ("other/package.json", "{}"),
        ("other/b.css", ":root{--space-md:8px}.b{margin:8px}"),
    ]);
    let spacing = p.rule("hardcoded-spacing");
    assert_eq!(spacing.len(), 2, "{spacing:?}");
    assert!(spacing.iter().any(|s| s.contains("padding")));
    assert!(spacing.iter().any(|s| s.contains("margin") && s.contains("auto-fixable")));
}

#[test]
fn json_tokens_suggest_but_neither_define_nor_consume_css_variables() {
    let css = ":root{--unused:red}.x{color:var(--brand);fill:blue;gap:8px}";
    let p = Project::new(&[
        ("a.css", css),
        ("css-parity.config.json", r#"{"tokenFiles":["tokens.json"]}"#),
        ("tokens.json", r#"{"brand":{"$value":"blue"},"space-md":{"$value":"8px"},"unused":{"$value":"red"}}"#),
    ]);
    assert_eq!(p.rule("undefined-var").len(), 1);
    assert!(p.rule("unused-token")[0].contains("--unused"));
    assert!(p.rule("hardcoded-spacing").is_empty());
    assert!(p.audit(&["--rule", "hardcoded-color"]).contains("var(--brand)"));
    assert_eq!(p.fixed_sheet(), css);
}

#[test]
fn color_replacements_require_a_token_boundary() {
    let css = ":root{--ink:#fff}.x{border:1px solid#fff;text-shadow:0 0 2px#fff;outline:1px solid #fff}";
    let p = Project::new(&[("a.css", css)]);
    let colors = p.rule("hardcoded-color");
    assert_eq!(colors.len(), 3);
    assert_eq!(colors.iter().filter(|s| s.contains("auto-fixable")).count(), 1);
    assert_eq!(p.fixed_sheet(), css.replace("solid #fff", "solid var(--ink)"));
}

#[test]
fn standalone_html_classes_require_tokens_in_the_same_file() {
    let page = r#"<link rel="stylesheet" href="theme.css"><div class="bg-[#f00]"></div>"#;
    let local = r#"<style>:root{--sky:blue}</style><div class="bg-[#00f]"></div>"#;
    let p = Project::new(&[
        ("theme.css", ":root{--ink:red}"),
        ("page.html", page),
        ("local.htm", local),
    ]);
    let classes = p.rule("tailwind-arbitrary-value");
    assert_eq!(classes.len(), 2, "{classes:?}");
    p.audit(&["--fix"]);
    assert_eq!(fs::read_to_string(p.0.join("page.html")).unwrap(), page);
    assert_eq!(fs::read_to_string(p.0.join("local.htm")).unwrap(), local.replace("#00f", "var(--sky)"));
}
