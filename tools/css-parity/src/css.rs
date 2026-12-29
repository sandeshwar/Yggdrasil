//! Parser for CSS, SCSS, Less and indented Sass, plus selector classification.

use crate::value::{skip_group, skip_string};
use std::borrow::Cow;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    Css,
    Scss,
    Less,
    Sass,
}

impl Dialect {
    pub fn is_preprocessor(self) -> bool {
        self != Dialect::Css
    }
}

#[derive(Debug, Clone)]
pub struct Decl {
    pub prop: String,
    pub prop_lower: String,
    pub value: String,
    pub important: bool,
    pub prop_start: usize,
    pub value_start: usize,
}

#[derive(Debug, Clone, Default)]
pub struct Block {
    /// Fully resolved selectors (`&` and nesting expanded).
    pub selectors: Vec<String>,
    pub at_rules: Vec<String>,
    pub decls: Vec<Decl>,
}

impl Block {
    pub fn label(&self) -> String {
        if self.selectors.is_empty() {
            self.at_rules.last().cloned().unwrap_or_default()
        } else {
            self.selectors.join(", ")
        }
    }
}

#[derive(Debug)]
pub struct Import {
    pub path: String,
    pub conditional: bool,
}

#[derive(Debug, Default)]
pub struct Parsed {
    pub blocks: Vec<Block>,
    pub imports: Vec<Import>,
    /// `@apply` class lists with their byte offset.
    pub applies: Vec<(usize, String)>,
    /// Custom property name prefixes built by interpolation (`--c-#{$n}`).
    pub dynamic_defs: Vec<String>,
    pub problems: Vec<String>,
}

/// Blanks comments (and a leading BOM) while keeping every byte offset.
pub fn mask_comments(source: &str, line_comments: bool) -> String {
    let mut out = source.as_bytes().to_vec();
    let b = source.as_bytes();
    let blank = |out: &mut Vec<u8>, from: usize, to: usize| {
        for c in &mut out[from..to] {
            if *c != b'\n' && *c != b'\r' {
                *c = b' ';
            }
        }
    };
    if source.starts_with('\u{feff}') {
        blank(&mut out, 0, 3);
    }
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'"' | b'\'' => {
                // CSS strings end at a newline; a stray quote must not eat the file.
                let end = skip_string(b, i);
                let nl = b[i..end].iter().position(|c| *c == b'\n');
                match nl {
                    Some(p) if p > 0 && b[i + p - 1] != b'\\' => i += 1,
                    _ => i = end,
                }
            }
            b'\\' => i += 2,
            b'u' | b'U' if b[i..].len() > 4 && b[i..i + 4].eq_ignore_ascii_case(b"url(") => {
                i = skip_group(b, i + 3);
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                let end = source[i + 2..].find("*/").map_or(b.len(), |p| i + 2 + p + 2);
                blank(&mut out, i, end);
                i = end;
            }
            b'/' if line_comments && b.get(i + 1) == Some(&b'/') && (i == 0 || b[i - 1] != b':') => {
                let end = source[i..].find('\n').map_or(b.len(), |p| i + p);
                blank(&mut out, i, end);
                i = end;
            }
            _ => i += 1,
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| source.to_string())
}

pub fn split_top(s: &str, sep: u8) -> Vec<&str> {
    let b = s.as_bytes();
    let (mut out, mut start, mut i) = (Vec::new(), 0, 0);
    while i < b.len() {
        match b[i] {
            b'"' | b'\'' => i = skip_string(b, i),
            b'(' | b'[' | b'{' => i = skip_group(b, i),
            b'\\' => i += 2,
            c if c == sep => {
                out.push(&s[start..i]);
                i += 1;
                start = i;
            }
            _ => i += 1,
        }
    }
    out.push(&s[start.min(s.len())..]);
    out
}

fn collapse(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn whitespace(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c')
}

pub fn name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '-' | '_') || !c.is_ascii()
}

