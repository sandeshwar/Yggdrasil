//! Turns one source file into the facts the rules work on.

use crate::color;
use crate::css::{self, name_char, Block, Dialect};
use crate::js::{self, Lexed};
use crate::value::{self, skip_group, Kind};

pub struct LineIndex {
    starts: Vec<usize>,
}

impl LineIndex {
    pub fn new(src: &str) -> Self {
        let mut starts = vec![0];
        starts.extend(src.bytes().enumerate().filter(|(_, b)| *b == b'\n').map(|(i, _)| i + 1));
        Self { starts }
    }

    pub fn line(&self, offset: usize) -> usize {
        match self.starts.binary_search(&offset) {
            Ok(i) => i + 1,
            Err(i) => i,
        }
    }

    /// 1-based line and character column.
    pub fn line_col(&self, src: &str, offset: usize) -> (usize, usize) {
        let line = self.line(offset);
        let start = self.starts[line - 1];
        let col = src.get(start..offset).map_or(offset - start, |s| s.chars().count());
        (line, col + 1)
    }

    pub fn count(&self) -> usize {
        self.starts.len()
    }

    pub fn text<'a>(&self, src: &'a str, line: usize) -> &'a str {
        let Some(start) = line.checked_sub(1).and_then(|i| self.starts.get(i)) else { return "" };
        let end = self.starts.get(line).copied().unwrap_or(src.len());
        src[*start..end].trim_end_matches(['\n', '\r'])
    }
}

pub struct Sheet {
    pub blocks: Vec<Block>,
    pub dialect: Dialect,
    /// CSS Modules, scoped component styles and CSS-in-JS.
    pub scoped: bool,
    /// `<style>` in a standalone HTML page.
    pub page_only: bool,
    /// A media attribute restricts the entire sheet, including nested rules.
    pub conditional: bool,
    /// Ranges filled in at runtime (`${...}`).
    pub dynamic: Vec<(usize, usize)>,
}

pub struct Inline {
    pub kind: &'static str,
    pub offset: usize,
    pub props: Vec<(String, String)>,
}

pub struct ClassHit {
    /// Variants and utility name, e.g. `md:bg`.
    pub prefix: String,
    /// Utility without variants, e.g. `bg`.
    pub utility: String,
    pub raw_value: String,
    pub full_class: String,
    pub start: usize,
    pub end: usize,
    /// Found where only class names go, so rewriting it is safe.
    pub patchable: bool,
    /// Has an opacity modifier or `!`, which a var() cannot always carry.
    pub modified: bool,
}

#[derive(Debug, Clone)]
pub struct VarRef {
    pub name: String,
    pub fallback: bool,
    pub offset: usize,
}

#[derive(Default)]
pub struct Facts {
    pub sheets: Vec<Sheet>,
    pub imports: Vec<css::Import>,
    pub inline: Vec<Inline>,
    pub classes: Vec<ClassHit>,
    pub var_refs: Vec<VarRef>,
    /// Custom properties set from scripts or inline styles.
    pub runtime_defs: Vec<String>,
    pub palette_writes: Vec<crate::runtime::Write>,
    pub def_prefixes: Vec<String>,
    /// Literal lists of custom property names a component may set at runtime.
    pub mentioned: Vec<String>,
    pub used_names: Vec<String>,
    pub used_prefixes: Vec<String>,
    pub problems: Vec<String>,
}

pub struct FileScan {
    pub rel: String,
    /// Directory of the nearest package.json, relative to the scan root.
    pub package: String,
    pub source: String,
    pub lines: LineIndex,
    pub is_style: bool,
    pub facts: Facts,
}

pub(crate) fn is_custom_name(s: &str) -> bool {
    s.len() > 2 && s.starts_with("--") && s[2..].chars().all(name_char)
}

fn interpolation_at(s: &str) -> bool {
    s.starts_with("#{") || s.starts_with("${") || s.starts_with("@{")
}

/// Every `var(--x` in `text`; computed names are recorded as prefixes.
fn collect_var_refs(text: &str, base: usize, facts: &mut Facts) {
    let b = text.as_bytes();
    let mut i = 0;
    while i + 4 <= b.len() {
        if matches!(b[i], b'\'' | b'"') {
            i = value::skip_string(b, i);
            continue;
        }
        let boundary = i == 0 || !(b[i - 1].is_ascii_alphanumeric()
            || matches!(b[i - 1], b'-' | b'_' | b'\\' | 128..=255));
        if boundary && b[i..i + 4].eq_ignore_ascii_case(b"url(") {
            i = skip_group(b, i + 3);
            continue;
        }
        if !boundary || !b[i..i + 4].eq_ignore_ascii_case(b"var(") {
            i += 1;
            continue;
        }
        let at = i;
        i += 4;
        let raw = text[i..].trim_start_matches(css::whitespace);
        let (name, rest) = css::identifier(raw);
        i = text.len() - rest.len();
        let escaped = raw[..raw.len() - rest.len()].contains('\\');
        let tail = rest.trim_start_matches(css::whitespace);
        if rest.starts_with('\\') || (escaped && !interpolation_at(rest) && !tail.starts_with([',', ')'])) {
            facts.problems.push("could not resolve an escaped CSS reference".into());
            continue;
        }
        if !name.starts_with("--") || name.len() <= 2 {
            continue;
        }
        if interpolation_at(rest) {
            facts.used_prefixes.push(name.into_owned());
        } else {
            facts.var_refs.push(VarRef {
                name: name.into_owned(),
                fallback: tail.starts_with(','),
                offset: base + at,
            });
        }
    }
}

