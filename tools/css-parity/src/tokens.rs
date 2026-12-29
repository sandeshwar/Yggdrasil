//! Token inventory and the rules for when a literal may be replaced by var().

use crate::color::{self, Rgba};
use crate::css::{self, Scope};
use crate::value;
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone)]
pub struct TokenDef {
    pub value: String,
    pub rel_path: String,
    pub offset: usize,
    pub selector: String,
    pub scope: Scope,
    pub page_only: bool,
}

impl TokenDef {
    /// Defines the variable for the whole document, unconditionally, in the
    /// base theme.
    pub fn is_base(&self) -> bool {
        self.scope.global && !self.scope.conditional && matches!(self.scope.theme.as_deref(), None | Some("light"))
    }
}

/// A value in comparable form.
#[derive(Debug, Clone)]
pub enum Canon {
    Color { rgba: Rgba, family: String },
    Length { num: f64, unit: &'static str },
}

impl Canon {
    pub fn of(raw: &str) -> Option<Canon> {
        if let Some(rgba) = color::parse(raw) {
            return Some(Canon::Color { rgba, family: color::family(raw) });
        }
        value::length(raw).map(|(num, unit)| Canon::Length { num, unit })
    }

    /// Exactly interchangeable: same colour in compatible notation, or the
    /// same number in the same unit.
    pub fn same(&self, other: &Canon) -> bool {
        match (self, other) {
            (Canon::Color { rgba: a, family: fa }, Canon::Color { rgba: b, family: fb }) => {
                fa == fb
                    && (a.r - b.r).abs() < 1e-9
                    && (a.g - b.g).abs() < 1e-9
                    && (a.b - b.b).abs() < 1e-9
                    && (a.a - b.a).abs() < 1e-12
            }
            (Canon::Length { num: a, unit: ua }, Canon::Length { num: b, unit: ub }) => {
                ua == ub && (a - b).abs() < 1e-9
            }
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
    Color,
    Spacing,
    Radius,
    FontSize,
}

impl Category {
    fn accepts(self, name: &str, canon: &Canon) -> bool {
        let n = name.to_ascii_lowercase();
        let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
        match (self, canon) {
            (Category::Color, Canon::Color { .. }) => true,
            (Category::Spacing, Canon::Length { .. }) => has(&["space", "spacing", "gap", "pad", "margin"]),
            (Category::Radius, Canon::Length { .. }) => has(&["radius", "round"]),
            (Category::FontSize, Canon::Length { .. }) => has(&["font-size", "text-", "fs-"]),
            _ => false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Token {
    pub name: String,
    pub value: String,
    pub canon: Canon,
    /// The same value in every place it is defined.
    constant: bool,
}

pub enum Match<'a> {
    /// Replacing the literal cannot change the result.
    Safe(&'a Token),
    /// Equal value, but a person has to decide.
    Unsafe(Vec<&'a str>, &'static str),
    Near(&'a Token, f64),
    None,
}

/// Each CSS definition belongs to exactly one package. JSON tokens live in
/// their own namespace and can only enter a match through suggestions.
pub struct Inventory {
    pub packages: BTreeMap<String, Package>,
    external: Package,
    // One flat list keeps fallback searches independent of empty packages.
    tokens: Vec<Token>,
}

/// Sheets reached through a conditional import need an unconditional path
/// from this consumer before they can supply a replacement.
pub struct Visibility<'a> {
    pub rel: &'a str,
    pub package: &'a str,
    pub conditional: &'a HashSet<&'a str>,
    pub loaded: HashSet<&'a str>,
}

#[derive(Default)]
pub struct Package {
    pub defs: BTreeMap<String, Vec<TokenDef>>,
    /// The package's contiguous slice of the workspace token list.
    tokens: std::ops::Range<usize>,
    pub runtime: HashSet<String>,
    pub def_prefixes: Vec<String>,
    pub has_spacing: bool,
}

/// The name inside a value that is nothing but `var(--name)`.
pub fn alias(value: &str) -> Option<Cow<'_, str>> {
    let (func, rest) = value.trim().split_once('(')?;
    if !func.eq_ignore_ascii_case("var") {
        return None;
    }
    css::custom_name(rest.strip_suffix(')')?)
}

type ConstantCache<'a> = HashMap<(&'a str, usize), Option<Canon>>;

impl Package {
    fn index_tokens(&mut self, tokens: &mut Vec<Token>) {
        let start = tokens.len();
        let mut cache = HashMap::new();
        tokens.extend(self.defs.iter().filter_map(|(name, defs)| {
            // Decoded punctuation can participate in lookups, but inserting
            // it verbatim in var() or a utility class would change its syntax.
            if !name.chars().all(css::name_char) || name.contains(char::REPLACEMENT_CHARACTER) {
                return None;
            }
            let base = defs.iter().find(|d| d.is_base())?;
            let canon = self.resolve(&base.value, 0)?;
            let constant = self.constant(name, 0, &mut cache).is_some();
            Some(Token { name: name.clone(), value: base.value.clone(), canon, constant })
        }));
        self.tokens = start..tokens.len();
        self.has_spacing = tokens[self.tokens.clone()].iter().any(|t| Category::Spacing.accepts(&t.name, &t.canon));
    }

    /// Base-theme value of an expression, following `var()` aliases.
    pub fn resolve(&self, value: &str, depth: usize) -> Option<Canon> {
        match alias(value) {
            Some(name) if depth < 10 => {
                let defs = self.defs.get(name.as_ref())?;
                let base = defs.iter().find(|d| d.is_base())?;
                self.resolve(&base.value, depth + 1)
            }
            Some(_) => None,
            None => Canon::of(value),
        }
    }

    /// The value, only if no theme, media query or component changes it.
    fn constant<'a>(&'a self, name: &'a str, depth: usize, cache: &mut ConstantCache<'a>) -> Option<Canon> {
        // The depth bound breaks cycles. Include it in the key so a failed
        // deep lookup cannot poison a shallower one. Cache failures too.
        if depth > 10 {
            return None;
        }
        if let Some(result) = cache.get(&(name, depth)) {
            return result.clone();
        }
        let result = self.check_overrides(name, depth, cache);
        cache.insert((name, depth), result.clone());
        result
    }

    fn check_overrides<'a>(&'a self, name: &'a str, depth: usize, cache: &mut ConstantCache<'a>) -> Option<Canon> {
        if self.defined_at_runtime(name) {
            return None;
        }
        let mut found: Option<Canon> = None;
        for def in self.defs.get(name)? {
            let v = match alias(&def.value) {
                Some(target) => {
                    let (key, _) = self.defs.get_key_value(target.as_ref())?;
                    self.constant(key, depth + 1, cache)?
                }
                None => Canon::of(&def.value)?,
            };
            match &found {
                Some(f) if !f.same(&v) => return None,
                _ => found = Some(v),
            }
        }
        found
    }

    pub fn defined_at_runtime(&self, name: &str) -> bool {
        self.runtime.contains(name) || self.def_prefixes.iter().any(|p| name.starts_with(p.as_str()))
    }

    /// All alias targets, including those in local overrides, must exist
    /// unconditionally in CSS available here. JSON only supplies suggestions.
    fn visible(&self, name: &str, source: &Visibility<'_>, page_only: bool) -> bool {
        let mut pending = vec![name];
        let mut seen = HashSet::new();
        while let Some(name) = pending.pop() {
            if !seen.insert(name) {
                continue;
            }
            let Some(defs) = self.defs.get(name) else { return false };
            let mut root = false;
            for d in defs {
                if (page_only || d.page_only) && d.rel_path != source.rel {
                    continue;
                }
                let path = d.rel_path.as_str();
                root |= d.scope.unconditional_root
                    && (!source.conditional.contains(path) || source.loaded.contains(path));
                if let Some(target) = alias(&d.value) {
                    let Some((key, _)) = self.defs.get_key_value(target.as_ref()) else { return false };
                    pending.push(key);
                }
            }
            if !root {
                return false;
            }
        }
        true
    }
}

impl Inventory {
    pub fn new(mut packages: BTreeMap<String, Package>, mut external: Package) -> Self {
        let mut tokens = Vec::new();
        for package in packages.values_mut() {
            package.index_tokens(&mut tokens);
        }
        external.index_tokens(&mut tokens);
        Self { packages, external, tokens }
    }

