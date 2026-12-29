//! Resolve custom properties written by iterating a literal object or array. Only use
//! the scanned snapshot. Never load a module or evaluate a script.
use crate::js::{self, Lexed};
use crate::scan::{is_custom_name, FileScan};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// Exact variable name -> packages containing a setter for it.
pub type Definitions = HashMap<String, HashSet<String>>;

#[derive(Clone)]
enum Selection {
    Flat,
    Member(String),
    Dynamic,
}

enum Origin {
    Exact,
    // Share the literal list across setters and expand under the palette budget.
    Array(Arc<[String]>),
    Local { site: usize, start: usize, end: usize },
    Import(String),
}

pub struct Write {
    origin: Origin,
    binding: String,
    selection: Selection,
    prefix: String,
    suffix: String,
}

impl Write {
    /// A literal setter has the same package visibility as a palette loop.
    pub fn exact(name: &str) -> Self {
        Self {
            origin: Origin::Exact, binding: name.into(), selection: Selection::Flat,
            prefix: String::new(), suffix: String::new(),
        }
    }
}

// Keep quoted strings as a single token, even with interpolations. The JS
// lexer has already removed comments and regexes and located string bounds.
fn tokens(lx: &Lexed) -> Vec<&str> {
    let mut result = Vec::new();
    let mut strings = lx.strings.iter().peekable();
    let mut i = 0;
    while i < lx.code.len() {
        let tail = &lx.code[i..];
        let c = tail.chars().next().unwrap();
        if c.is_whitespace() {
            i += c.len_utf8();
            continue;
        }
        let start = i;
        while strings.peek().is_some_and(|s| s.start <= i) { strings.next(); }
        if let Some(s) = strings.next_if(|s| s.start == i + 1) {
            i = (s.end + 1).min(lx.code.len());
        } else if ident(c) {
            i += tail.find(|c| !ident(c)).unwrap_or(tail.len());
        } else {
            i += c.len_utf8();
        }
        result.push(&lx.code[start..i]);
    }
    result
}

fn ident(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '$')
}

fn quoted(s: &str) -> Option<&str> {
    let quote = s.chars().next()?;
    if !matches!(quote, '\'' | '"' | '`') { return None; }
    s.strip_prefix(quote)?.strip_suffix(quote)
}