const TRACKED: &[&str] = &[
    "bg", "text", "border", "border-t", "border-r", "border-b", "border-l", "border-x", "border-y",
    "fill", "stroke", "ring", "ring-offset", "outline", "decoration", "accent", "caret", "divide",
    "from", "via", "to", "shadow", "p", "px", "py", "pt", "pr", "pb", "pl", "ps", "pe", "m", "mx",
    "my", "mt", "mr", "mb", "ml", "ms", "me", "gap", "gap-x", "gap-y", "space-x", "space-y",
    "rounded", "rounded-t", "rounded-r", "rounded-b", "rounded-l", "rounded-tl", "rounded-tr",
    "rounded-bl", "rounded-br", "z",
];

fn benign(raw: &str) -> bool {
    let l = raw.trim().to_ascii_lowercase();
    let fns = ["url(", "calc(", "min(", "max(", "clamp(", "env("];
    fns.iter().any(|f| l.starts_with(f))
        || matches!(
            l.as_str(),
            "0" | "0px" | "1px" | "-1px" | "auto" | "none" | "inherit" | "initial" | "unset"
                | "transparent" | "currentcolor" | "50%" | "100%" | "9999px" | "1" | "-1"
        )
}

/// True when the bracket content is a fixed design value, not a selector,
/// content string or regex that merely looks like a utility.
fn fixed_value(raw: &str) -> bool {
    let spaced = raw.replace('_', " ");
    !value::color_literals(&spaced).is_empty()
        || value::tokenize(&spaced).iter().any(|t| matches!(t.kind, Kind::Number { .. }))
}

fn class_token(token: &str, start: usize, patchable: bool, facts: &mut Facts) {
    // Custom property shorthands: `w-[--x]`, `bg-(--x)` read; `[--x:1px]` writes.
    for (open, close) in [("[--", ']'), ("(--", ')')] {
        let mut from = 0;
        while let Some(p) = token[from..].find(open) {
            let name_at = from + p + 1;
            let rest = &token[name_at..];
            let len = rest.find(|c| !name_char(c)).unwrap_or(rest.len());
            let tail = &rest[len..];
            if tail.starts_with(close) {
                facts.used_names.push(rest[..len].to_string());
            } else if tail.starts_with(':') {
                facts.runtime_defs.push(rest[..len].to_string());
            }
            from = name_at + len;
        }
    }
    let parts = css::split_top(token, b':');
    let Some(last) = parts.last() else { return };
    let variants_len = token.len() - last.len();
    let mut util: &str = last;
    let mut modified = false;
    if let Some(u) = util.strip_prefix('!') {
        util = u;
        modified = true;
    }
    if let Some(u) = util.strip_suffix('!') {
        util = u;
        modified = true;
    }
    let negative = util.starts_with('-');
    let body = util.trim_start_matches('-');
    let Some(open) = body.find("-[") else { return };
    if crate::IN_MEMORY && token.len() > 4096 {
        facts.problems.push("oversized utility class skipped".into());
        return;
    }
    let utility = &body[..open];
    if !TRACKED.contains(&utility) {
        return;
    }
    let close = skip_group(body.as_bytes(), open + 1);
    if !body[..close].ends_with(']') {
        return;
    }
    let tail = &body[close..];
    if !tail.is_empty() {
        if !tail.starts_with('/') {
            return;
        }
        modified = true;
    }
    let mut raw = &body[open + 2..close - 1];
    for hint in ["length:", "color:"] {
        raw = raw.strip_prefix(hint).unwrap_or(raw);
    }
    if raw.is_empty() || raw.contains("var(") || raw.contains('$') || raw.starts_with("--") || benign(raw) || !fixed_value(raw) {
        return;
    }
    let prefix = format!("{}{}{utility}", &token[..variants_len], if negative { "-" } else { "" });
    facts.classes.push(ClassHit {
        prefix,
        utility: utility.to_string(),
        raw_value: raw.to_string(),
        full_class: token.to_string(),
        start,
        end: start + token.len(),
        patchable,
        modified: modified || negative,
    });
}