/// A hex escape consumes up to six digits and one optional CSS whitespace
/// character. CRLF counts as one character before newline normalization.
fn escape(s: &str) -> Option<(char, &str)> {
    let digits = s.bytes().take(6).take_while(u8::is_ascii_hexdigit).count();
    if digits == 0 {
        let c = s.chars().next()?;
        return (!matches!(c, '\r' | '\n' | '\x0c')).then_some((c, &s[c.len_utf8()..]));
    }
    let code = u32::from_str_radix(&s[..digits], 16).ok()?;
    let rest = &s[digits..];
    let rest = rest.strip_prefix("\r\n").or_else(|| rest.strip_prefix(whitespace)).unwrap_or(rest);
    Some((char::from_u32(code).filter(|&c| c != '\0').unwrap_or(char::REPLACEMENT_CHARACTER), rest))
}

/// Decode only the identifier, never the source buffer. The suffix still
/// points into the original text so callers can advance by the raw byte count.
pub fn identifier(s: &str) -> (Cow<'_, str>, &str) {
    let mut rest = s.trim_start_matches(name_char);
    let mut name = Cow::Borrowed(&s[..s.len() - rest.len()]);
    while let Some(after) = rest.strip_prefix('\\') {
        let Some((c, tail)) = escape(after) else { break };
        name.to_mut().push(c);
        rest = tail.trim_start_matches(name_char);
        name.to_mut().push_str(&tail[..tail.len() - rest.len()]);
    }
    (name, rest)
}

pub fn custom_name(raw: &str) -> Option<Cow<'_, str>> {
    let (name, rest) = identifier(raw.trim_start_matches(whitespace));
    (name.starts_with("--") && name.len() > 2 && rest.trim_start_matches(whitespace).is_empty())
        .then_some(name)
}

pub fn property(raw: &str, problems: &mut Vec<String>) -> Option<String> {
    let raw = raw.trim_start_matches(whitespace);
    if raw.starts_with("--") || raw.starts_with('\\') || raw.starts_with("-\\") {
        let (name, rest) = identifier(raw);
        if rest.trim_start_matches(whitespace).is_empty() {
            return Some(name.into_owned());
        }
        if raw.contains('\\') {
            problems.push("could not resolve an escaped CSS property".into());
        }
        return None;
    }
    Some(raw.trim_end_matches(whitespace).to_string())
}

pub fn conditional_media(media: &str) -> bool {
    let media = media.trim_matches(whitespace);
    !media.is_empty() && !media.eq_ignore_ascii_case("all")
}

// A layer changes cascade order, but only supports() and media conditions
// restrict when an otherwise valid import loads.
fn conditional_import(tail: &str) -> bool {
    let tail = tail.trim_start_matches(whitespace);
    let (keyword, rest) = identifier(tail);
    if !keyword.eq_ignore_ascii_case("layer") {
        return conditional_media(tail);
    }
    if rest.starts_with('(') {
        let end = skip_group(rest.as_bytes(), 0);
        return !rest[..end].ends_with(')') || conditional_media(&rest[end..]);
    }
    conditional_media(rest)
}

/// Only static local CSS dependencies. Keep conditional imports for both
/// coverage checks and possible overrides.
fn local_import(statement: &str) -> Option<Import> {
    let (keyword, rest) = identifier(statement.strip_prefix('@')?);
    if !keyword.eq_ignore_ascii_case("import") {
        return None;
    }
    let mut raw = rest.trim_start_matches(whitespace);
    let tail;
    if raw.starts_with(['"', '\'']) {
        let end = skip_string(raw.as_bytes(), 0);
        tail = &raw[end..];
        raw = &raw[..end];
    } else {
        let (function, rest) = identifier(raw);
        if !function.eq_ignore_ascii_case("url") || !rest.starts_with('(') {
            return None;
        }
        let end = skip_group(rest.as_bytes(), 0);
        tail = &rest[end..];
        raw = rest[1..end].strip_suffix(')')?.trim_matches(whitespace);
    }
    let quoted = raw.starts_with(['"', '\'']);
    if quoted {
        let end = skip_string(raw.as_bytes(), 0);
        raw = raw[1..end].strip_suffix(&raw[..1])?;
    }
    let mut url = String::new();
    while let Some((part, tail)) = raw.split_once('\\') {
        url.push_str(part);
        if quoted && tail.starts_with(['\r', '\n', '\x0c']) {
            raw = tail.strip_prefix("\r\n").unwrap_or(&tail[1..]);
            continue;
        }
        let (c, rest) = escape(tail)?;
        url.push(c);
        raw = rest;
    }
    url.push_str(raw);
    let path = url.split(['?', '#']).next()?.trim();
    if path.starts_with("//") || path.split('/').next()?.contains(':') {
        return None;
    }
    path.rsplit_once('.')?.1.eq_ignore_ascii_case("css").then(|| Import {
        path: path.to_string(),
        conditional: conditional_import(tail),
    })
}