type Tokens<'a> = &'a [&'a str];

fn nesting(token: &str) -> i32 {
    match token {
        "(" | "{" | "[" => 1,
        ")" | "}" | "]" => -1,
        _ => 0,
    }
}

/// Input starts immediately after an opening bracket.
fn group(t: Tokens<'_>) -> Option<(Tokens<'_>, Tokens<'_>)> {
    let mut depth = 0;
    let end = t.iter().position(|v| { depth += nesting(v); depth < 0 })?;
    Some((&t[..end], &t[end + 1..]))
}

fn members(t: Tokens<'_>) -> impl Iterator<Item = Tokens<'_>> {
    let mut depth = 0;
    t.split(move |v| { depth += nesting(v); depth == 0 && *v == "," })
}

fn imports(t: Tokens<'_>) -> HashMap<&str, (&str, &str)> {
    let mut result = HashMap::new();
    for i in 0..t.len() {
        let ["import", "{", rest @ ..] = &t[i..] else { continue };
        let Some((names, ["from", path, ..])) = group(rest) else { continue };
        let Some(path) = quoted(path) else { continue };
        for member in members(names) {
            match member {
                [name] => { result.insert(*name, (path, *name)); }
                [name, "as", alias] => { result.insert(*alias, (path, *name)); }
                _ => {}
            }
        }
    }
    result
}

// Map public names to module bindings. A list can precede its declaration.
// Re-exports and type-only entries do not expose a local value.
fn exports(t: Tokens<'_>) -> HashMap<&str, &str> {
    let mut result = HashMap::new();
    let mut depth = 0;
    for i in 0..t.len() {
        depth += nesting(t[i]);
        if depth != 0 { continue; }
        match &t[i..] {
            ["export", "const" | "let" | "var", name, ..] => { result.insert(*name, *name); }
            ["export", "{", rest @ ..] => {
                let Some((names, after)) = group(rest) else { continue };
                if after.starts_with(&["from"]) { continue; }
                for member in members(names) {
                    match member {
                        [name] => { result.insert(*name, *name); }
                        [name, "as", alias] => { result.insert(*alias, *name); }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    result
}

// Only binding names shadow outer keys, not the names in a type annotation.
fn parameter_names<'a>(arg: Tokens<'a>, mut add: impl FnMut(&'a str)) {
    let arg = match arg {
        ["const" | "let" | "var", rest @ ..] => rest,
        _ => arg,
    };
    match arg {
        ["[" | "{", rest @ ..] => {
            let Some((fields, _)) = group(rest) else { return };
            for field in members(fields) {
                match field {
                    [_, ":", name, ..] | [name, ..] => add(name),
                    _ => {}
                }
            }
        }
        [name, ..] => add(name),
        _ => {}
    }
}

// Index declaration sites before looking at the loops. A function may
// reference a module-level constant declared later in the same script.
struct Scopes<'a> {
    parent: Vec<usize>,
    declarations: HashMap<(usize, &'a str), usize>,
}

impl<'a> Scopes<'a> {
    fn new(t: Tokens<'a>) -> Self {
        // Each scope is identified by its opening brace or arrow tip plus one. Block 0
        // is the script. parent[i] is the block containing token i.
        let mut parent = Vec::with_capacity(t.len());
        let mut declarations = HashMap::new();
        let mut block = 0;
        let mut parens = Vec::new();
        let mut params = HashMap::new();
        let mut expressions = Vec::new();
        let mut depth = 0;
        for (i, token) in t.iter().enumerate() {
            // A concise arrow ends at the enclosing argument/statement boundary.
            // Commas inside calls in its body belong to those calls.
            if matches!(*token, "," | ";" | ")" | "]" | "}") {
                while expressions.last() == Some(&(block, depth)) {
                    expressions.pop();
                    block = parent[block - 1];
                }
            }
            parent.push(block);
            depth += nesting(token);
            let concise = *token == ">" && t[..i].ends_with(&["="]) && t.get(i + 1) != Some(&"{");
            match *token {
                "(" => parens.push(i),
                ")" => {
                    if let Some(open) = parens.pop() {
                        let head = open.checked_sub(1).map(|p| t[p]);
                        if !matches!(head, Some("if" | "while" | "switch" | "with")) {
                            let body = match t.get(i + 1..) {
                                Some(["=", ">", "{", ..]) => i + 3,
                                Some(["=", ">", ..]) => i + 2,
                                Some(["{", ..]) => i + 1,
                                _ => continue,
                            };
                            params.insert(body, &t[open + 1..i]);
                        }
                    }
                }
                _ if *token == "{" || concise => {
                    block = i + 1;
                    if concise { expressions.push((block, depth)); }
                    let head = if concise { &t[..=i] } else { &t[..i] };
                    // Parameters hide same-named outer constants and imports.
                    if let Some(args) = params.remove(&i) {
                        for arg in members(args) {
                            parameter_names(arg, |name| {
                                declarations.insert((block, name), i);
                            });
                        }
                    } else if let [.., name, "=", ">"] = head {
                        declarations.insert((block, *name), i);
                    }
                }
                "}" if block > 0 => block = parent[block - 1],
                "const" | "let" | "var" if i + 1 < t.len() && !t[..i].ends_with(&["for", "("]) => {
                    declarations.insert((block, t[i + 1]), i);
                }
                _ => {}
            }
        }
        Self { parent, declarations }
    }

    fn declaration(&self, mut i: usize, name: &str) -> Option<usize> {
        loop {
            let block = self.parent[i];
            if let Some(&site) = self.declarations.get(&(block, name)) { return Some(site); }
            if block == 0 { return None; }
            i = block - 1;
        }
    }
}

// Tokens are subslices of the lexer's byte-preserving code buffer.
fn offset(lx: &Lexed, token: &str) -> usize {
    token.as_ptr() as usize - lx.code.as_ptr() as usize
}

fn binding<'a>(method: &str, t: Tokens<'a>) -> Option<&'a str> {
    // A TypeScript annotation follows the complete binding pattern.
    let (key, tail) = match (method, t) {
        ("entries", ["[", key, ",", _, "]", tail @ ..] | ["[", key, "]", tail @ ..])
        | ("keys", [key, tail @ ..]) => (*key, tail),
        _ => return None,
    };
    match tail {
        [] | [":", _, ..] if key.starts_with(ident) => Some(key),
        _ => None,
    }
}

// Match just the body belonging to the key binding, not later statements.
fn iteration<'a>(lx: &Lexed, before: Tokens<'a>, method: &str, after: Tokens<'a>) -> Option<(&'a str, Tokens<'a>)> {
    let (key, body) = match after {
        [".", "forEach", "(", tail @ ..] => {
            let (call, _) = group(tail)?;
            match call {
                ["(", params @ ..] => {
                    let (args, ["=", ">", body @ ..]) = group(params)? else { return None };
                    (binding(method, members(args).next()?)?, body)
                }
                ["function", "(", params @ ..] | ["function", _, "(", params @ ..] => {
                    let (args, body @ ["{", ..]) = group(params)? else { return None };
                    (binding(method, members(args).next()?)?, body)
                }
                [key, "=", ">", body @ ..] if method == "keys" => (*key, body),
                _ => return None,
            }
        }
        [")", body @ ..] => {
            let [.., "of"] = before else { return None };
            let start = before.len().saturating_sub(9);
            let head = &before[start..before.len() - 1];
            let pos = head.iter().rposition(|v| *v == "for")?;
            let ["for", "(", "const" | "let" | "var", args @ ..] = &head[pos..] else { return None };
            (binding(method, args)?, body)
        }
        _ => return None,
    };
    let body = match body {
        ["{", rest @ ..] => group(rest)?.0,
        _ => {
            // Unbraced loops end at the statement boundary, including ASI.
            let mut depth = 0;
            let end = body.iter().enumerate().position(|(i, token)| {
                if depth == 0 {
                    if matches!(*token, ";" | "}" | ")" | ",") { return true; }
                    if i > 0 && matches!(body[i - 1], ")" | "]")
                        && token.starts_with(ident)
                        && lx.code[offset(lx, body[i - 1]) + 1..offset(lx, token)].contains('\n') {
                        return true;
                    }
                }
                depth += nesting(token);
                false
            });
            &body[..end.unwrap_or(body.len())]
        }
    };
    Some((key, body))
}

fn pattern<'a>(args: Tokens<'a>, key: &str) -> Option<(&'a str, &'a str)> {
    let (prefix, suffix) = match args {
        [var, ",", ..] if *var == key => return Some(("", "")),
        [literal, "+", var, ",", ..] if *var == key => (quoted(literal)?, ""),
        [literal, "+", var, "+", suffix, ",", ..] if *var == key => (quoted(literal)?, quoted(suffix)?),
        [literal, ",", ..] if literal.starts_with('`') => {
            let (prefix, tail) = quoted(literal)?.split_once("${")?;
            let (var, suffix) = tail.split_once('}')?;
            if var.trim() != key { return None; }
            (prefix, suffix)
        }
        _ => return None,
    };
    (prefix.starts_with("--") && is_custom_name(&format!("{prefix}x{suffix}"))).then_some((prefix, suffix))
}

// Only consume consecutive string literals, never spread elements, computed
// expressions or an indexed access such as lookup['paper'].forEach(...).
fn literal_array<'a>(before: Tokens<'a>, mut rest: Tokens<'a>) -> Option<(Arc<[String]>, Tokens<'a>)> {
    if !matches!(before, [] | [.., "(" | "[" | "{" | ";" | "," | "=" | ":" | "?" | "return"] | [.., "=", ">"]) {
        return None;
    }
    let mut keys = Vec::new();
    while let [token, tail @ ..] = rest {
        let key = quoted(token)?;
        if key.contains('\\') || key.contains("${") { return None; }
        keys.push(key.to_owned());
        rest = match tail {
            [",", tail @ ..] => tail,
            ["]", ..] => tail,
            _ => return None,
        };
        if rest.starts_with(&["]", ".", "forEach", "("]) {
            return Some((keys.into(), &rest[1..]));
        }
    }
    None
}

/// Return quote offsets so the generic string scanner doesn't mistake a
/// computed setter for a definition of every name with the same prefix.
pub fn writes(lx: &Lexed, base: usize, out: &mut Vec<Write>) -> HashSet<usize> {
    let mut offsets = HashSet::new();
    let mut claimed = HashSet::new();
    let palettes = lx.bare.contains("setProperty") && (lx.bare.contains("Object") || lx.bare.contains("forEach"));
    let registrations = lx.bare.contains("registerProperty");
    if !palettes && !registrations { return offsets; }
    let t = tokens(lx);
    let imports = imports(&t);
    let scopes = Scopes::new(&t);
    // A registration can change inheritance or supply a different initial
    // value. Treat only its literal name as runtime-defined in this package.
    if registrations {
        for i in 0..t.len() {
            let ["CSS", ".", "registerProperty", "(", "{", rest @ ..] = &t[i..] else { continue };
            let global = match &t[..i] {
                [.., owner @ ("window" | "globalThis" | "self"), "."] => *owner,
                [.., "."] => continue,
                _ => "CSS",
            };
            if scopes.declaration(i, global).is_some() || imports.contains_key(global) { continue; }
            let Some((fields, _)) = group(rest) else { continue };
            for (key, value) in properties(fields) {
                let ("name", [literal]) = (key, value) else { continue };
                if let Some(name) = quoted(literal).filter(|s| is_custom_name(s)) {
                    out.push(Write::exact(name));
                }
            }
        }
    }
    if !palettes { return offsets; }
    // Prefer an inner binding when nested loops reuse the key name.
    for i in (0..t.len()).rev() {
        let (method, name, selection, after, array) = match &t[i..] {
            ["[", rest @ ..] => {
                let Some((keys, after)) = literal_array(&t[..i], rest) else { continue };
                ("keys", "", Selection::Flat, after, Some(keys))
            }
            ["Object", ".", method @ ("entries" | "keys"), "(", name, rest @ ..] => {
                let (selection, after) = match rest {
                    [")", after @ ..] => (Selection::Flat, after),
                    [".", member, ")", after @ ..] => (Selection::Member(member.to_string()), after),
                    ["[", member, "]", ")", after @ ..] => {
                        let selection = quoted(member).map_or(Selection::Dynamic, |s| Selection::Member(s.into()));
                        (selection, after)
                    }
                    _ => continue,
                };
                (*method, *name, selection, after, None)
            }
            _ => continue,
        };
        let builtin = array.is_some() || (!(i > 0 && t[i - 1] == ".")
            && scopes.declaration(i, "Object").is_none() && !imports.contains_key("Object"));
        let Some((key, body)) = iteration(lx, &t[..i], method, after) else { continue };
        if body.is_empty() { continue; }
        let start = offset(lx, body[0]);
        let body_index = t.partition_point(|token| offset(lx, token) < start);
        let local = scopes.declaration(i, name);
        let imported = imports.get(name);
        // Bound metadata duplicated across setters in an in-memory scan.
        if crate::IN_MEMORY && (name.len() > 1024
            || matches!(&selection, Selection::Member(m) if m.len() > 1024)
            || imported.is_some_and(|(path, export)| path.len() > 1024 || export.len() > 1024)) {
            continue;
        }
        for j in 0..body.len() {
            let [".", "setProperty", "(", args @ ..] = &body[j..] else { continue };
            let Some((prefix, suffix)) = pattern(args, key) else {
                // A transformed or unrelated key is not a known palette key.
                // Let outer loops try it, but never turn it into a wildcard.
                if let [literal, ",", ..] = args {
                    if literal.starts_with('`') && literal.contains("${") {
                        offsets.insert(offset(lx, literal));
                    }
                }
                continue;
            };
            // Claim the setter even for unknown origins or shadowed keys.
            // Falling back to a wildcard would suppress unrelated typos.
            let at = offset(lx, args[0]);
            offsets.insert(at);
            if !claimed.insert(at) || !builtin { continue; }
            if scopes.declaration(body_index + j, key).is_some_and(|site| site >= body_index) {
                continue;
            }
            let (origin, binding) = if let Some(keys) = &array {
                (Origin::Array(keys.clone()), "")
            } else if let Some(site) = local {
                (Origin::Local { site: offset(lx, t[site]), start: base, end: base + lx.code.len() }, name)
            } else if let Some(&(path, exported)) = imported {
                (Origin::Import(path.into()), exported)
            } else {
                continue;
            };
            out.push(Write {
                origin, binding: binding.into(), selection: selection.clone(),
                prefix: prefix.into(), suffix: suffix.into(),
            });
        }
    }
    offsets
}

/// Resolve a local import against the snapshot, never traversing above its root.
pub(crate) fn local_path(rel: &str, path: &str) -> Option<String> {
    let mut parts: Vec<_> = if path.starts_with('/') { Vec::new() } else { rel.split('/').collect() };
    parts.pop();
    for part in path.split('/') {
        match part {
            "." | "" => {}
            ".." => { parts.pop()?; }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

// Accept TypeScript sources imported with their emitted .js extension.
fn resolve<'a>(rel: &str, path: &str, files: &HashMap<&str, &'a FileScan>) -> Option<&'a FileScan> {
    if !path.starts_with("./") && !path.starts_with("../") { return None; }
    let path = local_path(rel, path)?;
    if let Some(file) = files.get(path.as_str()) { return (!file.is_style).then_some(file); }
    let base = path.strip_suffix(".js").unwrap_or(&path);
    for stem in [base.to_owned(), format!("{base}/index")] {
        for ext in ["ts", "tsx", "js", "jsx", "mts", "mjs", "cts", "cjs"] {
            if let Some(file) = files.get(format!("{stem}.{ext}").as_str()) { return Some(file); }
        }
    }
    None
}

fn properties(t: Tokens<'_>) -> impl Iterator<Item = (&str, Tokens<'_>)> {
    members(t).filter_map(|prop| {
        let (key, value) = match prop {
            [key, ":", value @ ..] => (*key, value),
            [key] if key.chars().all(ident) => (*key, &prop[1..]),
            _ => return None,
        };
        Some((quoted(key).unwrap_or(key), value))
    })
}

fn collect(object: Tokens<'_>, write: &Write, package: &str, defs: &mut Definitions, budget: &mut usize) -> Result<(), String> {
    // Multiple loops over one object can expand a small input substantially.
    if crate::IN_MEMORY {
        *budget = budget.checked_sub(object.len()).ok_or("Too many runtime CSS variables")?;
    }
    let mut add = |key: &str| -> Result<(), String> {
        if crate::IN_MEMORY {
            let cost = write.prefix.len() + key.len() + write.suffix.len() + package.len() + 160;
            *budget = budget.checked_sub(cost).ok_or("Too many runtime CSS variables")?;
        }
        let name = format!("{}{key}{}", write.prefix, write.suffix);
        if is_custom_name(&name) {
            defs.entry(name).or_default().insert(package.to_string());
        }
        Ok(())
    };
    if let Origin::Array(keys) = &write.origin {
        for key in keys.iter() { add(key)?; }
        return Ok(());
    }
    for (key, value) in properties(object) {
        match &write.selection {
            Selection::Flat => add(key)?,
            Selection::Member(target) if target != key => continue,
            _ => {
                if let ["{", rest @ ..] = value {
                    if let Some((nested, _)) = group(rest) {
                        for (name, _) in properties(nested) { add(name)?; }
                    }
                }
            }
        }
    }
    Ok(())
}

/// Collect requests by source so each referenced palette file is lexed once,
/// even if several consumers import it or the writer precedes its definition.
pub fn definitions(files: &[FileScan], by_rel: &HashMap<&str, &FileScan>) -> Result<Definitions, String> {
    let mut defs = Definitions::new();
    let mut budget = 8 * 1024 * 1024;
    let mut requests = HashMap::<(&str, usize, usize), Vec<(&str, &Write)>>::new();
    for file in files {
        for write in &file.facts.palette_writes {
            let source = match &write.origin {
                Origin::Array(_) => {
                    collect(&[], write, &file.package, &mut defs, &mut budget)?;
                    continue;
                }
                Origin::Exact => {
                    defs.entry(write.binding.clone()).or_default().insert(file.package.clone());
                    continue;
                }
                Origin::Import(path) => {
                    let Some(target) = resolve(&file.rel, path, by_rel) else { continue };
                    (target.rel.as_str(), 0, target.source.len())
                }
                // Re-lex only this script. Markup can contain unmatched JS
                // quotes and unrelated scripts declaring the same binding.
                Origin::Local { start, end, .. } => (file.rel.as_str(), *start, *end),
            };
            requests.entry(source).or_default().push((&file.package, write));
        }
    }
    for ((rel, start, end), requests) in requests {
        let lx = js::lex(&by_rel[rel].source[start..end]);
        let t = tokens(&lx);
        let exports = exports(&t);
        let mut by_name = HashMap::<&str, Vec<_>>::new();
        for (package, write) in requests {
            let name = match write.origin {
                Origin::Import(_) => {
                    let Some(&name) = exports.get(write.binding.as_str()) else { continue };
                    name
                }
                _ => &write.binding,
            };
            by_name.entry(name).or_default().push((package, write));
        }
        let mut depth = 0;
        for i in 0..t.len() {
            depth += nesting(t[i]);
            let ["const" | "let" | "var", name, rest @ ..] = &t[i..] else { continue };
            let Some(writes) = by_name.get(name) else { continue };
            let rest = match rest {
                [":", annotation @ ..] => {
                    let Some(pos) = annotation.iter().position(|v| matches!(*v, "=" | ";")) else { continue };
                    &annotation[pos..]
                }
                _ => rest,
            };
            let ["=", "{", rest @ ..] = rest else { continue };
            let Some((object, _)) = group(rest) else { continue };
            for (package, write) in writes {
                match write.origin {
                    Origin::Import(_) if depth != 0 => continue,
                    Origin::Local { site, .. } if site != offset(&lx, t[i]) => continue,
                    _ => collect(object, write, package, &mut defs, &mut budget)?,
                }
            }
        }
    }
    Ok(defs)
}