/// `open_start`/`open_end` mark tokens that touch a `${...}` and are partial.
fn class_list(text: &str, base: usize, patchable: bool, open_start: bool, open_end: bool, facts: &mut Facts) {
    let mut pos = 0;
    for piece in text.split_inclusive(|c: char| c.is_ascii_whitespace()) {
        let token = piece.trim_end();
        let at = pos;
        pos += piece.len();
        let partial = (open_start && at == 0) || (open_end && at + token.len() == text.len());
        if !token.is_empty() && !partial && !token.contains('{') {
            class_token(token, base + at, patchable, facts);
        }
    }
}

fn find_word<'a>(bare: &'a str, word: &'a str) -> impl Iterator<Item = usize> + 'a {
    bare.match_indices(word).map(|(i, _)| i).filter(move |&i| {
        i == 0 || {
            let c = bare.as_bytes()[i - 1];
            !(c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'$' | b'.'))
        }
    })
}

fn text_attribute(name: &str) -> bool {
    let name = name.strip_prefix("v-bind:").or_else(|| name.strip_prefix(':')).unwrap_or(name);
    matches!(name, "title" | "alt" | "placeholder" | "label" | "id" | "role")
        || name.starts_with("data-") || name.starts_with("aria-")
}

/// Only interpret attributes in an opening JSX tag. An ordinary JS
/// variable named className can hold a lookup key or other application data.
fn jsx_attributes(lx: &Lexed, facts: &mut Facts, ignored: &mut std::collections::HashSet<usize>) {
    let bare = &lx.bare;
    let name_char = |c: char| c.is_alphanumeric() || matches!(c, '_' | '$' | '-' | '.' | ':');
    for (at, _) in bare.match_indices('<') {
        let tag = &bare[at + 1..];
        let mut rest = tag.trim_start_matches(name_char);
        if rest.len() == tag.len() { continue; }
        let mut class = None;
        while rest.starts_with(char::is_whitespace) {
            rest = rest.trim_start();
            let name = &rest[..rest.len() - rest.trim_start_matches(name_char).len()];
            rest = &rest[name.len()..];
            if let Some(value) = rest.trim_start().strip_prefix('=') {
                rest = value.trim_start();
            } else if !name.is_empty() {
                continue; // Boolean attribute.
            } else if !rest.starts_with('{') {
                break;
            }
            let start = bare.len() - rest.len();
            let (a, b, end) = match rest.as_bytes().first() {
                Some(b'{') => {
                    let Some(close) = js::matching(bare, start) else { break };
                    (start + 1, close, close + 1)
                }
                Some(b'"' | b'\'') => {
                    let end = value::skip_string(bare.as_bytes(), start);
                    (start, end, end)
                }
                _ => break,
            };
            if matches!(name, "className" | "class") {
                class = Some((a, b));
            } else if text_attribute(name) {
                let value = bare[a..b].trim_start();
                if value.starts_with(['"', '\'', '`']) {
                    ignored.insert(b - value.len());
                }
            }
            rest = &bare[end..];
        }
        if let Some((a, b)) = class {
            if rest.starts_with('>') || rest.starts_with("/>") {
                class_expression(lx, a, b, 0, facts, 0);
            }
        }
    }
}

/// Follow only result positions. A condition, lookup key or argument of an
/// unknown function can contain a utility-shaped string without rendering it.
fn class_expression(lx: &Lexed, start: usize, end: usize, base: usize, facts: &mut Facts, depth: usize) {
    let raw = &lx.bare[start..end];
    let expr = raw.trim();
    if expr.is_empty() || depth > 8 { return; }
    let start = start + raw.len() - raw.trim_start().len();
    let end = start + expr.len();
    if let Ok(index) = lx.strings.binary_search_by_key(&(start + 1), |s| s.start) {
        let s = &lx.strings[index];
        if s.end + 1 == end {
            let mut cursor = s.start;
            for &(a, b) in &s.interps {
                class_list(&lx.code[cursor..a], base + cursor, true, cursor != s.start, true, facts);
                cursor = b.min(s.end);
            }
            class_list(&lx.code[cursor..s.end], base + cursor, true, cursor != s.start, false, facts);
            return;
        }
    }
    if let Some(open) = expr.find('(') {
        let callee = expr[..open].trim_end();
        if matches!(callee, "" | "clsx" | "cn" | "classnames" | "classNames" | "twMerge" | "twJoin" | "cva")
            && js::matching(&lx.bare, start + open) == Some(end - 1)
        {
            let mut at = start + open + 1;
            if callee.is_empty() {
                class_expression(lx, at, end - 1, base, facts, depth + 1);
            } else {
                for arg in css::split_top(&lx.bare[at..end - 1], b',') {
                    class_expression(lx, at, at + arg.len(), base, facts, depth + 1);
                    if callee == "cva" { break; } // Remaining arguments configure variants.
                    at += arg.len() + 1;
                }
            }
            return;
        }
    }
    match branches(expr.as_bytes()) {
        Some(Branches::Ternary(q, colon)) => {
            class_expression(lx, start + q + 1, start + colon, base, facts, depth + 1);
            class_expression(lx, start + colon + 1, end, base, facts, depth + 1);
        }
        Some(Branches::Logical(right)) => {
            class_expression(lx, start + right, end, base, facts, depth + 1);
        }
        None => {}
    }
}