fn resolve(parents: &[String], header: &str, problems: &mut Vec<String>) -> Option<Vec<String>> {
    const MAX_COMBINATIONS: usize = 64;
    let parts: Vec<String> = split_top(header, b',')
        .iter()
        .map(|p| collapse(p))
        .filter(|p| !p.is_empty())
        .collect();
    if parents.is_empty() {
        return Some(parts);
    }
    let mut out = Vec::new();
    for p in parents {
        for c in &parts {
            if out.len() == MAX_COMBINATIONS {
                problems.push(format!("nested selector limit reached; combinations beyond {MAX_COMBINATIONS} omitted"));
                return Some(out);
            }
            // Repeated & in nested selectors can grow exponentially. Check
            // the expanded size before allocating the replacement.
            if crate::IN_MEMORY && p.len() * c.matches('&').count().max(1) + c.len() > 4096 {
                return None;
            }
            out.push(if c.contains('&') { c.replace('&', p) } else { format!("{p} {c}") });
        }
    }
    Some(out)
}

fn valid_prop(p: &str) -> bool {
    if p.starts_with("--") {
        return p.len() > 2;
    }
    let p = p.strip_prefix('$').unwrap_or(p);
    let p = p.strip_prefix(['*', '_']).unwrap_or(p);
    let p = p.strip_prefix('-').unwrap_or(p);
    p.starts_with(|c: char| c.is_ascii_alphabetic())
        && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Removes a trailing `!flag`, returning true when it was present.
fn strip_flag(value: &mut String, flag: &str) -> bool {
    let t = value.trim_end();
    let Some(pos) = t.rfind('!') else { return false };
    if !t[pos + 1..].trim().eq_ignore_ascii_case(flag) {
        return false;
    }
    let keep = t[..pos].trim_end().len();
    value.truncate(keep);
    true
}

struct Frame {
    block: Block,
    /// SCSS nested properties: `font: { family: x }`.
    prop_prefix: Option<String>,
}

struct Builder<'a> {
    text: &'a str,
    out: Parsed,
    stack: Vec<Frame>,
    expanded: usize,
}

