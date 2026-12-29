//! The rules.

use crate::IN_MEMORY;
use crate::color;
use crate::config::{rule_meta, Config, Severity, RULE_CATALOG};
use crate::css::{self, Block, Decl, Scope};
use crate::json::{self, JsonValue};
use crate::scan::{self, FileScan, Sheet};
use crate::tokens::{alias, Canon, Category, Inventory, Match, Package, TokenDef, Visibility};
use crate::value::{self, Kind};
use crate::walk;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::thread;

#[derive(Debug, Clone)]
pub struct Patch {
    pub file: String,
    pub start_offset: usize,
    pub end_offset: usize,
    pub old_text: String,
    pub new_text: String,
}

#[derive(Debug, Clone)]
pub struct ContextLine {
    pub line: usize,
    pub text: String,
    pub highlight: bool,
}

#[derive(Debug, Clone)]
pub struct Finding {
    pub rule_id: String,
    pub category: String,
    pub severity: Severity,
    pub file: String,
    pub line: usize,
    pub column: usize,
    pub selector: Option<String>,
    pub property: Option<String>,
    pub actual: Option<String>,
    pub expected: Option<String>,
    pub message: String,
    pub confidence: &'static str,
    pub patch: Option<Patch>,
    pub agent_guidance: String,
    pub context: Vec<ContextLine>,
    pub fingerprint: String,
}

#[derive(Debug, Clone)]
pub struct NamedValue {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone)]
pub struct AuditReport {
    pub root_dir: PathBuf,
    pub files_scanned: usize,
    pub stylesheets_scanned: usize,
    pub markup_scanned: usize,
    pub tokens_defined: usize,
    pub themes_detected: Vec<String>,
    pub suppressed_by_baseline: usize,
    pub parity_score: u32,
    pub error_count: usize,
    pub warning_count: usize,
    pub info_count: usize,
    pub auto_fixable_count: usize,
    pub matched_findings: Option<usize>,
    pub spacing_scale_px: Vec<f64>,
    pub by_rule: BTreeMap<String, usize>,
    pub color_tokens: Vec<NamedValue>,
    pub spacing_tokens: Vec<NamedValue>,
    pub radius_tokens: Vec<NamedValue>,
    pub font_size_tokens: Vec<NamedValue>,
    pub findings: Vec<Finding>,
    pub warnings: Vec<String>,
    /// Worst severity before the `--severity` display filter.
    pub highest: Severity,
    /// Hash of each file as analysed; fixes refuse files changed since.
    pub hashes: HashMap<String, u64>,
}

#[derive(Default)]
pub struct AnalyzeOptions {
    pub config_path: Option<PathBuf>,
    pub baseline_path: Option<PathBuf>,
    pub extra_token_files: Vec<String>,
    pub min_severity: Option<Severity>,
    pub rule_filter: HashSet<String>,
    /// The in-memory host selects which locations to return, preserving
    /// the aggregate counts for the entire audit.
    pub selection: Selection,
    /// Paths never scanned, such as the render output directory.
    pub exclude: Vec<PathBuf>,
}

#[derive(Default)]
pub struct Selection {
    pub rule: Option<String>,
    pub severity: Option<Severity>,
}

impl Selection {
    fn active(&self) -> bool {
        self.rule.is_some() || self.severity.is_some()
    }

    fn accepts(&self, f: &Finding) -> bool {
        self.rule.as_ref().is_none_or(|rule| rule == &f.rule_id)
            && self.severity.is_none_or(|severity| severity == f.severity)
    }
}

/// Files starting with this were written by css-parity and are not scanned.
pub const GENERATED_MARKER: &str = "css-parity:generated";

pub fn fnv1a(input: &str) -> u64 {
    input.bytes().fold(0xcbf29ce484222325, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100000001b3))
}

pub fn check_rules(filter: &HashSet<String>) -> Result<(), String> {
    match filter.iter().find(|r| rule_meta(r).is_none()) {
        Some(r) => {
            let all: Vec<&str> = RULE_CATALOG.iter().map(|m| m.id).collect();
            Err(format!("unknown rule \"{r}\"; known rules: {}", all.join(", ")))
        }
        None => Ok(()),
    }
}

// ---------------------------------------------------------------------------
// Collecting findings
// ---------------------------------------------------------------------------

struct Hit<'a> {
    rule: &'static str,
    file: &'a FileScan,
    offset: usize,
    selector: Option<String>,
    property: Option<String>,
    actual: Option<String>,
    expected: Option<String>,
    message: String,
    confidence: &'static str,
    patch: Option<(usize, usize, String)>,
    /// Caps the configured severity.
    at_most: Severity,
}

impl<'a> Hit<'a> {
    fn new(rule: &'static str, file: &'a FileScan, offset: usize) -> Self {
        Hit {
            rule,
            file,
            offset,
            selector: None,
            property: None,
            actual: None,
            expected: None,
            message: String::new(),
            confidence: "medium",
            patch: None,
            at_most: Severity::Error,
        }
    }
}

const MAX_FINDINGS: usize = 500;
const MAX_FIELD: usize = 1024;

#[derive(Default)]
struct Counts {
    severity: [usize; 4],
    by_rule: BTreeMap<String, usize>,
    fixable: usize,
    matched: usize,
}

impl Counts {
    fn record(&mut self, f: &Finding) {
        self.severity[f.severity as usize] += 1;
        *self.by_rule.entry(f.rule_id.clone()).or_default() += 1;
        self.fixable += usize::from(f.patch.is_some());
    }
}

struct Collector<'c> {
    config: &'c Config,
    filter: &'c HashSet<String>,
    selection: &'c Selection,
    findings: Vec<Finding>,
    directives: HashMap<&'c str, Directives>,
    counts: Counts,
    clipped: bool,
    incomplete: bool,
}

const CONTEXT_WIDTH: usize = 200;

fn context(file: &FileScan, line: usize) -> Vec<ContextLine> {
    let first = line.saturating_sub(2).max(1);
    let last = (line + 2).min(file.lines.count());
    (first..=last)
        .map(|n| ContextLine {
            line: n,
            text: file.lines.text(&file.source, n).chars().take(CONTEXT_WIDTH).collect(),
            highlight: n == line,
        })
        .collect()
}

/// `css-parity-ignore-line|next-line|file [rule ...]` in any comment.
#[derive(Default)]
struct Directives {
    file: HashSet<&'static str>,
    lines: HashMap<usize, HashSet<&'static str>>,
}

impl Directives {
    fn parse(src: &str) -> Self {
        // Decode once, even for a whole minified file on a single line.
        fn add(ids: &mut HashSet<&'static str>, rest: &str) {
            let mut names = rest.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
                .filter_map(rule_meta).map(|m| m.id).peekable();
            if names.peek().is_none() {
                ids.extend(RULE_CATALOG.iter().map(|m| m.id));
            } else {
                ids.extend(names);
            }
        }
        let mut result = Self::default();
        for (i, line) in src.lines().enumerate() {
            if let Some((_, rest)) = line.split_once("css-parity-ignore-file") {
                add(&mut result.file, rest);
                if let Some((_, last)) = rest.rsplit_once("css-parity-ignore-file") {
                    add(&mut result.file, last);
                }
            }
            for (tag, n) in [("css-parity-ignore-line", i + 1), ("css-parity-ignore-next-line", i + 2)] {
                if let Some((_, rest)) = line.split_once(tag) {
                    add(result.lines.entry(n).or_default(), rest);
                }
            }
        }
        result
    }

    fn suppressed(&self, line: usize, rule: &str) -> bool {
        self.file.contains(rule) || self.lines.get(&line).is_some_and(|ids| ids.contains(rule))
    }
}