const NEUTRAL: &[&str] = &["0", "0px", "auto", "none", "inherit", "initial", "unset", "transparent", "currentColor", ""];

/// Fixed values an object property can take: a literal, or the literal
/// branches of a ternary. Anything computed yields nothing.
fn literals(lx: &Lexed, mut start: usize, mut end: usize, out: &mut Vec<String>, depth: usize) {
    let code = &lx.code;
    let trimmed = code[start..end].trim();
    start += code[start..end].len() - code[start..end].trim_start().len();
    end = start + trimmed.len();
    if let Some(t) = trimmed.strip_suffix("as const") {
        end = start + t.trim_end().len();
    }
    let text = &code[start..end];
    if text.is_empty() || depth > 8 {
        return;
    }
    if text.starts_with('(') && js::matching(&lx.bare, start) == Some(end - 1) {
        literals(lx, start + 1, end - 1, out, depth + 1);
        return;
    }
    let first = text.as_bytes()[0];
    if matches!(first, b'\'' | b'"' | b'`') {
        if let Some(s) = lx.strings.iter().find(|s| s.start == start + 1) {
            if s.end + 1 == end && s.interps.is_empty() {
                out.push(code[s.start..s.end].trim().to_string());
                return;
            }
        }
    }
    if text.parse::<f64>().is_ok() {
        out.push(text.to_string());
        return;
    }
    if let Some(Branches::Ternary(q, colon)) = branches(&lx.bare.as_bytes()[start..end]) {
        literals(lx, start + q + 1, start + colon, out, depth + 1);
        literals(lx, start + colon + 1, end, out, depth + 1);
    }
}

enum Branches {
    Ternary(usize, usize),
    Logical(usize),
}

/// Locate top-level branches in the lexer-masked expression. A comma,
/// assignment or arrow can make these branches belong to a different result.
fn branches(bare: &[u8]) -> Option<Branches> {
    let (mut level, mut question, mut nested) = (0i32, None, 0);
    let mut result = None;
    for (i, c) in bare.iter().enumerate() {
        match c {
            b'(' | b'[' | b'{' => level += 1,
            b')' | b']' | b'}' => level -= 1,
            _ if level != 0 => {}
            b',' => return None,
            b'=' if bare.get(i + 1) != Some(&b'=')
                && (i == 0 || !matches!(bare[i - 1], b'=' | b'!' | b'<' | b'>')) => return None,
            _ if matches!(result, Some(Branches::Ternary(..))) => {}
            b'&' | b'|' | b'?' if question.is_none() && bare.get(i + 1) == Some(c) => {
                result = Some(Branches::Logical(i + 2));
            }
            b'?' if !matches!(bare.get(i + 1), Some(b'?' | b'.')) && (i == 0 || bare[i - 1] != b'?') => {
                if question.is_none() {
                    question = Some(i);
                } else {
                    nested += 1;
                }
            }
            b':' if question.is_some() => {
                if nested > 0 {
                    nested -= 1;
                } else {
                    result = Some(Branches::Ternary(question?, i));
                }
            }
            _ => {}
        }
    }
    result
}

/// `--name:` inside a string is a definition: inline CSS text, or a styled
/// template whose tag was renamed by a bundler.
fn embedded_definitions(text: &str, out: &mut Vec<String>) {
    for (at, _) in text.match_indices("--") {
        let before = text[..at].trim_end();
        if !before.is_empty() && !before.ends_with(['{', ';'])
            && !before.ends_with("style=\"") && !before.ends_with("style='") {
            continue;
        }
        let (name, rest) = css::identifier(&text[at..]);
        if name.len() > 2 && rest.trim_start_matches(css::whitespace).starts_with(':') {
            out.push(name.into_owned());
        }
    }
}

/// Reads an object literal used as a style, `open` being its `{`.
fn style_object(lx: &Lexed, open: usize, props: &mut Vec<(String, String)>, facts: &mut Facts) {
    let Some(close) = js::matching(&lx.bare, open) else { return };
    let bare = lx.bare.as_bytes();
    let (mut level, mut start, mut colon) = (0i32, open + 1, None);
    for (i, &byte) in bare.iter().enumerate().take(close + 1).skip(open + 1) {
        match byte {
            b'(' | b'[' | b'{' => level += 1,
            b')' | b']' => level -= 1,
            b'}' if i < close => level -= 1,
            b':' if level == 0 && colon.is_none() => colon = Some(i),
            b',' | b'}' if level == 0 || i == close => {
                if let Some(c) = colon {
                    let mut key = lx.code[start..c].trim();
                    key = key.trim_start_matches('[').trim_end_matches(']');
                    key = key.split(" as ").next().unwrap_or(key).trim().trim_matches(['\'', '"', '`']);
                    if key.starts_with("--") {
                        facts.runtime_defs.push(key.to_string());
                    } else if !key.is_empty() {
                        let mut vals = Vec::new();
                        literals(lx, c + 1, i, &mut vals, 0);
                        for v in vals {
                            if !NEUTRAL.contains(&v.as_str()) {
                                props.push((key.to_string(), v));
                            }
                        }
                    }
                }
                start = i + 1;
                colon = None;
            }
            _ => {}
        }
    }
}

