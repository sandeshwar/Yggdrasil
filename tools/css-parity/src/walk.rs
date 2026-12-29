//! File discovery with real `.gitignore` semantics.

use crate::config::Config;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const EXTENSIONS: &[&str] = &[
    "css", "scss", "sass", "less", "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts", "vue",
    "svelte", "astro", "html", "htm",
];

struct Pattern {
    /// Directory holding the ignore file, relative to the root ("" for root).
    base: String,
    segments: Vec<String>,
    negated: bool,
    dir_only: bool,
}

impl Pattern {
    fn parse(line: &str, base: &str) -> Option<Self> {
        let mut t = line.trim_end();
        if t.is_empty() || t.starts_with('#') {
            return None;
        }
        let negated = t.starts_with('!');
        if negated {
            t = &t[1..];
        }
        let dir_only = t.ends_with('/');
        t = t.trim_end_matches('/');
        let anchored = t.contains('/');
        t = t.trim_start_matches('/');
        if t.is_empty() {
            return None;
        }
        let mut segments: Vec<String> = t.split('/').map(str::to_string).collect();
        if !anchored {
            segments.insert(0, "**".into());
        }
        Some(Self { base: base.to_string(), segments, negated, dir_only })
    }

    fn matches(&self, rel: &str, is_dir: bool) -> bool {
        if self.dir_only && !is_dir {
            return false;
        }
        let rel = if self.base.is_empty() {
            rel
        } else {
            match rel.strip_prefix(&self.base).and_then(|r| r.strip_prefix('/')) {
                Some(r) => r,
                None => return false,
            }
        };
        let parts: Vec<&str> = rel.split('/').collect();
        match_segments(&self.segments, &parts)
    }
}

fn match_segments(pat: &[String], path: &[&str]) -> bool {
    // matched[j] records whether the pattern so far matches path[..j].
    // Each pattern/path pair is visited once, even with adjacent globstars.
    let mut matched = vec![false; path.len() + 1];
    matched[0] = true;
    for (i, p) in pat.iter().enumerate() {
        if p == "**" {
            // A trailing `**` requires at least one remaining segment.
            if i + 1 == pat.len() {
                return matched[..path.len()].contains(&true);
            }
            for j in 1..=path.len() {
                matched[j] |= matched[j - 1];
            }
        } else {
            for j in (1..=path.len()).rev() {
                matched[j] = matched[j - 1] && match_segment(p.as_bytes(), path[j - 1].as_bytes());
            }
            matched[0] = false;
        }
    }
    matched[path.len()]
}

/// `*`, `?` and `[...]` within one path segment.
fn match_segment(p: &[u8], s: &[u8]) -> bool {
    let (mut pi, mut si) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while si < s.len() {
        let step = match p.get(pi) {
            Some(b'*') => {
                star = Some((pi, si));
                pi += 1;
                continue;
            }
            Some(b'?') => Some(1),
            Some(b'[') => p[pi + 1..].iter().position(|c| *c == b']').and_then(|close| {
                let mut set = &p[pi + 1..pi + 1 + close];
                let negate = matches!(set.first(), Some(b'!' | b'^'));
                if negate {
                    set = &set[1..];
                }
                let mut hit = false;
                let mut i = 0;
                while i < set.len() {
                    if i + 2 < set.len() && set[i + 1] == b'-' {
                        hit |= (set[i]..=set[i + 2]).contains(&s[si]);
                        i += 3;
                    } else {
                        hit |= set[i] == s[si];
                        i += 1;
                    }
                }
                (hit != negate).then_some(close + 2)
            }),
            Some(b'\\') if p.get(pi + 1) == Some(&s[si]) => Some(2),
            Some(c) if *c == s[si] => Some(1),
            _ => None,
        };
        match (step, star) {
            (Some(n), _) => {
                pi += n;
                si += 1;
            }
            (None, Some((sp, ss))) => {
                pi = sp + 1;
                si = ss + 1;
                star = Some((sp, ss + 1));
            }
            _ => return false,
        }
    }
    p[pi..].iter().all(|c| *c == b'*')
}