    /// Share the fallback inventory across packages. Never suggest a foreign
    /// value for a name already defined in the consuming package.
    fn suggestions<'a>(&'a self, local: &'a Package) -> impl Iterator<Item = &'a Token> {
        self.tokens[..local.tokens.start].iter()
            .chain(&self.tokens[local.tokens.end..])
            .filter(move |t| !local.defs.contains_key(&t.name))
    }

    pub fn names(&self) -> impl Iterator<Item = &String> {
        self.packages.values().chain([&self.external]).flat_map(|p| p.defs.keys())
    }

    /// Looks for a token to replace `literal` at the given source.
    pub fn find(&self, literal: &str, category: Category, source: &Visibility<'_>, page_only: bool, threshold: f64) -> Match<'_> {
        let Some(want) = Canon::of(literal) else { return Match::None };
        let local = &self.packages[source.package];
        let matches = |t: &&Token| category.accepts(&t.name, &t.canon) && t.canon.same(&want);
        let equal: Vec<&Token> = self.tokens[local.tokens.clone()].iter().filter(matches).collect();
        if !equal.is_empty() {
            let visible = |t: &&&Token| local.visible(&t.name, source, page_only);
            let safe: Vec<&Token> = equal.iter().filter(|t| t.constant).filter(visible).copied().collect();
            let names = equal.iter().map(|t| t.name.as_str()).collect();
            return match safe.as_slice() {
                [one] => Match::Safe(one),
                [] if equal.iter().any(|t| !t.constant) => Match::Unsafe(names, "its value differs between themes or scopes, or is set at runtime"),
                [] => Match::Unsafe(names, "it is not defined in CSS that this file is known to load"),
                _ => Match::Unsafe(names, "several tokens share this value"),
            };
        }
        let mut names = Vec::new();
        for t in self.suggestions(local).filter(matches) {
            if !names.contains(&t.name.as_str()) {
                names.push(t.name.as_str());
                if names.len() == 4 { break; }
            }
        }
        if !names.is_empty() {
            return Match::Unsafe(names, "it is not defined in CSS that this file is known to load");
        }
        let Canon::Color { rgba, .. } = want else { return Match::None };
        self.tokens[local.tokens.clone()].iter().chain(self.suggestions(local))
            .filter_map(|t| match &t.canon {
                Canon::Color { rgba: c, .. } if category == Category::Color => Some((t, color::distance(rgba, *c))),
                _ => None,
            })
            .filter(|(_, d)| *d <= threshold)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map_or(Match::None, |(t, d)| Match::Near(t, d))
    }

    /// Closest token of a length category, for suggestions.
    pub fn nearest_length(&self, px: f64, category: Category, base: f64, package: &str) -> Option<&Token> {
        let local = &self.packages[package];
        self.tokens[local.tokens.clone()].iter().chain(self.suggestions(local))
            .filter(|t| category.accepts(&t.name, &t.canon))
            .filter_map(|t| match t.canon {
                Canon::Length { num, unit } => Some((t, (value::to_px(num, unit, base) - px).abs())),
                _ => None,
            })
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(t, _)| t)
    }

    pub fn of_category(&self, category: Category) -> impl Iterator<Item = &Token> {
        self.tokens.iter().filter(move |t| category.accepts(&t.name, &t.canon))
    }
}