fn keep_highest(findings: &mut Vec<Finding>) {
    // Stable sort preserves literal order within a declaration. Columns are
    // still byte offsets here, so long minified lines only need decoding once
    // a finding actually makes it into the report.
    findings.sort_by(|a, b| b.severity.cmp(&a.severity).then_with(||
        (&a.file, a.column, &a.rule_id).cmp(&(&b.file, b.column, &b.rule_id))));
    findings.truncate(MAX_FINDINGS);
}

impl Collector<'_> {
    fn push(&mut self, mut hit: Hit<'_>) {
        // The native fixer also consumes these findings directly. Apply the
        // coverage guard before counts, selection and truncation on both hosts.
        if self.incomplete {
            if matches!(hit.rule, "undefined-var" | "unused-token" | "theme-parity-gap") {
                return;
            }
            hit.patch = None;
            if hit.confidence == "exact" {
                hit.confidence = "medium";
            }
        }
        let sev = self.config.rule_severity(hit.rule).min(hit.at_most);
        if sev == Severity::Off || (!self.filter.is_empty() && !self.filter.contains(hit.rule)) {
            return;
        }
        let offset = hit.offset.min(hit.file.source.len());
        let line = hit.file.lines.line(offset);
        if self.directives.get(hit.file.rel.as_str()).is_some_and(|d| d.suppressed(line, hit.rule)) {
            return;
        }
        let column = if IN_MEMORY { offset } else { hit.file.lines.line_col(&hit.file.source, offset).1 };
        let meta = rule_meta(hit.rule);
        let patch = hit.patch.and_then(|(start, end, new_text)| {
            let old = hit.file.source.get(start..end)?.to_string();
            Some(Patch { file: hit.file.rel.clone(), start_offset: start, end_offset: end, old_text: old, new_text })
        });
        let mut finding = Finding {
            rule_id: hit.rule.to_string(),
            category: meta.map_or("general", |m| m.category).to_string(),
            severity: sev,
            file: hit.file.rel.clone(),
            line,
            column,
            selector: hit.selector,
            property: hit.property,
            actual: hit.actual,
            expected: hit.expected,
            message: hit.message,
            confidence: hit.confidence,
            patch,
            agent_guidance: meta.map_or("", |m| m.agent_guidance).to_string(),
            context: if IN_MEMORY { Vec::new() } else { context(hit.file, line) },
            fingerprint: String::new(),
        };
        if IN_MEMORY {
            for field in [&mut finding.selector, &mut finding.property, &mut finding.actual, &mut finding.expected]
                .into_iter().flatten().chain(std::iter::once(&mut finding.message))
            {
                if field.len() > MAX_FIELD {
                    *field = field.chars().take(MAX_FIELD / 4).chain(['…']).collect();
                    self.clipped = true;
                }
            }
            // Never return a partial edit.
            if finding.patch.as_ref().is_some_and(|p| p.old_text.len() > MAX_FIELD || p.new_text.len() > MAX_FIELD) {
                finding.patch = None;
                self.clipped = true;
            }
            self.counts.record(&finding);
            if !self.selection.accepts(&finding) { return; }
            self.counts.matched += 1;
            if self.findings.len() == 2 * MAX_FINDINGS {
                keep_highest(&mut self.findings);
            }
        }
        self.findings.push(finding);
    }
}

// ---------------------------------------------------------------------------
// Property groups
// ---------------------------------------------------------------------------

fn is_color_prop(p: &str) -> bool {
    let p = p.strip_prefix("-webkit-").unwrap_or(p);
    matches!(
        p,
        "color" | "background" | "background-color" | "background-image" | "border" | "outline"
            | "fill" | "stroke" | "caret-color" | "accent-color" | "column-rule" | "column-rule-color"
            | "text-decoration" | "text-decoration-color" | "text-emphasis-color" | "text-shadow"
            | "box-shadow" | "scrollbar-color" | "stop-color" | "flood-color" | "lighting-color"
            | "text-fill-color" | "text-stroke" | "text-stroke-color" | "tap-highlight-color"
            | "outline-color" | "filter" | "backdrop-filter" | "border-image" | "border-image-source"
    ) || (p.starts_with("border-") && !p.ends_with("-width") && !p.ends_with("-style") && !p.contains("radius") && !p.contains("image") && !p.contains("spacing") && p != "border-collapse")
}

fn is_spacing_prop(p: &str) -> bool {
    matches!(p, "gap" | "row-gap" | "column-gap" | "grid-gap")
        || ["margin", "padding"].iter().any(|base| {
            p.strip_prefix(base).is_some_and(|rest| {
                matches!(
                    rest,
                    "" | "-top" | "-right" | "-bottom" | "-left" | "-inline" | "-block" | "-inline-start"
                        | "-inline-end" | "-block-start" | "-block-end"
                )
            })
        })
}

fn is_radius_prop(p: &str) -> bool {
    p.starts_with("border-") && p.ends_with("radius")
}

fn is_visual_inline_prop(prop: &str) -> bool {
    let p: String = prop.to_ascii_lowercase().chars().filter(|c| *c != '-').collect();
    is_spacing_prop(prop)
        || matches!(
            p.as_str(),
            "color" | "background" | "backgroundcolor" | "bordercolor" | "border" | "bordertop"
                | "borderbottom" | "borderleft" | "borderright" | "outline" | "fill" | "stroke"
                | "padding" | "paddingtop" | "paddingright" | "paddingbottom" | "paddingleft"
                | "paddinginline" | "paddingblock" | "margin" | "margintop" | "marginright"
                | "marginbottom" | "marginleft" | "margininline" | "marginblock" | "gap" | "rowgap"
                | "columngap" | "fontsize" | "fontfamily" | "borderradius" | "boxshadow" | "zindex"
        )
}

fn contains_var(v: &str) -> bool {
    v.as_bytes().windows(4).any(|w| w.eq_ignore_ascii_case(b"var("))
}

fn is_keyword(v: &str) -> bool {
    matches!(v.to_ascii_lowercase().as_str(), "inherit" | "initial" | "unset" | "revert" | "revert-layer" | "normal" | "none" | "auto")
}

fn is_numbered_palette(name: &str) -> bool {
    name.rsplit('-').next().is_some_and(|l| (2..=4).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_digit()))
}

/// Contexts where var() does not work, so literals are correct there.
fn var_unsupported(block: &Block) -> bool {
    block.at_rules.iter().any(|a| {
        ["@font-face", "@property", "@counter-style", "@page", "@font-palette-values", "@font-feature-values"]
            .iter()
            .any(|p| a.get(..p.len()).is_some_and(|prefix| prefix.eq_ignore_ascii_case(p)))
    })
}

fn css_native_function(name: &str) -> bool {
    name.ends_with("gradient") || name == "drop-shadow"
}

// ---------------------------------------------------------------------------
// Per-declaration rules
// ---------------------------------------------------------------------------

// A directive above the property still applies to all its value lines.
// Collector also checks the precise location, allowing a single stop to be ignored.
fn push_value(out: &mut Collector<'_>, hit: Hit<'_>, prop_start: usize) {
    if out.directives.get(hit.file.rel.as_str())
        .is_some_and(|d| d.suppressed(hit.file.lines.line(prop_start), hit.rule))
    {
        return;
    }
    out.push(hit);
}

struct UnitUse<'a> {
    prop_start: usize,
    file: &'a FileScan,
    offset: usize,
    block: &'a Block,
    prop: &'a str,
    value: &'a str,
    unit: &'static str,
    typography: bool,
}