/// Style objects at expression boundaries, including conditional branches
/// and Vue arrays. Skip function calls and the contents of each object.
fn style_expression(lx: &Lexed, mut i: usize, end: usize, facts: &mut Facts) -> Vec<(String, String)> {
    let mut props = Vec::new();
    let mut operand = true;
    let bytes = lx.bare.as_bytes();
    while i < end {
        match bytes[i] {
            b'{' | b'(' | b'[' if !operand || bytes[i] == b'{' => {
                let Some(close) = js::matching(&lx.bare, i) else { break };
                if close >= end { break; }
                if operand {
                    style_object(lx, i, &mut props, facts);
                }
                i = close;
                operand = false;
            }
            c if !c.is_ascii_whitespace() => operand = matches!(c, b'(' | b'[' | b'?' | b':' | b',' | b'&' | b'|'),
            _ => {}
        }
        i += 1;
    }
    props
}

fn is_css_tag(tag: &str) -> bool {
    let mut parts = tag.split('.');
    let first = parts.next().unwrap_or("");
    let last = tag.rsplit('.').next().unwrap_or("");
    first == "styled" || matches!(last, "css" | "createGlobalStyle" | "keyframes" | "injectGlobal")
}

/// Replaces `${...}` with placeholders of the same length. An interpolation
/// standing as its own statement (a mixin) is blanked instead.
fn mask_interps(src: &str, s: &js::Str) -> (String, Vec<(usize, usize)>) {
    let mut body = src.as_bytes()[s.start..s.end].to_vec();
    let mut dynamic = Vec::new();
    for &(a, b) in &s.interps {
        let b = b.min(s.end);
        let before = src[s.start..a].trim_end_matches([' ', '\t']);
        let after = src[b..s.end].trim_start_matches([' ', '\t', '\r']);
        let alone = (before.is_empty() || before.ends_with(['\n', ';', '{', '}']))
            && (after.is_empty() || after.starts_with(['\n', ';', '}']));
        let fill = if alone { b' ' } else { b'_' };
        for c in &mut body[a - s.start..b - s.start] {
            if *c != b'\n' {
                *c = fill;
            }
        }
        dynamic.push((a, b));
    }
    (String::from_utf8_lossy(&body).into_owned(), dynamic)
}

fn add_parsed(mut parsed: css::Parsed, dialect: Dialect, scoped: bool, page_only: bool, conditional: bool, dynamic: Vec<(usize, usize)>, facts: &mut Facts) {
    if conditional {
        for import in &mut parsed.imports {
            import.conditional = true;
        }
    }
    facts.imports.extend(parsed.imports);
    facts.def_prefixes.extend(parsed.dynamic_defs);
    facts.problems.extend(parsed.problems);
    for (at, list) in &parsed.applies {
        class_list(list, *at, true, false, false, facts);
    }
    if !parsed.blocks.is_empty() {
        facts.sheets.push(Sheet { blocks: parsed.blocks, dialect, scoped, page_only, conditional, dynamic });
    }
}

fn text_assignment(before: &str) -> bool {
    let Some(left) = before.strip_suffix('=') else { return false };
    let left = left.trim_end_matches('+').trim_end();
    let prefix = left.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    prefix.trim_end().ends_with('.') && matches!(&left[prefix.len()..],
        "textContent" | "innerText" | "outerText" | "nodeValue" | "title" | "alt" | "placeholder")
}