impl Builder<'_> {
    fn open(&mut self, header: &str, dialect: Dialect) -> bool {
        if crate::IN_MEMORY && (self.stack.len() >= 64 || header.trim().len() > 4096) {
            return false;
        }
        let header = header.trim_start_matches(whitespace);
        let registration = header.strip_prefix('@').map(identifier)
            .filter(|(rule, name)| rule.eq_ignore_ascii_case("property") && name.starts_with(whitespace));
        let header = if let Some((_, name)) = registration {
            match property(name, &mut self.out.problems) {
                Some(name) => format!("@property {name}"),
                None => "@property".to_string(),
            }
        } else {
            collapse(header)
        };
        let parent = self.stack.last();
        let mut block = Block {
            selectors: parent.map(|f| f.block.selectors.clone()).unwrap_or_default(),
            at_rules: parent.map(|f| f.block.at_rules.clone()).unwrap_or_default(),
            decls: Vec::new(),
        };
        let mut prop_prefix = None;
        let nested_prop = dialect.is_preprocessor()
            && header.split_once(':').is_some_and(|(k, rest)| {
                !k.is_empty()
                    && k.bytes().all(|c| c.is_ascii_lowercase() || c == b'-')
                    && (rest.is_empty() || rest.starts_with(' '))
            });
        if nested_prop {
            prop_prefix = header.split_once(':').map(|(k, _)| k.to_string());
        } else if header.starts_with('@') {
            // These start a fresh context: their declarations belong to no selector.
            if ["@font-face", "@property", "@theme", "@page", "@counter-style"]
                .iter()
                .any(|p| header.starts_with(p))
            {
                block.selectors.clear();
            }
            block.at_rules.push(header);
        } else {
            let Some(selectors) = resolve(&block.selectors, &header, &mut self.out.problems) else { return false };
            block.selectors = selectors;
        }
        if crate::IN_MEMORY {
            let size: usize = block.selectors.iter().chain(&block.at_rules).map(|s| s.len() + 16).sum();
            self.expanded += size;
            if size > 16 * 1024 || self.expanded > 4 * 1024 * 1024 {
                return false;
            }
        }
        self.stack.push(Frame { block, prop_prefix });
        true
    }

    fn close(&mut self) {
        if let Some(f) = self.stack.pop() {
            if !f.block.decls.is_empty() {
                self.out.blocks.push(f.block);
            }
        }
    }

    fn statement(&mut self, start: usize, end: usize) {
        let text = self.text;
        let raw = &text[start..end];
        let lead = raw.len() - raw.trim_start_matches(whitespace).len();
        let trimmed = raw.trim_matches(whitespace);
        if trimmed.is_empty() {
            return;
        }
        if self.stack.is_empty() && self.out.blocks.is_empty() {
            if let Some(import) = local_import(trimmed) {
                self.out.imports.push(import);
            }
        }
        if let Some(rest) = trimmed.strip_prefix("@apply ") {
            self.out.applies.push((start + lead + 7, rest.to_string()));
            return;
        }
        if trimmed.starts_with('@') || trimmed.starts_with('+') {
            return;
        }
        let parts = split_top(trimmed, b':');
        if parts.len() < 2 {
            return;
        }
        let prop_raw = parts[0];
        if let Some(cut) = prop_raw.find("#{").or_else(|| prop_raw.find("@{")) {
            let (prefix, _) = identifier(&prop_raw[..cut]);
            if prefix.starts_with("--") {
                self.out.dynamic_defs.push(prefix.into_owned());
            }
            return;
        }
        let Some(mut prop) = property(prop_raw, &mut self.out.problems) else { return };
        let prefix = self.stack.last().and_then(|f| f.prop_prefix.clone());
        if let Some(p) = prefix {
            prop = format!("{p}-{prop}");
        }
        if !valid_prop(&prop) {
            return;
        }
        let after = &trimmed[prop_raw.len() + 1..];
        let value_start = start + lead + prop_raw.len() + 1 + (after.len() - after.trim_start().len());
        let mut value = after.trim().to_string();
        let mut important = false;
        loop {
            if strip_flag(&mut value, "important") {
                important = true;
            } else if !(strip_flag(&mut value, "default") || strip_flag(&mut value, "global")) {
                break;
            }
        }
        if crate::IN_MEMORY && (prop.len() > 1024 || value.len() > 8192) {
            self.out.problems.push("oversized CSS declaration skipped".into());
            return;
        }
        if let Some(frame) = self.stack.last_mut() {
            frame.block.decls.push(Decl {
                prop_lower: if prop.starts_with("--") { prop.clone() } else { prop.to_ascii_lowercase() },
                prop,
                value,
                important,
                prop_start: start + lead,
                value_start,
            });
        }
    }
}

/// `bare` treats declarations outside any braces as a block (CSS-in-JS).
/// All offsets in the result have `base` added.
pub fn parse(src: &str, dialect: Dialect, bare: bool, base: usize) -> Parsed {
    let mut parsed = match dialect {
        Dialect::Sass => parse_indented(src),
        _ => parse_braced(src, dialect, bare),
    };
    for block in &mut parsed.blocks {
        for d in &mut block.decls {
            d.prop_start += base;
            d.value_start += base;
        }
    }
    for a in &mut parsed.applies {
        a.0 += base;
    }
    parsed
}