struct DeclCtx<'a, 'v> {
    file: &'a FileScan,
    visibility: &'v Visibility<'v>,
    sheet: &'a Sheet,
    block: &'a Block,
    scope: Scope,
    decl: &'a Decl,
    label: String,
}

impl<'a> DeclCtx<'a, '_> {
    fn hit(&self, rule: &'static str) -> Hit<'a> {
        let mut h = Hit::new(rule, self.file, self.decl.prop_start);
        h.selector = Some(self.label.clone());
        h.property = Some(self.decl.prop.clone());
        h
    }

    fn end(&self) -> usize {
        self.decl.value_start + self.decl.value.len()
    }

    fn dynamic(&self) -> bool {
        self.sheet.dynamic.iter().any(|(a, b)| *a < self.end() && *b > self.decl.value_start)
    }

    /// The text at these value offsets is literally what is in the file.
    fn verbatim(&self, start: usize, end: usize) -> bool {
        let at = self.decl.value_start;
        self.file.source.get(at + start..at + end) == self.decl.value.get(start..end)
    }

    /// Sass and Less compute with literals. `16px * 2` is 32px, but
    /// `var(--space) * 2` is broken CSS, so a value doing arithmetic with the
    /// literal at these offsets is never rewritten.
    fn in_arithmetic(&self, start: usize, end: usize) -> bool {
        if !self.sheet.dialect.is_preprocessor() {
            return false;
        }
        let v = &self.decl.value;
        let (Some(before), Some(after)) = (v.get(..start), v.get(end..)) else { return true };
        has_operator(&format!("{before}x{after}"))
    }

    fn find(&self, literal: &str, category: Category, inv: &'a Inventory, config: &Config) -> Match<'a> {
        inv.find(literal, category, self.visibility, self.sheet.page_only, config.color_match_threshold)
    }
}

/// An arithmetic operator outside quotes. A leading sign (`-4px`) and a
/// percentage (`50%`) are not operators.
fn has_operator(value: &str) -> bool {
    let b = value.as_bytes();
    let mut i = 0;
    while i < b.len() {
        let spaced_before = i > 0 && b[i - 1].is_ascii_whitespace();
        let spaced_after = b.get(i + 1).is_none_or(u8::is_ascii_whitespace);
        match b[i] {
            b'"' | b'\'' => {
                i = value::skip_string(b, i);
                continue;
            }
            b'*' | b'/' => return true,
            b'%' if spaced_before => return true,
            b'+' | b'-' if spaced_after => return true,
            b'+' if i > 0 && !spaced_before && !matches!(b[i - 1], b'(' | b',' | b'e' | b'E') => return true,
            _ => {}
        }
        i += 1;
    }
    false
}

/// Turns a token match into the suggestion text, confidence and replacement.
fn advice(m: Match<'_>, fallback: &str) -> (String, &'static str, Option<String>) {
    match m {
        Match::Safe(t) => (format!("var({})", t.name), "exact", Some(format!("var({})", t.name))),
        Match::Unsafe(names, why) => {
            let list: Vec<String> = names.iter().take(4).map(|n| format!("var({n})")).collect();
            (format!("{} has this value but is not applied automatically: {why}", list.join(" or ")), "high", None)
        }
        Match::Near(t, d) => (format!("var({}) (closest: {}, Δ={d:.1})", t.name, t.value), "high", None),
        Match::None => (fallback.to_string(), "medium", None),
    }
}

fn color_rule<'a>(ctx: &DeclCtx<'a, '_>, inv: &'a Inventory, config: &Config, out: &mut Collector<'_>) {
    for lit in value::color_literals(&ctx.decl.value) {
        let rgba = color::parse(&lit.text);
        if rgba.is_some_and(|c| c.a <= 0.001) {
            continue;
        }
        let (expected, confidence, mut replacement) = advice(ctx.find(&lit.text, Category::Color, inv, config), "Use a centralized color token (var(--color-*))");
        // Sass and Less functions compute with the literal at build time.
        let computed_at_build = ctx.sheet.dialect.is_preprocessor() && !lit.inside.iter().all(|f| css_native_function(f));
        // A hash can follow an identifier or dimension directly, but the
        // "var" in its replacement would become part of the preceding token.
        let boundary = ctx.decl.value.as_bytes()[..lit.start].last()
            .is_none_or(|b| b.is_ascii_whitespace() || matches!(b, b'(' | b')' | b',' | b'/' | b'%'));
        if !boundary || computed_at_build || ctx.in_arithmetic(lit.start, lit.end) || !ctx.verbatim(lit.start, lit.end) {
            replacement = None;
        }
        let mut h = ctx.hit("hardcoded-color");
        h.offset = ctx.decl.value_start + lit.start;
        h.message = format!("Hardcoded color \"{}\" bypasses centralized color tokens.", lit.text);
        h.actual = Some(lit.text.clone());
        h.expected = Some(expected);
        h.confidence = confidence;
        h.patch = replacement.map(|r| (ctx.decl.value_start + lit.start, ctx.decl.value_start + lit.end, r));
        push_value(out, h, ctx.decl.prop_start);
    }
}

/// Spacing and radius: every fixed length in the value is checked on its own.
/// Returns true when a finding was made.
#[allow(clippy::too_many_arguments)]
fn length_rule<'a>(
    ctx: &DeclCtx<'a, '_>,
    rule: &'static str,
    category: Category,
    inv: &'a Inventory,
    config: &Config,
    units: &mut Vec<UnitUse<'a>>,
    out: &mut Collector<'_>,
) -> bool {
    let v = &ctx.decl.value;
    let mut replacements: Vec<(usize, usize, String)> = Vec::new();
    let mut suggestions: Vec<String> = Vec::new();
    let mut violation = false;
    let mut exact = true;
    for t in value::tokenize(v) {
        let Kind::Number { num, unit } = &t.kind else { continue };
        let text = &v[t.start..t.end];
        let Some(unit) = ["px", "rem", "em"].iter().copied().find(|u| *u == unit.as_str()) else { continue };
        let px = value::to_px(*num, unit, config.base_font_size);
        // Zero, hairlines and pill radii are not design-scale values.
        if px.abs() <= 1.0 || (category == Category::Radius && px >= 999.0) {
            continue;
        }
        if category == Category::Spacing {
            units.push(UnitUse {
                prop_start: ctx.decl.prop_start,
                file: ctx.file,
                offset: ctx.decl.value_start + t.start,
                block: ctx.block,
                prop: &ctx.decl.prop,
                value: text,
                unit,
                typography: false,
            });
            let on_scale = config.spacing_scale_px.iter().any(|s| (s - px.abs()).abs() < 0.01);
            if on_scale && !inv.packages[&ctx.file.package].has_spacing {
                continue;
            }
        }
        violation = true;
        match ctx.find(text, category, inv, config) {
            Match::Safe(tok) if ctx.verbatim(t.start, t.end) && !ctx.in_arithmetic(t.start, t.end) => {
                replacements.push((t.start, t.end, format!("var({})", tok.name)));
                suggestions.push(format!("var({})", tok.name));
            }
            m @ Match::Unsafe(..) => {
                exact = false;
                suggestions.push(advice(m, "").0);
            }
            _ => {
                exact = false;
                if let Some(tok) = inv.nearest_length(px, category, config.base_font_size, &ctx.file.package) {
                    suggestions.push(format!("var({}) ({})", tok.name, tok.value));
                }
            }
        }
    }
    if !violation {
        return false;
    }
    let patch = match (replacements.first(), replacements.last()) {
        (Some(first), Some(last)) => {
            let (from, to) = (first.0, last.1);
            let mut text = String::new();
            let mut cursor = from;
            for (s, e, r) in &replacements {
                text.push_str(&ctx.file.source[ctx.decl.value_start + cursor..ctx.decl.value_start + s]);
                text.push_str(r);
                cursor = *e;
            }
            Some((ctx.decl.value_start + from, ctx.decl.value_start + to, text))
        }
        _ => None,
    };
    let mut new_value = v.clone();
    for (s, e, r) in replacements.iter().rev() {
        new_value.replace_range(*s..*e, r);
    }
    let mut h = ctx.hit(rule);
    h.message = if category == Category::Spacing {
        format!("Hardcoded spacing \"{v}\" on \"{}\" deviates from spacing tokens/scale.", ctx.decl.prop)
    } else {
        format!("Hardcoded {} \"{v}\" bypasses surface/elevation tokens.", ctx.decl.prop_lower)
    };
    h.actual = Some(v.clone());
    h.expected = Some(if patch.is_some() && exact {
        new_value
    } else if !suggestions.is_empty() {
        suggestions.join("; ")
    } else if category == Category::Spacing {
        "Align to project spacing scale or define --space-* tokens".to_string()
    } else {
        format!("Use a {} design token", ctx.decl.prop_lower)
    });
    h.confidence = if patch.is_some() && exact { "exact" } else { "medium" };
    h.patch = patch;
    out.push(h);
    true
}