/// Scans script code. `base` is where `src` starts in the file.
fn scan_script(src: &str, base: usize, facts: &mut Facts) {
    let lx = js::lex(src);
    let mut local = Facts::default();
    let mut ignored = crate::runtime::writes(&lx, base, &mut local.palette_writes);
    jsx_attributes(&lx, &mut local, &mut ignored);

    let mut groups = Vec::new();
    let mut scanned = 0;
    for s in &lx.strings {
        let text = &lx.code[s.start..s.end];
        let quote_at = s.start - 1;
        let before = lx.bare[..quote_at].trim_end();
        if s.quote == b'`' {
            let tag = js::template_tag(&lx.bare, quote_at);
            if is_css_tag(&tag) {
                let (body, dynamic) = mask_interps(src, s);
                collect_var_refs(&css::mask_comments(text, true), s.start, &mut local);
                let parsed = css::parse(&body, Dialect::Scss, true, s.start);
                add_parsed(parsed, Dialect::Css, true, false, false, dynamic, &mut local);
                continue;
            }
        }
        if ignored.contains(&quote_at) { continue; }
        let masked;
        let text = if text.contains("/*") {
            masked = css::mask_comments(text, false);
            &masked
        } else { text };
        if !text_assignment(before) {
            collect_var_refs(text, s.start, &mut local);
        }
        // Even textContent can install overrides on a dynamically created style element.
        embedded_definitions(text, &mut local.runtime_defs);
        if let Some(after_dashes) = text.strip_prefix("--") {
            let len = after_dashes.find(|c| !name_char(c)).map_or(text.len(), |p| p + 2);
            let after = lx.bare[(s.end + 1).min(lx.bare.len())..].trim_start();
            let callee = before.strip_suffix('(').map(str::trim_end).unwrap_or("");
            let read = callee.ends_with(".getPropertyValue") || callee.ends_with(".removeProperty");
            let setter = callee.ends_with(".setProperty") && after.starts_with(',');
            // A comma can separate arguments, array elements or object entries.
            // Track the enclosing group once across all candidate strings.
            for (i, c) in lx.bare.as_bytes()[scanned..quote_at].iter().enumerate() {
                match c {
                    b'[' | b'{' | b'(' => groups.push((scanned + i, *c)),
                    b']' | b'}' | b')' => { groups.pop(); }
                    _ => {}
                }
            }
            scanned = quote_at;
            let bracket = groups.last().filter(|(_, c)| *c == b'[')
                .map(|(at, _)| lx.bare[..*at].trim_end());
            let key = before.ends_with('[') && bracket.is_some_and(|left| left.ends_with(['{', ',']))
                && (after.starts_with("]:") || after.starts_with("as string]:"));
            let defines = setter || key || (after.starts_with(':') && before.ends_with(['{', ',']));
            let listed = bracket.is_some_and(|left| left.is_empty() || left.ends_with(['=', ':', '(', '[', ',']))
                && before.ends_with(['[', ',']) && after.starts_with([']', ',']);
            let name = &text[..len];
            if len == text.len() && is_custom_name(text) {
                if defines || read || listed {
                    local.used_names.push(name.to_string());
                }
                if defines {
                    local.palette_writes.push(crate::runtime::Write::exact(name));
                } else if listed {
                    local.mentioned.push(name.to_string());
                }
            } else if interpolation_at(&text[len..]) && len > 2 {
                if defines {
                    local.def_prefixes.push(name.to_string());
                } else if read || listed {
                    local.used_prefixes.push(name.to_string());
                }
            }
        }
    }

    for i in find_word(&lx.bare, "style") {
        let rest = lx.bare[i + 5..].trim_start();
        let Some(rest) = rest.strip_prefix('=').map(str::trim_start) else { continue };
        if !rest.starts_with('{') { continue; }
        let open = lx.bare.len() - rest.len();
        if let Some(end) = js::matching(&lx.bare, open) {
            let props = style_expression(&lx, open + 1, end, &mut local);
            if !props.is_empty() {
                local.inline.push(Inline { kind: "jsx", offset: i, props });
            }
        }
    }
    merge(local, base, facts);
}

/// Moves facts found in a slice starting at `base` into file coordinates.
fn merge(mut local: Facts, base: usize, facts: &mut Facts) {
    for r in &mut local.var_refs {
        r.offset += base;
    }
    for c in &mut local.classes {
        c.start += base;
        c.end += base;
    }
    for i in &mut local.inline {
        i.offset += base;
    }
    for sheet in &mut local.sheets {
        for block in &mut sheet.blocks {
            for d in &mut block.decls {
                d.prop_start += base;
                d.value_start += base;
            }
        }
        for d in &mut sheet.dynamic {
            d.0 += base;
            d.1 += base;
        }
    }
    facts.sheets.append(&mut local.sheets);
    facts.imports.append(&mut local.imports);
    facts.inline.append(&mut local.inline);
    facts.classes.append(&mut local.classes);
    facts.var_refs.append(&mut local.var_refs);
    facts.runtime_defs.append(&mut local.runtime_defs);
    facts.palette_writes.append(&mut local.palette_writes);
    facts.def_prefixes.append(&mut local.def_prefixes);
    facts.used_names.append(&mut local.used_names);
    facts.mentioned.append(&mut local.mentioned);
    facts.used_prefixes.append(&mut local.used_prefixes);
    facts.problems.append(&mut local.problems);
}

struct Attr<'a> {
    name: String,
    value: &'a str,
    offset: usize,
}

fn mask_html_comments(src: &str) -> String {
    let mut out = src.as_bytes().to_vec();
    let mut from = 0;
    while let Some(p) = src[from..].find("<!--") {
        let start = from + p;
        let end = src[start + 4..].find("-->").map_or(src.len(), |e| start + 4 + e + 3);
        for c in &mut out[start..end] {
            if *c != b'\n' {
                *c = b' ';
            }
        }
        from = end;
    }
    String::from_utf8(out).unwrap_or_else(|_| src.to_string())
}