fn parse_braced(src: &str, dialect: Dialect, bare: bool) -> Parsed {
    let masked = mask_comments(src, matches!(dialect, Dialect::Scss | Dialect::Less));
    let b = masked.as_bytes();
    let mut bld = Builder { text: &masked, out: Parsed::default(), stack: Vec::new(), expanded: 0 };
    if bare {
        bld.stack.push(Frame { block: Block::default(), prop_prefix: None });
    }
    let floor = bld.stack.len();
    let (mut i, mut start, mut paren) = (0, 0, 0usize);
    while i < b.len() {
        match b[i] {
            b'"' | b'\'' => {
                let end = skip_string(b, i);
                let nl = b[i..end].iter().position(|c| *c == b'\n');
                match nl {
                    Some(p) if p > 0 && b[i + p - 1] != b'\\' => i += 1,
                    _ => i = end,
                }
                continue;
            }
            b'\\' => {
                i += 2;
                continue;
            }
            b'#' | b'@' if dialect.is_preprocessor() && b.get(i + 1) == Some(&b'{') => {
                i = skip_group(b, i + 1);
                continue;
            }
            b'(' => paren += 1,
            b')' => paren = paren.saturating_sub(1),
            b'{' if paren == 0 => {
                if !bld.open(&masked[start..i], dialect) {
                    bld.out.problems.push("CSS selector or nesting limit reached".into());
                    break;
                }
                start = i + 1;
            }
            b';' if paren == 0 => {
                bld.statement(start, i);
                start = i + 1;
            }
            b'}' => {
                // A brace inside unclosed parentheses means the input is broken;
                // recover here rather than losing the rest of the file.
                paren = 0;
                bld.statement(start, i);
                if bld.stack.len() > floor {
                    bld.close();
                } else {
                    bld.out.problems.push("unmatched '}'".into());
                }
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    bld.statement(start.min(b.len()), b.len());
    if bld.stack.len() > floor {
        bld.out.problems.push("unclosed '{'".into());
    }
    while !bld.stack.is_empty() {
        bld.close();
    }
    bld.out
}

fn parse_indented(src: &str) -> Parsed {
    // (offset, indent, text) for every line that is not blank or a comment.
    let masked = mask_comments(src, false);
    let mut lines: Vec<(usize, usize, &str)> = Vec::new();
    let mut offset = 0;
    let mut comment_indent: Option<usize> = None;
    for line in masked.split_inclusive('\n') {
        let at = offset;
        offset += line.len();
        let body = line.trim_start();
        let indent = line.len() - body.len();
        let body = body.trim_end();
        if body.is_empty() {
            continue;
        }
        if comment_indent.is_some_and(|c| indent > c) {
            continue;
        }
        comment_indent = None;
        if body.starts_with("//") {
            comment_indent = Some(indent);
            continue;
        }
        let body = match body.find(" //") {
            Some(p) => body[..p].trim_end(),
            None => body,
        };
        lines.push((at + indent, indent, body));
    }
    let mut bld = Builder { text: &masked, out: Parsed::default(), stack: Vec::new(), expanded: 0 };
    let mut indents: Vec<usize> = Vec::new();
    let mut pending = String::new();
    for (idx, (at, indent, body)) in lines.iter().enumerate() {
        while indents.last().is_some_and(|i| *i >= *indent) {
            indents.pop();
            bld.close();
        }
        if body.ends_with(',') {
            pending.push_str(body);
            continue;
        }
        let has_children = lines.get(idx + 1).is_some_and(|n| n.1 > *indent);
        if has_children {
            let header = format!("{pending}{body}");
            if !bld.open(&header, Dialect::Sass) {
                bld.out.problems.push("Sass selector or nesting limit reached".into());
                break;
            }
            indents.push(*indent);
        } else {
            bld.statement(*at, *at + body.len());
        }
        pending.clear();
    }
    while !bld.stack.is_empty() {
        bld.close();
    }
    bld.out
}

/// Where a block's custom properties apply.
#[derive(Debug, Clone, Default)]
pub struct Scope {
    /// Applies to the whole document (`:root`, `html`, a bare theme class).
    pub global: bool,
    /// Stronger than a theme root: available even without a theme switch.
    pub unconditional_root: bool,
    pub theme: Option<String>,
    /// Inside a media/supports/container query other than a colour scheme.
    pub conditional: bool,
    pub tailwind_theme: bool,
}

const THEME_ATTRS: &[&str] = &[
    "data-theme", "data-mode", "data-color-scheme", "data-color-mode", "data-bs-theme", "theme",
];

fn theme_class(name: &str) -> Option<&str> {
    match name {
        "dark" | "dark-mode" | "dark-theme" => Some("dark"),
        "light" | "light-mode" | "light-theme" => Some("light"),
        _ => name.strip_prefix("theme-").filter(|n| !n.is_empty()),
    }
}

/// `Some(theme)` when the compound selector only addresses the document root
/// and/or a theme switch; `None` for anything that targets a component.
fn root_selector(sel: &str, depth: usize) -> Option<Option<String>> {
    if crate::IN_MEMORY && depth >= 64 {
        return None;
    }
    let lower = sel.trim().to_ascii_lowercase();
    let mut rest = lower.as_str();
    let mut theme = None;
    let mut seen = false;
    // `html.dark body` or `:root .dark` still style the whole document.
    while !rest.is_empty() {
        rest = rest.trim_start();
        if let Some(r) = ["html", "body"].iter().find_map(|w| {
            rest.strip_prefix(w)
                .filter(|r| !r.starts_with(|c: char| c.is_alphanumeric() || c == '-' || c == '_'))
        }) {
            rest = r;
        } else if let Some(r) = rest.strip_prefix(":root") {
            rest = r;
        } else if let Some(r) = rest.strip_prefix(":host(").or_else(|| rest.strip_prefix(":where(")).or_else(|| rest.strip_prefix(":is(")) {
            let close = r.rfind(')')?;
            for inner in split_top(&r[..close], b',') {
                if let Some(t) = root_selector(inner, depth + 1)? {
                    theme = Some(t);
                }
            }
            rest = &r[close + 1..];
        } else if let Some(r) = rest.strip_prefix(":host") {
            rest = r;
        } else if let Some(r) = rest.strip_prefix(":not(") {
            rest = &r[r.find(')')? + 1..];
        } else if let Some(r) = rest.strip_prefix('.') {
            let end = r
                .find(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_'))
                .unwrap_or(r.len());
            theme = Some(theme_class(&r[..end])?.to_string());
            rest = &r[end..];
        } else {
            let r = rest.strip_prefix('[')?;
            let close = r.find(']')?;
            let (name, val) = r[..close].split_once('=')?;
            if !THEME_ATTRS.contains(&name.trim().trim_end_matches(['~', '|', '^', '$', '*'])) {
                return None;
            }
            theme = Some(val.trim().trim_matches(['"', '\'']).to_string()).filter(|t| !t.is_empty());
            rest = &r[close + 1..];
        }
        seen = true;
    }
    seen.then_some(theme)
}

pub fn classify(block: &Block, conditional: bool) -> Scope {
    let mut scope = Scope { conditional, ..Scope::default() };
    let mut scheme = None;
    for at in &block.at_rules {
        let a = at.to_ascii_lowercase();
        if a.starts_with("@theme") {
            scope.tailwind_theme = true;
            scope.global = true;
        } else if a.starts_with("@media") && a.contains("prefers-color-scheme") {
            scheme = Some(if a.contains("dark") { "dark" } else { "light" });
            // Any further condition on the same query still makes it conditional.
            scope.conditional |= a.contains(" and ");
        } else if ["@media", "@supports", "@container", "@if", "@else", "@include", "@mixin", "@each", "@for", "@starting-style", "@scope", "@keyframes", "@-webkit-keyframes", "@-moz-document", "@function"]
            .iter()
            .any(|p| a.starts_with(p))
        {
            scope.conditional = true;
        }
    }
    if !block.selectors.is_empty() {
        let themes: Option<Vec<Option<String>>> = block.selectors.iter().map(|s| root_selector(s, 0)).collect();
        if let Some(themes) = themes {
            scope.global = true;
            // `:root, .light` is the base theme.
            if themes.iter().all(Option::is_some) {
                scope.theme = themes.into_iter().flatten().next();
            }
        }
    }
    scope.unconditional_root = scheme.is_none() && !scope.conditional
        && (scope.tailwind_theme || block.selectors.iter().any(|sel| {
            matches!(sel.to_ascii_lowercase().as_str(), ":root" | "html" | "html:root" | ":where(:root)" | ":is(:root)")
        }));
    if let Some(s) = scheme {
        scope.theme = Some(s.to_string());
    }
    scope
}