fn typography_rules<'a>(ctx: &DeclCtx<'a, '_>, inv: &'a Inventory, config: &Config, units: &mut Vec<UnitUse<'a>>, out: &mut Collector<'_>) {
    let v = ctx.decl.value.as_str();
    let prop = ctx.decl.prop_lower.as_str();
    if contains_var(v) || is_keyword(v) || ctx.dynamic() || v.contains(['$', '@']) {
        return;
    }
    let report = |out: &mut Collector<'_>, what: &str, expected: String, confidence, patch| {
        let mut h = ctx.hit("hardcoded-typography");
        h.message = format!("Hardcoded {what} \"{v}\" bypasses typography tokens.");
        h.actual = Some(v.to_string());
        h.expected = Some(expected);
        h.confidence = confidence;
        h.patch = patch;
        out.push(h);
    };
    match prop {
        "font-size" => {
            let Some((num, unit)) = value::length(v) else { return };
            if num == 0.0 {
                return;
            }
            units.push(UnitUse {
                prop_start: ctx.decl.prop_start,
                file: ctx.file,
                offset: ctx.decl.value_start,
                block: ctx.block,
                prop: &ctx.decl.prop,
                value: v,
                unit,
                typography: true,
            });
            let (expected, conf, repl) = advice(ctx.find(v, Category::FontSize, inv, config), "Use a typography scale token (var(--text-*))");
            let patch = repl.filter(|_| ctx.verbatim(0, v.len()) && !ctx.in_arithmetic(0, v.len())).map(|r| (ctx.decl.value_start, ctx.end(), r));
            report(out, "font-size", expected, conf, patch);
        }
        "font-family" => report(out, "font-family", "Use a font-family token (e.g., var(--font-sans))".into(), "medium", None),
        "font" => {
            let literal = value::tokenize(v).iter().any(|t| match &t.kind {
                Kind::Number { num, unit } => *num > 0.0 && !unit.is_empty(),
                Kind::Str => true,
                _ => false,
            });
            if literal {
                report(out, "font shorthand", "Use typography tokens for size and family".into(), "medium", None);
            }
        }
        _ => {}
    }
}