/// Parses attributes from `i` to the end of the tag.
fn attributes(src: &str, mut i: usize) -> (Vec<Attr<'_>>, usize) {
    let b = src.as_bytes();
    let mut out = Vec::new();
    while i < b.len() {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') {
            i += 1;
        }
        if i >= b.len() || b[i] == b'>' {
            return (out, (i + 1).min(b.len()));
        }
        let start = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && !matches!(b[i], b'=' | b'>' | b'/') {
            if b[i] == b'{' {
                i = skip_group(b, i);
            } else {
                i += 1;
            }
        }
        if i == start {
            i += 1;
            continue;
        }
        let raw = &src[start..i];
        // Custom property names are case-sensitive even in style directives.
        let name = if raw.starts_with("style:--") || raw.starts_with("--") {
            raw.to_string()
        } else {
            raw.to_ascii_lowercase()
        };
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let (mut vs, mut ve) = (i, i);
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            match b.get(i) {
                Some(q @ (b'"' | b'\'')) => {
                    vs = i + 1;
                    ve = src[vs..].find(*q as char).map_or(b.len(), |p| vs + p);
                    i = (ve + 1).min(b.len());
                }
                Some(b'{') => {
                    vs = i;
                    ve = skip_group(b, i);
                    i = ve;
                }
                _ => {
                    vs = i;
                    while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'>' {
                        i += 1;
                    }
                    ve = i;
                }
            }
        }
        out.push(Attr { name, value: &src[vs..ve], offset: vs });
    }
    (out, b.len())
}

fn inline_css(text: &str, facts: &mut Facts) -> Vec<(String, String)> {
    css::split_top(text, b';')
        .into_iter()
        .filter_map(|decl| {
            let parts = css::split_top(decl, b':');
            let v = decl.get(parts[0].len() + 1..)?.trim();
            let k = css::property(parts[0], &mut facts.problems)?;
            if k.starts_with("--") {
                facts.runtime_defs.push(k);
                return None;
            }
            (!k.is_empty() && !NEUTRAL.contains(&v) && !v.to_ascii_lowercase().contains("var(") && !v.contains('{') && !v.contains("<%")).then(|| (k, v.to_string()))
        })
        .collect()
}

fn scan_markup(src: &str, ext: &str, facts: &mut Facts) {
    let masked = mask_html_comments(src);
    let b = masked.as_bytes();
    let page = matches!(ext, "html" | "htm");
    let mut i = 0;
    let mut expression_end = 0;
    if ext == "astro" && masked.starts_with("---") {
        if let Some(end) = masked[3..].find("\n---") {
            scan_script(&src[3..3 + end], 3, facts);
            i = 3 + end + 4;
        }
    }
    while i < b.len() {
        // Read Astro expressions separately, without scanning script/style
        // bodies a second time (which would revive commented references).
        if ext == "astro" && i >= expression_end && b[i] == b'{' {
            expression_end = skip_group(b, i);
            let expr = &masked[i..expression_end];
            if expr.as_bytes().windows(4).any(|w| w.eq_ignore_ascii_case(b"var(")) {
                let lx = js::lex(expr);
                for s in &lx.strings {
                    collect_var_refs(&lx.code[s.start..s.end], i + s.start, facts);
                }
            }
        }
        if b[i] != b'<' || !b.get(i + 1).is_some_and(u8::is_ascii_alphabetic) {
            i += 1;
            continue;
        }
        let tag_start = i;
        i += 1;
        while i < b.len() && (b[i].is_ascii_alphanumeric() || matches!(b[i], b'-' | b':' | b'.' | b'_')) {
            i += 1;
        }
        let tag = masked[tag_start + 1..i].to_ascii_lowercase();
        let (attrs, after) = attributes(&masked, i);
        i = after;
        let has = |n: &str| attrs.iter().any(|a| a.name == n);
        if tag == "style" || tag == "script" {
            let close = format!("</{tag}");
            let end = masked.as_bytes()[i..]
                .windows(close.len())
                .position(|w| w.eq_ignore_ascii_case(close.as_bytes()))
                .map_or(b.len(), |p| i + p);
            let lang = attrs.iter().find(|a| a.name == "lang").map_or("", |a| a.value);
            if tag == "style" {
                let dialect = match lang {
                    "scss" => Dialect::Scss,
                    "less" => Dialect::Less,
                    "sass" => Dialect::Sass,
                    _ => Dialect::Css,
                };
                let scoped = has("scoped") || has("module") || ext == "svelte" || (ext == "astro" && !has("is:global"));
                let conditional = attrs.iter().any(|a| a.name == "media" && css::conditional_media(a.value));
                collect_var_refs(&css::mask_comments(&src[i..end], dialect != Dialect::Css), i, facts);
                let parsed = css::parse(&src[i..end], dialect, false, i);
                add_parsed(parsed, dialect, scoped, page, conditional, Vec::new(), facts);
            } else {
                let kind = attrs.iter().find(|a| a.name == "type").map_or("", |a| a.value);
                if !kind.contains("json") && !kind.contains("template") {
                    scan_script(&src[i..end], i, facts);
                }
            }
            i = end;
            continue;
        }
        for a in &attrs {
            if text_attribute(&a.name) { continue; }
            let expression = a.value.starts_with('{') || a.name.starts_with(':') || a.name.starts_with("v-bind:");
            let masked_value;
            let text = if a.value.contains("/*") {
                masked_value = css::mask_comments(a.value, false);
                masked_value.as_str()
            } else {
                a.value
            };
            if expression && text.as_bytes().windows(4).any(|w| w.eq_ignore_ascii_case(b"var(")) {
                let lx = js::lex(a.value);
                for s in &lx.strings {
                    collect_var_refs(&text[s.start..s.end], a.offset + s.start, facts);
                }
            } else {
                collect_var_refs(text, a.offset, facts);
            }
            match a.name.as_str() {
                "style" if !a.value.starts_with('{') => {
                    let props = inline_css(text, facts);
                    if !props.is_empty() {
                        facts.inline.push(Inline { kind: "html", offset: tag_start, props });
                    }
                }
                ":style" | "v-bind:style" | "style" => {
                    // `{ ... }` object bindings.
                    let skip = usize::from(a.name == "style");
                    let text = a.value.get(skip..a.value.len().saturating_sub(skip)).unwrap_or("").trim();
                    let lx = js::lex(text);
                    let props = style_expression(&lx, 0, text.len(), facts);
                    if !props.is_empty() {
                        facts.inline.push(Inline { kind: "vue", offset: tag_start, props });
                    }
                }
                "class" if !a.value.starts_with('{') => class_list(a.value, a.offset, true, false, false, facts),
                "class" | ":class" | "v-bind:class" => {
                    let lx = js::lex(a.value);
                    let skip = usize::from(a.name == "class" && a.value.ends_with('}'));
                    class_expression(&lx, skip, a.value.len() - skip, a.offset, facts, 0);
                }
                n if n.starts_with("style:") => {
                    let prop = n[6..].split('|').next().unwrap_or("").to_string();
                    if prop.starts_with("--") {
                        facts.runtime_defs.push(prop);
                    } else {
                        let mut values = Vec::new();
                        if let Some(expr) = a.value.strip_prefix('{').and_then(|v| v.strip_suffix('}')) {
                            literals(&js::lex(expr), 0, expr.len(), &mut values, 0);
                        } else if !a.value.contains('{') {
                            values.push(a.value.to_string());
                        }
                        let props: Vec<_> = values.into_iter().filter(|v| !NEUTRAL.contains(&v.as_str()))
                            .map(|v| (prop.clone(), v)).collect();
                        if !props.is_empty() {
                            facts.inline.push(Inline { kind: "svelte", offset: tag_start, props });
                        }
                    }
                }
                n if is_custom_name(n) => facts.runtime_defs.push(n.to_string()),
                _ => {}
            }
        }
    }
}

