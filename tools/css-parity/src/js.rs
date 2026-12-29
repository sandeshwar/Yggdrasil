//! Just enough JavaScript/TypeScript/JSX lexing to tell code, strings,
//! template literals and comments apart.

#[derive(Debug, Clone)]
pub struct Str {
    /// Content range, without the quotes.
    pub start: usize,
    pub end: usize,
    pub quote: u8,
    /// Ranges of `${...}` inside a template literal, delimiters included.
    pub interps: Vec<(usize, usize)>,
}

pub struct Lexed {
    /// Source with comments and regex literals blanked.
    pub code: String,
    /// As `code`, with string contents blanked too: safe for bracket matching.
    pub bare: String,
    pub strings: Vec<Str>,
}

const KEYWORDS: &[&str] = &[
    "return", "case", "typeof", "in", "of", "new", "else", "from", "import", "await", "yield",
    "throw", "delete", "void", "do", "instanceof", "default", "extends",
];

struct Lexer<'a> {
    b: &'a [u8],
    code: Vec<u8>,
    bare: Vec<u8>,
    strings: Vec<Str>,
}

fn blank(v: &mut [u8], from: usize, to: usize) {
    let to = to.min(v.len());
    for c in &mut v[from.min(to)..to] {
        if *c != b'\n' && *c != b'\r' {
            *c = b' ';
        }
    }
}

fn ident(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_' || c == b'$' || c >= 0x80
}

impl Lexer<'_> {
    fn word_before(&self, i: usize) -> &[u8] {
        let mut s = i;
        while s > 0 && ident(self.b[s - 1]) {
            s -= 1;
        }
        &self.b[s..i]
    }

    fn keyword_before(&self, i: usize) -> bool {
        let w = self.word_before(i);
        KEYWORDS.iter().any(|k| k.as_bytes() == w)
    }

    /// Closing quote of a single-line string, or None when this quote is just
    /// text (an apostrophe in JSX, for instance).
    fn close_quote(&self, i: usize) -> Option<usize> {
        let q = self.b[i];
        let mut j = i + 1;
        while j < self.b.len() {
            match self.b[j] {
                b'\\' => j += 2,
                b'\n' => return None,
                c if c == q => return Some(j),
                _ => j += 1,
            }
        }
        None
    }

    fn regex_end(&self, i: usize) -> Option<usize> {
        let mut j = i + 1;
        let mut class = false;
        while j < self.b.len() {
            match self.b[j] {
                b'\\' => j += 1,
                b'\n' => return None,
                b'[' => class = true,
                b']' => class = false,
                b'/' if !class => return Some(j + 1),
                _ => {}
            }
            j += 1;
        }
        None
    }

    fn template(&mut self, mut i: usize, depth: usize) -> usize {
        let start = i + 1;
        let mut interps = Vec::new();
        i += 1;
        while i < self.b.len() {
            match self.b[i] {
                b'\\' => i += 2,
                b'`' => break,
                b'$' if self.b.get(i + 1) == Some(&b'{') && depth < 32 => {
                    let end = self.run(i + 2, true, depth + 1);
                    interps.push((i, end));
                    i = end;
                }
                _ => i += 1,
            }
        }
        let end = i.min(self.b.len());
        blank(&mut self.bare, start, end);
        self.strings.push(Str { start, end, quote: b'`', interps });
        end + 1
    }

    /// Lexes from `i`; inside an interpolation returns after its closing brace.
    fn run(&mut self, mut i: usize, interp: bool, depth: usize) -> usize {
        let mut braces = 0usize;
        // Last significant byte, to tell division from a regex literal.
        let mut prev = b'(';
        while i < self.b.len() {
            let c = self.b[i];
            match c {
                b'/' if self.b.get(i + 1) == Some(&b'/') && !self.b[..i].ends_with(b"https:") && !self.b[..i].ends_with(b"http:") => {
                    let end = self.b[i..].iter().position(|c| *c == b'\n').map_or(self.b.len(), |p| i + p);
                    blank(&mut self.code, i, end);
                    blank(&mut self.bare, i, end);
                    i = end;
                    continue;
                }
                b'/' if self.b.get(i + 1) == Some(&b'*') => {
                    let end = self.b[i + 2..]
                        .windows(2)
                        .position(|w| w == b"*/")
                        .map_or(self.b.len(), |p| i + 2 + p + 2);
                    blank(&mut self.code, i, end);
                    blank(&mut self.bare, i, end);
                    i = end;
                    continue;
                }
                b'/' => {
                    let can_start = b"(,=:[!&|?{};+-*%^~>".contains(&prev)
                        || (ident(prev) && {
                            let mut k = i;
                            while k > 0 && self.b[k - 1].is_ascii_whitespace() {
                                k -= 1;
                            }
                            self.keyword_before(k)
                        });
                    if can_start && self.b.get(i + 1) != Some(&b'>') {
                        if let Some(end) = self.regex_end(i) {
                            blank(&mut self.code, i, end);
                            blank(&mut self.bare, i, end);
                            prev = b')';
                            i = end;
                            continue;
                        }
                    }
                }
                b'\'' | b'"' => {
                    let text = i > 0 && ident(self.b[i - 1]) && !self.keyword_before(i);
                    if !text {
                        if let Some(end) = self.close_quote(i) {
                            blank(&mut self.bare, i + 1, end);
                            self.strings.push(Str { start: i + 1, end, quote: c, interps: Vec::new() });
                            prev = b')';
                            i = end + 1;
                            continue;
                        }
                    }
                }
                b'`' => {
                    i = self.template(i, depth);
                    prev = b')';
                    continue;
                }
                b'{' => braces += 1,
                b'}' => {
                    if braces == 0 && interp {
                        return i + 1;
                    }
                    braces = braces.saturating_sub(1);
                }
                _ => {}
            }
            if !c.is_ascii_whitespace() {
                // `</div>` closes a tag; it never starts a regex.
                prev = c;
            }
            i += 1;
        }
        i
    }
}

