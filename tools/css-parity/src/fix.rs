//! Applies patches and writes baselines, without ever half-writing a file.

use crate::analyze::{fnv1a, AuditReport, Patch};
use crate::json;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

pub struct FixResult {
    pub file: String,
    pub fixes_applied: usize,
    pub diff: String,
}

pub struct Fixed {
    pub results: Vec<FixResult>,
    pub warnings: Vec<String>,
}

/// Writes to a temporary file beside the target, then renames over it.
pub fn write_atomic(path: &Path, content: &str) -> io::Result<()> {
    let name = path.file_name().map_or_else(Default::default, |n| n.to_string_lossy().into_owned());
    let tmp = path.with_file_name(format!(".{name}.css-parity-{}.tmp", std::process::id()));
    let done = fs::write(&tmp, content)
        .and_then(|()| match fs::metadata(path) {
            Ok(m) => fs::set_permissions(&tmp, m.permissions()),
            Err(_) => Ok(()),
        })
        .and_then(|()| fs::rename(&tmp, path));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done
}

pub fn apply_fixes(report: &AuditReport, dry_run: bool) -> io::Result<Fixed> {
    let mut by_file: BTreeMap<&str, Vec<&Patch>> = BTreeMap::new();
    for p in report.findings.iter().filter_map(|f| f.patch.as_ref()) {
        by_file.entry(&p.file).or_default().push(p);
    }
    let mut out = Fixed { results: Vec::new(), warnings: Vec::new() };
    for (rel, mut patches) in by_file {
        let path = report.root_dir.join(rel);
        let original = fs::read_to_string(&path)?;
        if report.hashes.get(rel) != Some(&fnv1a(&original)) {
            out.warnings.push(format!("{rel} changed while it was being analysed; not modified"));
            continue;
        }
        // Back to front, so earlier offsets stay valid.
        patches.sort_by_key(|p| std::cmp::Reverse((p.start_offset, p.end_offset)));
        let mut updated = original.clone();
        let mut limit = updated.len();
        let mut count = 0;
        for p in patches {
            if p.end_offset > limit || updated.get(p.start_offset..p.end_offset) != Some(p.old_text.as_str()) {
                continue;
            }
            updated.replace_range(p.start_offset..p.end_offset, &p.new_text);
            limit = p.start_offset;
            count += 1;
        }
        if count == 0 {
            continue;
        }
        if !dry_run {
            write_atomic(&path, &updated)?;
        }
        out.results.push(FixResult { file: rel.to_string(), fixes_applied: count, diff: diff(rel, &original, &updated) });
    }
    Ok(out)
}

/// Patches never add or remove lines, so a line-by-line diff is exact.
fn diff(file: &str, before: &str, after: &str) -> String {
    let mut out = vec![format!("--- a/{file}"), format!("+++ b/{file}")];
    for (i, (a, b)) in before.lines().zip(after.lines()).enumerate() {
        if a != b {
            out.push(format!("@@ -{0},1 +{0},1 @@\n-{a}\n+{b}", i + 1));
        }
    }
    out.join("\n")
}

pub fn write_baseline(report: &AuditReport, path: &Path) -> io::Result<()> {
    let fps: Vec<String> = report.findings.iter().map(|f| format!("    {}", json::string(&f.fingerprint))).collect();
    let body = format!(
        "{{\n  \"schemaVersion\": \"1.1\",\n  \"totalFindings\": {},\n  \"fingerprints\": [\n{}\n  ]\n}}\n",
        report.findings.len(),
        fps.join(",\n")
    );
    write_atomic(path, &body)
}