pub fn scan(rel: String, package: String, source: String) -> FileScan {
    let lower = rel.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("").to_string();
    let mut facts = Facts::default();
    let dialect = match ext.as_str() {
        "css" => Some(Dialect::Css),
        "scss" => Some(Dialect::Scss),
        "less" => Some(Dialect::Less),
        "sass" => Some(Dialect::Sass),
        _ => None,
    };
    if let Some(d) = dialect {
        collect_var_refs(&css::mask_comments(&source, d != Dialect::Css), 0, &mut facts);
        let parsed = css::parse(&source, d, false, 0);
        add_parsed(parsed, d, lower.contains(".module."), false, false, Vec::new(), &mut facts);
    } else if matches!(ext.as_str(), "html" | "htm" | "vue" | "svelte" | "astro") {
        scan_markup(&source, &ext, &mut facts);
    } else {
        scan_script(&source, 0, &mut facts);
    }
    // The same var() can be seen by two passes.
    facts.var_refs.sort_by_key(|r| r.offset);
    facts.var_refs.dedup_by_key(|r| r.offset);
    let lines = LineIndex::new(&source);
    FileScan { rel, package, lines, is_style: dialect.is_some(), source, facts }
}

/// Also used by rules that compare a utility's value with tokens.
pub fn color_of(raw: &str) -> Option<color::Rgba> {
    color::parse(&raw.replace('_', " "))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_strings_do_not_supply_classes_or_custom_properties() {
        let source = r#"const className = 'bg-[#f00]';
            const flag = true ? '--choose' : '--other';
            const key = map['--lookup'];
            log(1, '--arg', 2);
            const list = ['--m', '--mx'];
            const node = <div className={flag ? 'bg-[#f00]' : 'off'} />;"#;
        let facts = scan("view.tsx".into(), String::new(), source.into()).facts;
        assert_eq!(facts.classes.len(), 1);
        assert_eq!(facts.classes[0].start, source.rfind("bg-[#f00]").unwrap());
        assert!(facts.classes[0].patchable);
        assert!(facts.palette_writes.is_empty());
        assert_eq!(facts.mentioned, ["--m", "--mx"]);
        assert_eq!(facts.used_names, ["--m", "--mx"]);
    }
}