pub fn lex(src: &str) -> Lexed {
    let b = src.as_bytes();
    let mut l = Lexer { b, code: b.to_vec(), bare: b.to_vec(), strings: Vec::new() };
    l.run(0, false, 0);
    l.strings.sort_by_key(|s| s.start);
    let fix = |v: Vec<u8>| String::from_utf8(v).unwrap_or_else(|_| src.to_string());
    Lexed { code: fix(l.code), bare: fix(l.bare), strings: l.strings }
}

/// Position of the bracket matching the opener at `open` in `bare` text.
pub fn matching(bare: &str, open: usize) -> Option<usize> {
    let b = bare.as_bytes();
    let o = *b.get(open)?;
    let c = match o {
        b'{' => b'}',
        b'(' => b')',
        b'[' => b']',
        b'<' => b'>',
        _ => return None,
    };
    let mut depth = 0usize;
    for (i, x) in b.iter().enumerate().skip(open) {
        if *x == o {
            depth += 1;
        } else if *x == c {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
    }
    None
}

/// The tag applied to the template literal opening at `tick`, as a dotted name
/// with calls and type arguments removed: `styled.div.attrs({})<P>` gives
/// `styled.div.attrs`.
pub fn template_tag(bare: &str, tick: usize) -> String {
    let b = bare.as_bytes();
    let mut i = tick;
    let mut parts: Vec<&str> = Vec::new();
    let back_over = |mut i: usize, open: u8, close: u8| -> Option<usize> {
        let mut depth = 0usize;
        while i > 0 {
            i -= 1;
            if b[i] == close && !(close == b'>' && i > 0 && b[i - 1] == b'=') {
                depth += 1;
            } else if b[i] == open {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
        }
        None
    };
    loop {
        while i > 0 && b[i - 1].is_ascii_whitespace() {
            i -= 1;
        }
        if i == 0 {
            break;
        }
        match b[i - 1] {
            b')' => match back_over(i, b'(', b')') {
                Some(p) => i = p,
                None => break,
            },
            b'>' if i >= 2 && b[i - 2] == b'=' => break,
            b'>' => match back_over(i, b'<', b'>') {
                Some(p) => i = p,
                None => break,
            },
            b'.' => i -= 1,
            c if ident(c) => {
                let end = i;
                while i > 0 && ident(b[i - 1]) {
                    i -= 1;
                }
                parts.push(&bare[i..end]);
                let mut k = i;
                while k > 0 && b[k - 1].is_ascii_whitespace() {
                    k -= 1;
                }
                if !(k > 0 && b[k - 1] == b'.') {
                    break;
                }
                i = k;
            }
            _ => break,
        }
    }
    parts.reverse();
    parts.join(".")
}