fn ignored(patterns: &[Pattern], rel: &str, is_dir: bool) -> bool {
    patterns
        .iter()
        .rev()
        .find(|p| p.matches(rel, is_dir))
        .is_some_and(|p| !p.negated)
}

pub struct Found {
    pub path: PathBuf,
    pub rel: String,
    pub package: String,
}

#[derive(Default)]
pub struct Walk {
    pub files: Vec<Found>,
    pub warnings: Vec<String>,
}

/// `target` must be canonical. A single file is scanned with its directory as root.
pub fn root_of(target: &Path) -> PathBuf {
    if target.is_file() {
        target.parent().map_or_else(|| target.to_path_buf(), Path::to_path_buf)
    } else {
        target.to_path_buf()
    }
}

fn supported(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".min.css") || lower.ends_with(".min.js") || lower.ends_with(".d.ts") {
        return false;
    }
    lower.rsplit_once('.').is_some_and(|(_, ext)| EXTENSIONS.contains(&ext))
}

pub fn walk(target: &Path, config: &Config, exclude: &[PathBuf]) -> Walk {
    let root = root_of(target);
    let mut out = Walk::default();
    if target.is_file() {
        let rel = target.file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned());
        out.files.push(Found { path: target.to_path_buf(), rel, package: String::new() });
        return out;
    }
    let custom: Vec<Pattern> = config.ignore_patterns.iter().filter_map(|l| Pattern::parse(l, "")).collect();
    let mut git: Vec<Pattern> = Vec::new();
    let mut packages: HashMap<String, String> = HashMap::new();
    let mut symlinks = 0usize;
    // Depth first, parents before children, so deeper ignore files win.
    let mut stack = vec![(root.clone(), String::new())];
    while let Some((dir, rel_dir)) = stack.pop() {
        if let Ok(raw) = fs::read_to_string(dir.join(".gitignore")) {
            git.extend(raw.lines().filter_map(|l| Pattern::parse(l, &rel_dir)));
        }
        let package = if rel_dir.is_empty() || dir.join("package.json").is_file() {
            rel_dir.clone()
        } else {
            let parent = rel_dir.rsplit_once('/').map_or("", |(p, _)| p);
            packages.get(parent).cloned().unwrap_or_default()
        };
        packages.insert(rel_dir.clone(), package.clone());
        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(e) => {
                out.warnings.push(format!("cannot read directory {}: {e}", dir.display()));
                continue;
            }
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let rel = if rel_dir.is_empty() { name.clone() } else { format!("{rel_dir}/{name}") };
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() {
                // Never followed: they loop, and fixes could write outside the root.
                symlinks += 1;
                continue;
            }
            let is_dir = kind.is_dir();
            if exclude.contains(&path)
                || (is_dir && config.ignore_dirs.contains(&name))
                || ignored(&git, &rel, is_dir)
                || ignored(&custom, &rel, is_dir)
            {
                continue;
            }
            if is_dir {
                stack.push((path, rel));
            } else if kind.is_file() && supported(&name) {
                out.files.push(Found { path, rel, package: package.clone() });
            }
        }
    }
    if symlinks > 0 {
        out.warnings.push(format!("{symlinks} symbolic link(s) were not followed"));
    }
    out.files.sort_by(|a, b| a.rel.cmp(&b.rel));
    out
}

/// Apply the same directory pruning and ordered config patterns as the walker.
/// The host supplies root-relative paths and performs extension filtering.
#[allow(dead_code)]
pub(crate) fn memory_filter(config: &Config) -> impl Fn(&str) -> bool + '_ {
    let patterns: Vec<_> = config.ignore_patterns.iter().filter_map(|s| Pattern::parse(s, "")).collect();
    move |rel| {
        for (end, _) in rel.match_indices('/') {
            let dir = &rel[..end];
            if config.ignore_dirs.contains(dir.rsplit('/').next().unwrap_or("")) || ignored(&patterns, dir, true) {
                return false;
            }
        }
        !ignored(&patterns, rel, false)
    }
}