fn declaration_rules<'a>(ctx: &DeclCtx<'a, '_>, inv: &'a Inventory, config: &Config, units: &mut Vec<UnitUse<'a>>, out: &mut Collector<'_>) {
    let decl = ctx.decl;
    let v = decl.value.as_str();
    let prop = decl.prop_lower.as_str();
    // Variable definitions are where literals belong.
    if decl.prop.starts_with("--") || decl.prop.starts_with('$') || var_unsupported(ctx.block) {
        return;
    }
    let reduced_motion = ctx.block.at_rules.iter().any(|a| a.to_ascii_lowercase().contains("prefers-reduced-motion"));
    if decl.important && !reduced_motion {
        let mut h = ctx.hit("important-override");
        h.message = format!("Avoid \"!important\" on \"{}\" inside \"{}\"; it breaks cascade parity.", decl.prop, ctx.label);
        h.actual = Some(format!("{}: {v} !important", decl.prop));
        h.expected = Some(format!("{}: {v}", decl.prop));
        h.confidence = "high";
        out.push(h);
    }

    let mut shadow_reported = false;
    if prop == "box-shadow" && !contains_var(v) && !is_keyword(v) && v != "0" && !ctx.dynamic() && !v.contains(['$', '@']) {
        let mut h = ctx.hit("hardcoded-radius-shadow");
        h.message = format!("Hardcoded box-shadow \"{v}\" bypasses surface/elevation tokens.");
        h.actual = Some(v.to_string());
        h.expected = Some("Use a box-shadow design token".into());
        out.push(h);
        shadow_reported = true;
    }
    if is_color_prop(prop) && !shadow_reported {
        color_rule(ctx, inv, config, out);
    }
    if is_spacing_prop(prop) {
        length_rule(ctx, "hardcoded-spacing", Category::Spacing, inv, config, units, out);
    }
    if is_radius_prop(prop) {
        length_rule(ctx, "hardcoded-radius-shadow", Category::Radius, inv, config, units, out);
    }
    typography_rules(ctx, inv, config, units, out);

    if prop == "z-index" {
        if let Ok(z) = v.trim().parse::<i64>() {
            if !config.allowed_z_index.contains(&z) {
                let tokens: Vec<String> = inv.names()
                    .filter(|n| n.contains("z-index") || n.starts_with("--z-"))
                    .take(4)
                    .map(|n| format!("var({n})"))
                    .collect();
                let mut h = ctx.hit("z-index-chaos");
                h.message = format!("Arbitrary z-index \"{z}\" outside the project stacking scale.");
                h.actual = Some(v.to_string());
                h.expected = Some(if tokens.is_empty() {
                    format!("Use a value from allowedZIndex ({:?})", config.allowed_z_index)
                } else {
                    format!("Use a z-index token ({})", tokens.join(", "))
                });
                h.confidence = "high";
                out.push(h);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Token inventory
// ---------------------------------------------------------------------------

fn token_name(path: &[String]) -> String {
    let joined = path.join("-").to_ascii_lowercase();
    let clean: String = joined.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
    format!("--{clean}")
}

/// A W3C DTCG leaf value, including the object forms for colours and sizes.
fn dtcg_value(v: &JsonValue) -> Option<String> {
    match v {
        JsonValue::String(s) => Some(match s.strip_prefix('{').and_then(|r| r.strip_suffix('}')) {
            Some(path) => {
                let parts: Vec<String> = path.split('.').map(str::to_string).collect();
                format!("var({})", token_name(&parts))
            }
            None => s.clone(),
        }),
        JsonValue::Number(n) => Some(n.to_string()),
        JsonValue::Object(o) => match (o.get("value"), o.get("unit"), o.get("hex")) {
            (Some(JsonValue::Number(n)), Some(JsonValue::String(u)), _) => Some(format!("{n}{u}")),
            (_, _, Some(JsonValue::String(h))) => Some(h.clone()),
            _ => None,
        },
        _ => None,
    }
}

fn flatten_tokens(v: &JsonValue, path: &mut Vec<String>, out: &mut Vec<(String, String)>) -> Result<(), String> {
    if IN_MEMORY && (out.len() >= 16_384 || path.iter().map(|s| s.len() + 1).sum::<usize>() > 512) {
        return Err("Token count or name exceeds CSS analysis limits".into());
    }
    let leaf = match v {
        JsonValue::Object(map) => match map.get("$value").or_else(|| map.get("value")) {
            Some(value) => value,
            None => {
                for (key, child) in map {
                    if !key.starts_with('$') {
                        path.push(key.clone());
                        flatten_tokens(child, path, out)?;
                        path.pop();
                    }
                }
                return Ok(());
            }
        },
        value => value,
    };
    if IN_MEMORY && matches!(leaf, JsonValue::String(value) if value.len() > 8192) {
        return Err("Token value exceeds CSS analysis limits".into());
    }
    if let (false, Some(value)) = (path.is_empty(), dtcg_value(leaf)) {
        if IN_MEMORY && value.len() > 8192 {
            return Err("Token value exceeds CSS analysis limits".into());
        }
        out.push((token_name(path), value));
    }
    Ok(())
}

fn build_inventory(files: &[FileScan], by_rel: &HashMap<&str, &FileScan>, config: &Config, read_token: impl Fn(&str) -> Result<String, String>, themes: &mut BTreeSet<String>) -> Result<Inventory, String> {
    let mut packages = BTreeMap::<String, Package>::new();
    for file in files {
        let package = packages.entry(file.package.clone()).or_default();
        package.runtime.extend(file.facts.runtime_defs.iter().cloned());
        package.def_prefixes.extend(file.facts.def_prefixes.iter().cloned());
        let defs = &mut package.defs;
        for sheet in &file.facts.sheets {
            for block in &sheet.blocks {
                let mut scope = css::classify(block, sheet.conditional);
                if sheet.scoped {
                    scope.global = false;
                    scope.unconditional_root = false;
                }
                // `@property --x` declares the variable named in its header.
                if let Some(name) = block.at_rules.last().and_then(|a| a.strip_prefix("@property ")) {
                    let initial = block.decls.iter().find(|d| d.prop == "initial-value");
                    defs.entry(name.to_string()).or_default().push(TokenDef {
                        value: initial.map_or_else(String::new, |d| d.value.clone()),
                        rel_path: file.rel.clone(),
                        offset: initial.unwrap_or(&block.decls[0]).prop_start,
                        selector: format!("@property {name}"),
                        scope: Scope { global: true, ..Scope::default() },
                        page_only: sheet.page_only,
                    });
                }
                for d in block.decls.iter().filter(|d| d.prop.starts_with("--")) {
                    if scope.global {
                        if let Some(t) = &scope.theme {
                            themes.insert(t.clone());
                        } else {
                            themes.insert("root".into());
                        }
                    }
                    defs.entry(d.prop.clone()).or_default().push(TokenDef {
                        value: d.value.clone(),
                        rel_path: file.rel.clone(),
                        offset: d.prop_start,
                        selector: block.label(),
                        scope: scope.clone(),
                        page_only: sheet.page_only,
                    });
                }
            }
        }
    }
    let mut external = Package::default();
    let mut external_count = 0;
    for tf in &config.token_files {
        let raw = read_token(tf).map_err(|e| format!("cannot read token file {tf}: {e}"))?;
        let parsed = json::parse(&raw).map_err(|e| format!("invalid token file {tf}: {e}"))?;
        let mut flat = Vec::new();
        flatten_tokens(&parsed, &mut Vec::new(), &mut flat)?;
        external_count += flat.len();
        if IN_MEMORY && external_count > 16_384 {
            return Err("Too many external CSS tokens".into());
        }
        for (name, value) in flat {
            themes.insert("root".into());
            external.defs.entry(name).or_default().push(TokenDef {
                value,
                rel_path: tf.clone(),
                offset: 0,
                selector: "tokens.json".into(),
                scope: Scope { global: true, ..Scope::default() },
                page_only: false,
            });
        }
    }
    for (name, writers) in crate::runtime::definitions(files, by_rel)? {
        for writer in writers {
            packages.get_mut(&writer).unwrap().runtime.insert(name.clone());
        }
    }
    Ok(Inventory::new(packages, external))
}

// ---------------------------------------------------------------------------
// Whole-codebase rules
// ---------------------------------------------------------------------------

fn theme_parity(inv: &Inventory, by_rel: &HashMap<&str, &FileScan>, out: &mut Collector<'_>) {
    for package in inv.packages.values() {
        // theme ("" is the base) -> name -> definition
        let mut themes: BTreeMap<&str, BTreeMap<&str, &TokenDef>> = BTreeMap::new();
        for (name, defs) in &package.defs {
            for d in defs {
                if !d.scope.global || d.scope.conditional || d.page_only {
                    continue;
                }
                let theme = d.scope.theme.as_deref().filter(|t| *t != "light").unwrap_or("");
                themes.entry(theme).or_default().insert(name, d);
            }
        }
        let themed_value = |name: &str, d: &TokenDef| {
            is_numbered_palette(name)
                || matches!(package.resolve(&d.value, 0), Some(Canon::Color { .. }))
                || name.contains("shadow")
        };
        let Some(base) = themes.get("") else { continue };
        for (theme, defined) in themes.iter().filter(|(t, _)| !t.is_empty()) {
            let families: HashSet<&str> = defined
                .keys()
                .filter_map(|k| k.strip_prefix("--")?.split_once('-').map(|(f, _)| f))
                .collect();
            let in_family = |name: &str| name.strip_prefix("--").and_then(|r| r.split_once('-')).is_some_and(|(f, _)| families.contains(f));
            let palettes = defined.keys().any(|k| is_numbered_palette(k));
            let mut gap = |name: &str, known: &TokenDef, missing: &str, present: &str, anchor: &TokenDef| {
                let Some(file) = by_rel.get(anchor.rel_path.as_str()) else { return };
                let mut h = Hit::new("theme-parity-gap", file, anchor.offset);
                h.selector = Some(anchor.selector.clone());
                h.property = Some(name.to_string());
                h.actual = Some(format!("Missing in \"{missing}\" theme"));
                h.expected = Some(format!("Define \"{name}\" in \"{missing}\" theme (defined in \"{present}\" as \"{}\")", known.value));
                h.message = format!("Theme \"{missing}\" is missing token \"{name}\" which exists in \"{present}\" ({}).", known.value);
                h.confidence = "high";
                out.push(h);
            };
            let Some(anchor) = defined.values().min_by_key(|d| (&d.rel_path, d.offset)) else { continue };
            for (name, d) in base {
                // An alias follows whatever the theme does to its target.
                if defined.contains_key(name)
                    || alias(&d.value).is_some()
                    || !in_family(name)
                    || (!palettes && is_numbered_palette(name))
                    || !themed_value(name, d)
                {
                    continue;
                }
                gap(name, d, theme, "base", anchor);
            }
            for (name, d) in defined {
                let used_elsewhere = package.defs[*name].iter().any(|other| !other.page_only && other.scope.global && other.scope.theme.is_none());
                if !base.contains_key(name) && !used_elsewhere && themed_value(name, d) {
                    gap(name, d, "base", theme, d);
                }
            }
        }
    }
}

struct Entry<'a> {
    file: &'a FileScan,
    offset: usize,
    value: &'a str,
}

/// Canonical spelling of a value, so that `.08` and `0.08`, `#FFF` and
/// `white`, or `'Inter'` and `"Inter"` do not count as different values.
fn normalise(value: &str) -> String {
    fn colour(text: &str) -> Option<String> {
        match Canon::of(text)? {
            Canon::Color { rgba, family } if family == "srgb" => Some(format!("rgba({},{},{},{})", rgba.r, rgba.g, rgba.b, rgba.a)),
            _ => None,
        }
    }
    fn walk(src: &str, toks: &[value::Tok], out: &mut String) {
        for t in toks {
            if !out.is_empty() && !out.ends_with(['(', ',', '/']) && !matches!(t.kind, value::Kind::Comma | value::Kind::Slash) {
                out.push(' ');
            }
            let text = &src[t.start..t.end];
            if let Some(c) = colour(text) {
                out.push_str(&c);
                continue;
            }
            match &t.kind {
                value::Kind::Number { num, unit } => {
                    out.push_str(&num.to_string());
                    let zero_length = *num == 0.0 && matches!(unit.as_str(), "px" | "rem" | "em");
                    if !zero_length {
                        out.push_str(&unit.to_ascii_lowercase());
                    }
                }
                value::Kind::Func { name, .. } if name == "url" => out.push_str(text),
                value::Kind::Ident if text.starts_with("--") => out.push_str(text),
                value::Kind::Func { name, args } => {
                    out.push_str(&name.to_ascii_lowercase());
                    out.push('(');
                    walk(src, args, out);
                    out.push(')');
                }
                value::Kind::Str => {
                    out.push('"');
                    out.push_str(text.trim_matches(['"', '\'']));
                    out.push('"');
                }
                value::Kind::Ident | value::Kind::Hash => out.push_str(&text.to_ascii_lowercase()),
                _ => out.push_str(text),
            }
        }
    }
    let mut out = String::new();
    walk(value, &value::tokenize(value), &mut out);
    out
}

fn selector_drift(map: &BTreeMap<(&str, &str, &str), Vec<Entry<'_>>>, out: &mut Collector<'_>) {
    for ((_, selector, prop), entries) in map {
        // Compare each file's fallback sequence as a whole. Individual
        // declarations may intentionally differ within the same sequence.
        if entries.iter().all(|e| e.file.rel == entries[0].file.rel) {
            continue;
        }
        let mut values = BTreeMap::new();
        for e in entries {
            values.entry(&e.file.rel).or_insert_with(Vec::new).push(normalise(e.value));
        }
        for sequence in values.values_mut() {
            sequence.dedup();
        }
        let mut sequences = values.values();
        let first = sequences.next().unwrap();
        if sequences.all(|sequence| sequence == first) {
            continue;
        }
        let places: Vec<String> = entries
            .iter()
            .take(8)
            .map(|e| format!("{}:{} ({})", e.file.rel, e.file.lines.line(e.offset), e.value))
            .collect();
        let summary = places.join(" vs ");
        // Without line numbers, so baselines survive unrelated edits.
        let stable: BTreeSet<String> = entries.iter().map(|e| format!("{} ({})", e.file.rel, e.value)).collect();
        let first = &entries[0];
        let mut h = Hit::new("duplicate-selector-drift", first.file, first.offset);
        h.selector = Some(selector.to_string());
        h.property = Some(prop.to_string());
        h.actual = Some(stable.into_iter().collect::<Vec<_>>().join(" vs "));
        h.expected = Some(format!("Consolidate \"{selector}\" so \"{prop}\" has one authoritative declaration"));
        h.message = format!("Selector \"{selector}\" defines conflicting \"{prop}\" values across files: {summary}.");
        h.confidence = "high";
        out.push(h);
    }
}

fn unit_consistency(units: &[UnitUse<'_>], config: &Config, out: &mut Collector<'_>) {
    for (typography, family, preference) in [
        (true, "typography", config.preferred_typography_unit.as_str()),
        (false, "spacing", config.preferred_spacing_unit.as_str()),
    ] {
        let mut counts = HashMap::new();
        for u in units.iter().filter(|u| u.typography == typography) {
            let (px, rem) = counts.entry(&u.file.package).or_insert((0usize, 0usize));
            match u.unit {
                "px" => *px += 1,
                "rem" => *rem += 1,
                _ => {}
            }
        }
        for u in units.iter().filter(|u| u.typography == typography) {
            let (px, rem) = counts[&u.file.package];
            if px == 0 || rem == 0 || px + rem < 4 {
                continue;
            }
            let preferred = match preference {
                "px" => "px",
                "rem" => "rem",
                _ if rem >= px => "rem",
                _ => "px",
            };
            let minority = if preferred == "rem" { "px" } else { "rem" };
            if u.unit != minority {
                continue;
            }
            let mut h = Hit::new("unit-inconsistency", u.file, u.offset);
            h.selector = Some(u.block.label());
            h.property = Some(u.prop.to_string());
            h.actual = Some(u.value.to_string());
            h.expected = Some(format!("Convert to \"{preferred}\" to match codebase {family} convention"));
            h.message = format!("Mixed {family} units: \"{}\" uses \"{minority}\" while codebase standard is \"{preferred}\".", u.value);
            push_value(out, h, u.prop_start);
        }
    }
}

fn class_rules(file: &FileScan, visibility: &Visibility<'_>, inv: &Inventory, config: &Config, out: &mut Collector<'_>) {
    let page_only = file.rel.rsplit_once('.').is_some_and(|(_, ext)| {
        ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm")
    });
    for hit in &file.facts.classes {
        let raw = hit.raw_value.replace('_', " ");
        let length = value::length(&raw);
        let utility = hit.utility.as_str();
        let (property, category) = match utility {
            "z" => ("z-index", None),
            "gap" | "gap-x" | "gap-y" | "space-x" | "space-y" => ("gap", Some(Category::Spacing)),
            "shadow" => ("box-shadow", None),
            u if u.starts_with("rounded") => ("border-radius", Some(Category::Radius)),
            "p" | "px" | "py" | "pt" | "pr" | "pb" | "pl" | "ps" | "pe" => ("padding", Some(Category::Spacing)),
            "m" | "mx" | "my" | "mt" | "mr" | "mb" | "ml" | "ms" | "me" => ("margin", Some(Category::Spacing)),
            "text" if length.is_some() => ("font-size", Some(Category::FontSize)),
            u if u.starts_with("border") && length.is_some() => ("border-width", None),
            _ => ("color", Some(Category::Color)),
        };
        let rgba = scan::color_of(&hit.raw_value);
        if rgba.is_some_and(|c| c.a <= 0.001) {
            continue;
        }
        let mut expected = "Replace Tailwind arbitrary value with a theme token or scale utility".to_string();
        let mut confidence = "medium";
        let mut patch = None;
        if let Some(category) = category {
            let found = inv.find(&raw, category, visibility, page_only, config.color_match_threshold);
            // `text-[var(--x)]` means a colour to Tailwind unless hinted.
            let hint = if category == Category::FontSize { "length:" } else { "" };
            match found {
                Match::Safe(t) => {
                    let class = format!("{}-[{hint}var({})]", hit.prefix, t.name);
                    expected = class.clone();
                    confidence = "exact";
                    if hit.patchable && !hit.modified {
                        patch = Some((hit.start, hit.end, class));
                    }
                }
                Match::Unsafe(names, why) => {
                    expected = format!("{}-[{hint}var({})] is possible but not applied automatically: {why}", hit.prefix, names[0]);
                    confidence = "high";
                }
                Match::Near(t, d) => {
                    expected = format!("{}-[var({})] (closest: {}, Δ={d:.1})", hit.prefix, t.name, t.value);
                    confidence = "high";
                }
                Match::None => {}
            }
        }
        let mut h = Hit::new("tailwind-arbitrary-value", file, hit.start);
        h.selector = Some(hit.full_class.clone());
        h.property = Some(property.to_string());
        h.actual = Some(hit.raw_value.clone());
        h.expected = Some(expected);
        h.message = format!("Tailwind arbitrary utility \"{}\" bypasses theme tokens/scale.", hit.full_class);
        h.confidence = confidence;
        h.patch = patch;
        out.push(h);
    }
}

fn inline_rules(file: &FileScan, out: &mut Collector<'_>) {
    for hit in &file.facts.inline {
        let offending: Vec<&(String, String)> = hit
            .props
            .iter()
            .filter(|(k, v)| is_visual_inline_prop(k) && !contains_var(v))
            .collect();
        if offending.is_empty() {
            continue;
        }
        let summary = offending.iter().map(|(k, v)| format!("{k}: {v}")).collect::<Vec<_>>().join(", ");
        let mut h = Hit::new("inline-style-leak", file, hit.offset);
        h.selector = Some(format!("<{}-inline-style>", hit.kind));
        h.property = Some(offending.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>().join(", "));
        h.actual = Some(summary.clone());
        h.expected = Some("Extract static visual properties to a tokenized CSS class".into());
        h.message = format!("Inline {} style hardcodes visual properties ({summary}) outside the theme system.", hit.kind.to_ascii_uppercase());
        h.confidence = "high";
        out.push(h);
    }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

struct Loaded {
    scans: Vec<FileScan>,
    warnings: Vec<String>,
}

fn load(found: &[walk::Found]) -> Loaded {
    let threads = thread::available_parallelism().map_or(4, usize::from).min(found.len()).max(1);
    let chunk = found.len().div_ceil(threads).max(1);
    let mut out = Loaded { scans: Vec::new(), warnings: Vec::new() };
    thread::scope(|s| {
        let handles: Vec<_> = found
            .chunks(chunk)
            .map(|part| {
                s.spawn(move || {
                    let mut scans = Vec::new();
                    let mut warnings = Vec::new();
                    for f in part {
                        match fs::read_to_string(&f.path) {
                            Ok(src) if src.lines().take(3).any(|l| l.contains(GENERATED_MARKER)) => {}
                            Ok(src) => scans.push(scan::scan(f.rel.clone(), f.package.clone(), src)),
                            Err(e) => warnings.push(format!("skipped {}: {e}", f.rel)),
                        }
                    }
                    (scans, warnings)
                })
            })
            .collect();
        for (h, part) in handles.into_iter().zip(found.chunks(chunk)) {
            match h.join() {
                Ok((mut scans, mut warnings)) => {
                    out.scans.append(&mut scans);
                    out.warnings.append(&mut warnings);
                }
                Err(_) => out.warnings.push(format!(
                    "internal error while parsing; {} file(s) starting at {} were not analysed",
                    part.len(),
                    part[0].rel
                )),
            }
        }
    });
    out.scans.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

fn read_baseline(path: &Path) -> Result<HashSet<String>, String> {
    let raw = fs::read_to_string(path).map_err(|e| format!("cannot read baseline {}: {e}", path.display()))?;
    let bad = || format!("invalid baseline {}", path.display());
    let JsonValue::Object(map) = json::parse(&raw).map_err(|e| format!("{}: {e}", bad()))? else { return Err(bad()) };
    let Some(JsonValue::Array(arr)) = map.get("fingerprints") else { return Err(bad()) };
    Ok(arr.iter().filter_map(|v| match v { JsonValue::String(s) => Some(s.clone()), _ => None }).collect())
}

pub fn analyze(target: &Path, opts: &AnalyzeOptions) -> Result<AuditReport, String> {
    check_rules(&opts.rule_filter)?;
    let target = fs::canonicalize(target).map_err(|e| format!("cannot open {}: {e}", target.display()))?;
    let root = walk::root_of(&target);
    let config = Config::load(&root, opts.config_path.as_deref(), &opts.extra_token_files)?;
    let found = walk::walk(&target, &config, &opts.exclude);
    if found.files.is_empty() {
        return Err(format!("no stylesheet or component files to scan under {} (check the path and ignore rules)", target.display()));
    }
    let mut warnings = config.warnings.clone();
    warnings.extend(found.warnings);
    let loaded = load(&found.files);
    warnings.extend(loaded.warnings);
    let read_token = |tf: &str| fs::read_to_string(root.join(tf)).map_err(|e| e.to_string());
    analyze_scans(loaded.scans, &config, opts, root.clone(), warnings, read_token)
}

// Follow only unconditional edges. A restricted import also restricts the
// sheets it loads. A second, unconditional path may still reach any of them.
fn reachable<'a>(imports: &HashMap<&str, Vec<&'a str>>, mut pending: Vec<&'a str>) -> HashSet<&'a str> {
    let mut seen = HashSet::new();
    while let Some(path) = pending.pop() {
        if seen.insert(path) {
            if let Some(next) = imports.get(path) {
                pending.extend(next);
            }
        }
    }
    seen
}

pub(crate) fn analyze_scans(
    files: Vec<FileScan>,
    config: &Config,
    opts: &AnalyzeOptions,
    root: PathBuf,
    mut warnings: Vec<String>,
    read_token: impl Fn(&str) -> Result<String, String>,
) -> Result<AuditReport, String> {
    let by_rel: HashMap<&str, &FileScan> = files.iter().map(|f| (f.rel.as_str(), f)).collect();
    let mut incomplete = false;
    let mut imports = HashMap::<&str, Vec<&str>>::new();
    let mut conditional = Vec::new();
    for f in &files {
        // Check dependencies only for files admitted by the scan. No lookup
        // opens an excluded file or adds its findings to the report.
        for import in &f.facts.imports {
            let target = crate::runtime::local_path(&f.rel, &import.path)
                .and_then(|target| by_rel.get(target.as_str()));
            if let Some(other) = target.filter(|other| other.package == f.package) {
                if import.conditional {
                    conditional.push(other.rel.as_str());
                } else {
                    imports.entry(&f.rel).or_default().push(&other.rel);
                }
                continue;
            }
            incomplete = true;
            let reason = if import.path.to_ascii_lowercase().ends_with(".min.css") {
                "a minified stylesheet excluded from the CSS scan"
            } else {
                "a local stylesheet outside the CSS scan for this package"
            };
            warnings.push(format!("{} imports {reason}.", f.rel));
            break;
        }
        let problems: BTreeSet<&String> = f.facts.problems.iter().collect();
        for p in problems {
            incomplete = true;
            warnings.push(format!("{}: {p}; analysis of this file may be partial", f.rel));
        }
    }

    let conditional = reachable(&imports, conditional);
    let mut themes = BTreeSet::new();
    let inv = build_inventory(&files, &by_rel, config, read_token, &mut themes)?;
    let directives = files.iter().filter(|f| f.source.contains("css-parity-ignore-"))
        .map(|f| (f.rel.as_str(), Directives::parse(&f.source))).collect();
    let mut out = Collector {
        config, filter: &opts.rule_filter, selection: &opts.selection, findings: Vec::new(), directives,
        counts: Counts::default(), clipped: false, incomplete,
    };

    #[derive(Default)]
    struct Usage<'a> {
        referenced: HashSet<&'a str>,
        ref_prefixes: Vec<&'a str>,
        mentioned: HashSet<&'a str>,
    }
    let mut usage = HashMap::<&str, Usage>::new();
    for f in &files {
        let used = usage.entry(&f.package).or_default();
        used.referenced.extend(f.facts.var_refs.iter().map(|r| r.name.as_str()));
        used.referenced.extend(f.facts.used_names.iter().map(String::as_str));
        used.ref_prefixes.extend(f.facts.used_prefixes.iter().map(String::as_str));
        used.mentioned.extend(f.facts.mentioned.iter().map(String::as_str));
    }

    let mut units: Vec<UnitUse<'_>> = Vec::new();
    let mut drift: BTreeMap<(&str, &str, &str), Vec<Entry<'_>>> = BTreeMap::new();
    for file in &files {
        let visibility = Visibility {
            rel: &file.rel,
            package: &file.package,
            conditional: &conditional,
            loaded: if conditional.is_empty() { HashSet::new() } else { reachable(&imports, vec![&file.rel]) },
        };
        // Which declaration each var() sits in, to report it with its selector.
        let mut owners: Vec<(usize, usize, &Block, &str)> = Vec::new();
        for sheet in &file.facts.sheets {
            for block in &sheet.blocks {
                let scope = css::classify(block, sheet.conditional);
                for decl in &block.decls {
                    let ctx = DeclCtx { file, visibility: &visibility, sheet, block, scope: scope.clone(), decl, label: block.label() };
                    owners.push((decl.prop_start, ctx.end(), block, &decl.prop));
                    declaration_rules(&ctx, &inv, &config, &mut units, &mut out);
                    let global_sheet = !sheet.scoped && !sheet.page_only && !sheet.conditional;
                    if global_sheet && ctx.scope.theme.is_none() && block.at_rules.is_empty() && !decl.prop.starts_with('$') && !ctx.dynamic() {
                        for selector in &block.selectors {
                            // Placeholders and interpolated selectors are not comparable.
                            if selector.starts_with('%') || selector.contains("#{") || selector.contains("@{") {
                                continue;
                            }
                            drift
                                .entry((&file.package, selector, &decl.prop_lower))
                                .or_default()
                                .push(Entry { file, offset: decl.prop_start, value: &decl.value });
                        }
                    }
                }
            }
        }
        owners.sort_by_key(|o| o.0);
        let package = &inv.packages[&file.package];
        let used = &usage[file.package.as_str()];
        for r in &file.facts.var_refs {
            if package.defs.contains_key(&r.name)
                || package.defined_at_runtime(&r.name)
                || used.mentioned.contains(r.name.as_str())
                || config.is_ignored_var(&r.name)
            {
                continue;
            }
            let name = &r.name;
            let mut h = Hit::new("undefined-var", file, r.offset);
            let mut prop_start = r.offset;
            if let Some(o) = owners[..owners.partition_point(|o| o.0 <= r.offset)].last().filter(|o| r.offset < o.1) {
                prop_start = o.0;
                h.selector = Some(o.2.label());
                h.property = Some(o.3.to_string());
            }
            h.actual = Some(format!("var({name})"));
            h.expected = Some(if r.fallback {
                format!("Define {name} in :root (currently relying on fallback)")
            } else {
                format!("Define {name} in :root or fix variable name")
            });
            h.message = format!("CSS variable \"{name}\" is referenced but never defined in this package.");
            h.confidence = "high";
            if r.fallback {
                h.at_most = Severity::Info;
            }
            push_value(&mut out, h, prop_start);
        }
        class_rules(file, &visibility, &inv, &config, &mut out);
        inline_rules(file, &mut out);
    }

    theme_parity(&inv, &by_rel, &mut out);
    selector_drift(&drift, &mut out);
    unit_consistency(&units, &config, &mut out);

    for (path, package) in &inv.packages {
        let used = &usage[path.as_str()];
        for (name, defs) in &package.defs {
            let def = &defs[0];
            // Tailwind consumes @theme tokens through utility classes.
            if used.referenced.contains(name.as_str())
                || defs.iter().any(|d| d.scope.tailwind_theme)
                || used.ref_prefixes.iter().any(|p| name.starts_with(p))
                || config.is_ignored_var(name)
            {
                continue;
            }
            let Some(file) = by_rel.get(def.rel_path.as_str()) else { continue };
            let mut h = Hit::new("unused-token", file, def.offset);
            h.selector = Some(def.selector.clone());
            h.property = Some(name.clone());
            h.actual = Some(format!("{name}: {}", def.value));
            h.expected = Some("Remove unused token or reference it via var()".into());
            h.message = format!("Design token \"{name}\" is defined but never referenced in this package.");
            out.push(h);
        }
    }

    let mut findings = out.findings;
    if IN_MEMORY {
        keep_highest(&mut findings);
        for f in &mut findings {
            let file = by_rel[f.file.as_str()];
            f.column = file.lines.line_col(&file.source, f.column).1;
        }
        if out.clipped {
            warnings.push("Long finding fields were shortened and oversized patches omitted.".into());
        }
    }

    // Fingerprints ignore line numbers; repeats are numbered in file order.
    findings.sort_by(|a, b| (&a.file, a.line, a.column, &a.rule_id).cmp(&(&b.file, b.line, b.column, &b.rule_id)));
    let mut seen: HashMap<String, usize> = HashMap::new();
    for f in &mut findings {
        let key = format!(
            "{}|{}|{}|{}|{}",
            f.rule_id,
            f.file,
            f.selector.as_deref().unwrap_or(""),
            f.property.as_deref().unwrap_or(""),
            f.actual.as_deref().unwrap_or("")
        );
        let n = seen.entry(key.clone()).and_modify(|n| *n += 1).or_insert(1);
        let key = if *n == 1 { key } else { format!("{key}|#{n}") };
        f.fingerprint = format!("{:016x}", fnv1a(&key));
    }

    let highest = findings.iter().map(|f| f.severity).max().unwrap_or(Severity::Off);
    let mut suppressed_by_baseline = 0;
    let mut highest_new = highest;
    if let Some(bp) = opts.baseline_path.as_ref().filter(|_| !IN_MEMORY) {
        let set = read_baseline(bp)?;
        let before = findings.len();
        findings.retain(|f| !set.contains(&f.fingerprint));
        suppressed_by_baseline = before - findings.len();
        highest_new = findings.iter().map(|f| f.severity).max().unwrap_or(Severity::Off);
    }
    if let Some(min) = opts.min_severity {
        findings.retain(|f| f.severity >= min);
    }
    findings.sort_by(|a, b| b.severity.cmp(&a.severity).then_with(|| a.file.cmp(&b.file)).then_with(|| a.line.cmp(&b.line)));

    let mut counts = out.counts;
    if !IN_MEMORY {
        for f in &findings {
            counts.record(f);
        }
    }
    let [_, info_count, warning_count, error_count] = counts.severity;
    let stylesheets = files.iter().filter(|f| f.is_style).count();
    let markup = files.len() - stylesheets;
    let penalty = error_count as f64 * 4.0 + warning_count as f64 * 1.5 + info_count as f64 * 0.4;
    let norm = (stylesheets * 8 + markup * 2).max(10) as f64;
    let named = |c: Category| -> Vec<NamedValue> {
        inv.of_category(c).map(|t| NamedValue { name: t.name.clone(), value: t.value.clone() }).collect()
    };

    Ok(AuditReport {
        files_scanned: files.len(),
        stylesheets_scanned: stylesheets,
        markup_scanned: markup,
        tokens_defined: inv.names().collect::<HashSet<_>>().len(),
        themes_detected: themes.into_iter().collect(),
        suppressed_by_baseline,
        parity_score: (100.0 - (penalty / norm) * 40.0).clamp(0.0, 100.0).round() as u32,
        error_count,
        warning_count,
        info_count,
        auto_fixable_count: counts.fixable,
        matched_findings: opts.selection.active().then_some(counts.matched),
        spacing_scale_px: config.spacing_scale_px.clone(),
        by_rule: counts.by_rule,
        color_tokens: named(Category::Color),
        spacing_tokens: named(Category::Spacing),
        radius_tokens: named(Category::Radius),
        font_size_tokens: named(Category::FontSize),
        warnings,
        highest: highest_new,
        hashes: if IN_MEMORY { HashMap::new() } else { files.iter().map(|f| (f.rel.clone(), fnv1a(&f.source))).collect() },
        findings,
        root_dir: root,
    })
}
