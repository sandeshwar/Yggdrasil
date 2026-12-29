//! Terminal, agent JSON, SARIF 2.1.0 and Markdown output.

use crate::analyze::{AuditReport, Finding};
use crate::config::{RULE_CATALOG, VERSION};
use crate::json;

fn encode_uri(path: &str) -> String {
    path.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn cell(s: &str) -> String {
    s.replace('\\', "\\\\").replace('|', "\\|").replace(['\r', '\n'], " ").replace('<', "&lt;")
}

pub fn format_terminal(report: &AuditReport) -> String {
    let mut lines = Vec::new();
    lines.push(String::new());
    lines.push(format!("css-parity audit — {}", report.root_dir.display()));
    lines.push(format!(
        "Score: {}/100  |  Files: {} ({} styles, {} markup)  |  Tokens: {}  |  Themes: {}",
        report.parity_score,
        report.files_scanned,
        report.stylesheets_scanned,
        report.markup_scanned,
        report.tokens_defined,
        if report.themes_detected.is_empty() { "none".to_string() } else { report.themes_detected.join(", ") }
    ));
    let baseline_note = if report.suppressed_by_baseline > 0 {
        format!("  |  {} suppressed by baseline", report.suppressed_by_baseline)
    } else {
        String::new()
    };
    lines.push(format!(
        "Findings: {} errors, {} warnings, {} info  ({} auto-fixable){}",
        report.error_count, report.warning_count, report.info_count, report.auto_fixable_count, baseline_note
    ));
    lines.push(String::new());

    for w in &report.warnings {
        lines.push(format!("warning: {w}"));
    }

    if report.findings.is_empty() {
        lines.push("No CSS parity issues found.".to_string());
        return lines.join("\n");
    }

    let mut cur_file = String::new();
    for f in &report.findings {
        if f.file != cur_file {
            cur_file = f.file.clone();
            lines.push(format!("\n{cur_file}"));
        }
        let fix_tag = if f.patch.is_some() { " [auto-fixable]" } else { "" };
        lines.push(format!(
            "  {}:{}  {:7}  {}  {}{}",
            f.line, f.column, f.severity.as_str(), f.rule_id, f.message, fix_tag
        ));
        if let Some(ref exp) = f.expected {
            lines.push(format!("           -> Fix: {exp}"));
        }
    }
    lines.push(String::new());
    lines.join("\n")
}

fn finding_to_json(f: &Finding) -> String {
    let patch_json = match &f.patch {
        Some(p) => format!(
            "{{\"file\":{},\"startOffset\":{},\"endOffset\":{},\"oldText\":{},\"newText\":{}}}",
            json::string(&p.file), p.start_offset, p.end_offset, json::string(&p.old_text), json::string(&p.new_text)
        ),
        None => "null".to_string(),
    };
    let context = if crate::IN_MEMORY {
        String::new()
    } else {
        let lines: Vec<String> = f
            .context
            .iter()
            .map(|c| format!("{{\"line\":{},\"text\":{},\"highlight\":{}}}", c.line, json::string(&c.text), c.highlight))
            .collect();
        format!(",\"context\":[{}]", lines.join(","))
    };

    format!(
        concat!(
            "{{\"ruleId\":{},\"category\":{},\"severity\":{},\"file\":{},\"line\":{},\"column\":{},",
            "\"selector\":{},\"property\":{},\"actual\":{},\"expected\":{},\"message\":{},",
            "\"confidence\":{},\"autoFixable\":{},\"patch\":{},\"agentGuidance\":{},\"fingerprint\":{}{}}}"
        ),
        json::string(&f.rule_id), json::string(&f.category), json::string(f.severity.as_str()),
        json::string(&f.file), f.line, f.column,
        json::opt_string(&f.selector), json::opt_string(&f.property), json::opt_string(&f.actual), json::opt_string(&f.expected),
        json::string(&f.message), json::string(f.confidence), f.patch.is_some(), patch_json,
        json::string(&f.agent_guidance), json::string(&f.fingerprint), context
    )
}

pub fn format_agent_json(report: &AuditReport, max_findings: Option<usize>) -> String {
    let themes_json: Vec<String> = report.themes_detected.iter().map(|t| json::string(t)).collect();
    let by_rule_json: Vec<String> = report.by_rule.iter().map(|(k, v)| format!("{}:{}", json::string(k), v)).collect();
    let warnings_json: Vec<String> = report.warnings.iter().map(|w| json::string(w)).collect();
    let colors_json: Vec<String> = report.color_tokens.iter().map(|t| format!("{{\"name\":{},\"value\":{}}}", json::string(&t.name), json::string(&t.value))).collect();
    let spacing_json: Vec<String> = report.spacing_tokens.iter().map(|t| format!("{{\"name\":{},\"value\":{}}}", json::string(&t.name), json::string(&t.value))).collect();

    let instructions = if crate::IN_MEMORY { "" } else {
        "  \"instructionsForAgent\": \"Prioritize severity=error findings first. For autoFixable=true items, apply the exact patch or run css-parity --fix. Use render_view_overlays (or --render-views) to inspect per-view padding/margin box-model overlays.\",\n"
    };
    let total = report.error_count + report.warning_count + report.info_count;
    let matched = report.matched_findings.unwrap_or(total);
    let selection = report.matched_findings.map(|n| format!("\"matchedFindings\":{n},")).unwrap_or_default();
    let cap = max_findings.unwrap_or(report.findings.len());
    let findings_json: Vec<String> = report.findings.iter().take(cap).map(finding_to_json).collect();

    format!(
        concat!(
            "{{\n",
            "  \"tool\": \"css-parity\",\n",
            "  \"schemaVersion\": \"1.2\",\n",
            "  \"warnings\": [{}],\n",
            "{}",
            "  \"summary\": {{\"filesScanned\":{},\"stylesheetsScanned\":{},\"markupFilesScanned\":{},\"tokensDefined\":{},\"themesDetected\":[{}],\"totalFindings\":{},{}\"truncated\":{},\"suppressedByBaseline\":{},\"parityScore\":{},\"error\":{},\"warning\":{},\"info\":{},\"autoFixable\":{},\"byRule\":{{{}}}}},\n",
            "  \"tokenInventory\": {{\"colors\":[{}],\"spacing\":[{}]}},\n",
            "  \"findings\": [\n    {}\n  ]\n",
            "}}"
        ),
        warnings_json.join(","), instructions, report.files_scanned, report.stylesheets_scanned, report.markup_scanned, report.tokens_defined,
        themes_json.join(","), total, selection, matched > cap,
        report.suppressed_by_baseline, report.parity_score, report.error_count, report.warning_count,
        report.info_count, report.auto_fixable_count, by_rule_json.join(","),
        colors_json.join(","), spacing_json.join(","), findings_json.join(",\n    ")
    )
}

pub fn format_sarif(report: &AuditReport) -> String {
    let rules_json: Vec<String> = RULE_CATALOG
        .iter()
        .map(|r| {
            format!(
                "{{\"id\":{},\"shortDescription\":{{\"text\":{}}},\"help\":{{\"text\":{}}}}}",
                json::string(r.id), json::string(r.summary), json::string(r.agent_guidance)
            )
        })
        .collect();
    let results_json: Vec<String> = report
        .findings
        .iter()
        .map(|f| {
            let full_msg = match &f.expected {
                Some(e) => format!("{} Suggested fix: {}", f.message, e),
                None => f.message.clone(),
            };
            format!(
                "{{\"ruleId\":{},\"level\":{},\"message\":{{\"text\":{}}},\"partialFingerprints\":{{\"primaryLocationLineHash\":{}}},\"locations\":[{{\"physicalLocation\":{{\"artifactLocation\":{{\"uri\":{}}},\"region\":{{\"startLine\":{},\"startColumn\":{}}}}}}}]}}",
                json::string(&f.rule_id), json::string(f.severity.sarif_level()), json::string(&full_msg),
                json::string(&f.fingerprint), json::string(&encode_uri(&f.file)), f.line, f.column
            )
        })
        .collect();

    format!(
        "{{\"$schema\":\"https://json.schemastore.org/sarif-2.1.0.json\",\"version\":\"2.1.0\",\"runs\":[{{\"tool\":{{\"driver\":{{\"name\":\"css-parity\",\"version\":\"{VERSION}\",\"rules\":[{}]}}}},\"results\":[{}]}}]}}",
        rules_json.join(","), results_json.join(",")
    )
}

pub fn format_markdown(report: &AuditReport) -> String {
    let mut lines = vec![
        "# CSS Parity Audit Report".to_string(),
        String::new(),
        format!("- **Parity Score:** {}/100", report.parity_score),
        format!("- **Files Scanned:** {} ({} stylesheets, {} markup/components)", report.files_scanned, report.stylesheets_scanned, report.markup_scanned),
        format!("- **Tokens Defined:** {} | **Themes:** {}", report.tokens_defined, if report.themes_detected.is_empty() { "None".to_string() } else { report.themes_detected.join(", ") }),
        format!("- **Issues:** {} errors, {} warnings, {} info ({} auto-fixable)", report.error_count, report.warning_count, report.info_count, report.auto_fixable_count),
        String::new(),
    ];
    if report.findings.is_empty() {
        lines.push("No CSS parity issues detected.".to_string());
        return lines.join("\n");
    }
    lines.push("| Severity | Rule | Location | Issue | Suggested Fix |".to_string());
    lines.push("| --- | --- | --- | --- | --- |".to_string());
    for f in &report.findings {
        let msg = cell(&f.message);
        let fix = cell(f.expected.as_deref().unwrap_or(""));
        lines.push(format!("| {} | `{}` | `{}:{}` | {} | {} |", f.severity.as_str(), f.rule_id, f.file, f.line, msg, fix));
    }
    lines.join("\n")
}
