//! Tokenizer for CSS declaration values, so that rules look at real tokens
//! instead of substrings (strings, url() and var() fallbacks stay opaque).

use crate::color;

#[derive(Debug, Clone)]
pub enum Kind {
    Ident,
    Number { num: f64, unit: String },
    Hash,
    Str,
    Func { name: String, args: Vec<Tok> },
    Comma,
    Slash,
    /// Preprocessor variables, interpolation and other punctuation.
    Other,
}

#[derive(Debug, Clone)]
pub struct Tok {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
}

const MAX_DEPTH: usize = 64;

fn ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'\\' || b >= 0x80
}

/// Index just past the closing quote (or the end of input).
pub fn skip_string(b: &[u8], mut i: usize) -> usize {
    let q = b[i];
    i += 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            c if c == q => return i + 1,
            _ => i += 1,
        }
    }
    b.len()
}

/// Index just past the `)` or `}` matching the opener at `i`, honouring quotes.
pub fn skip_group(b: &[u8], mut i: usize) -> usize {
    let open = b[i];
    let close = match open {
        b'(' => b')',
        b'{' => b'}',
        _ => b']',
    };
    let mut depth = 0usize;
    while i < b.len() {
        match b[i] {
            b'"' | b'\'' => {
                i = skip_string(b, i);
                continue;
            }
            b'\\' => i += 1,
            c if c == open => depth += 1,
            c if c == close => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    b.len()
}

pub fn tokenize(s: &str) -> Vec<Tok> {
    let mut i = 0;
    lex(s, &mut i, 0)
}

fn number_end(b: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    if matches!(b.get(i), Some(b'+' | b'-')) {
        i += 1;
    }
    let digits = |mut j: usize| {
        while b.get(j).is_some_and(u8::is_ascii_digit) {
            j += 1;
        }
        j
    };
    let int_end = digits(i);
    let mut end = int_end;
    if b.get(end) == Some(&b'.') && b.get(end + 1).is_some_and(u8::is_ascii_digit) {
        end = digits(end + 1);
    }
    if end == i {
        return None;
    }
    if matches!(b.get(end), Some(b'e' | b'E')) {
        let sign = usize::from(matches!(b.get(end + 1), Some(b'+' | b'-')));
        if b.get(end + 1 + sign).is_some_and(u8::is_ascii_digit) {
            end = digits(end + 1 + sign);
        }
    }
    Some(end)
}

fn lex(s: &str, i: &mut usize, depth: usize) -> Vec<Tok> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    while *i < b.len() {
        let start = *i;
        let c = b[*i];
        let next = b.get(*i + 1).copied();
        let kind = if c.is_ascii_whitespace() {
            *i += 1;
            continue;
        } else if c == b')' {
            *i += 1;
            if depth > 0 {
                return out;
            }
            Kind::Other
        } else if c == b'"' || c == b'\'' {
            *i = skip_string(b, *i);
            Kind::Str
        } else if c == b',' {
            *i += 1;
            Kind::Comma
        } else if c == b'/' {
            *i += 1;
            Kind::Slash
        } else if (c == b'#' || c == b'@' || c == b'$') && next == Some(b'{') {
            *i = skip_group(b, *i + 1);
            Kind::Other
        } else if c == b'#' {
            *i += 1;
            while *i < b.len() && ident_byte(b[*i]) {
                *i += 1;
            }
            Kind::Hash
        } else if c == b'$' || c == b'@' {
            *i += 1;
            while *i < b.len() && (ident_byte(b[*i]) || b[*i] == b'.') {
                *i += 1;
            }
            Kind::Other
        } else if c == b'(' {
            *i += 1;
            let args = if depth < MAX_DEPTH {
                lex(s, i, depth + 1)
            } else {
                *i = b.len();
                Vec::new()
            };
            Kind::Func { name: String::new(), args }
        } else if let Some(end) = number_end(b, *i) {
            let num = s[start..end].parse::<f64>().unwrap_or(0.0);
            *i = end;
            if b.get(*i) == Some(&b'%') {
                *i += 1;
            } else {
                while *i < b.len() && (b[*i].is_ascii_alphabetic()) {
                    *i += 1;
                }
            }
            Kind::Number { num, unit: s[end..*i].to_ascii_lowercase() }
        } else if ident_byte(c) {
            while *i < b.len() && ident_byte(b[*i]) {
                if b[*i] == b'\\' {
                    *i += 1;
                }
                *i += 1;
            }
            *i = (*i).min(b.len());
            while !s.is_char_boundary(*i) {
                *i += 1;
            }
            if b.get(*i) == Some(&b'(') {
                let name = s[start..*i].to_ascii_lowercase();
                if name == "url" {
                    *i = skip_group(b, *i);
                    Kind::Func { name, args: Vec::new() }
                } else {
                    *i += 1;
                    let args = if depth < MAX_DEPTH {
                        lex(s, i, depth + 1)
                    } else {
                        *i = b.len();
                        Vec::new()
                    };
                    Kind::Func { name, args }
                }
            } else {
                Kind::Ident
            }
        } else {
            *i += 1;
            Kind::Other
        };
        out.push(Tok { kind, start, end: *i });
    }
    out
}

#[derive(Debug, Clone)]
pub struct ColorLit {
    pub start: usize,
    pub end: usize,
    pub text: String,
    /// Names of the functions the literal sits inside, outermost first.
    pub inside: Vec<String>,
}

fn has_dynamic(s: &str, args: &[Tok]) -> bool {
    args.iter().any(|t| match &t.kind {
        Kind::Func { name, args } => name == "var" || name == "env" || has_dynamic(s, args),
        Kind::Other => true,
        Kind::Ident => s[t.start..t.end].eq_ignore_ascii_case("from"),
        _ => false,
    })
}

pub fn color_literals(value: &str) -> Vec<ColorLit> {
    let mut out = Vec::new();
    collect(value, &tokenize(value), &mut Vec::new(), &mut out);
    out
}

fn collect(s: &str, toks: &[Tok], stack: &mut Vec<String>, out: &mut Vec<ColorLit>) {
    for (idx, t) in toks.iter().enumerate() {
        let text = &s[t.start..t.end];
        let mut push = || {
            out.push(ColorLit { start: t.start, end: t.end, text: text.to_string(), inside: stack.clone() })
        };
        // A token glued to interpolation (`red-#{$x}`) is only part of a name.
        let glued = |o: Option<&Tok>, edge: usize, at_end: bool| {
            o.is_some_and(|o| {
                matches!(o.kind, Kind::Other) && if at_end { o.start == edge } else { o.end == edge }
            })
        };
        let partial = glued(toks.get(idx + 1), t.end, true)
            || (idx > 0 && glued(toks.get(idx - 1), t.start, false));
        match &t.kind {
            Kind::Hash => {
                let hex = &text[1..];
                if !partial && matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    push();
                }
            }
            Kind::Ident => {
                if !partial && color::named(text).is_some() {
                    push();
                }
            }
            Kind::Func { name, args } => {
                // element() takes an ID, and paint() accepts a worklet name
                // followed by arguments whose types are defined by that worklet.
                if matches!(name.as_str(), "var" | "url" | "attr" | "env" | "element" | "-moz-element" | "paint") {
                    continue;
                }
                if color::FUNCTIONS.contains(&name.as_str()) && !has_dynamic(s, args) && color::parse(text).is_some() {
                    push();
                    continue;
                }
                stack.push(name.clone());
                collect(s, args, stack, out);
                stack.pop();
            }
            _ => {}
        }
    }
}

/// A plain length such as `12px` or `1.5rem`, with nothing else around it.
pub fn length(raw: &str) -> Option<(f64, &'static str)> {
    let toks = tokenize(raw.trim());
    match toks.as_slice() {
        [Tok { kind: Kind::Number { num, unit }, end, .. }] if *end == raw.trim().len() => {
            let unit = ["px", "rem", "em"].iter().find(|u| **u == unit.as_str())?;
            Some((*num, unit))
        }
        _ => None,
    }
}

/// Approximate pixel size, for scale checks and suggestions only.
pub fn to_px(num: f64, unit: &str, base: f64) -> f64 {
    if unit == "px" {
        num
    } else {
        num * base
    }
}
