//! Stdio MCP server.

use crate::analyze::{analyze, AnalyzeOptions};
use crate::config::{rule_meta, RuleMeta, Severity, RULE_CATALOG, VERSION};
use crate::fix::apply_fixes;
use crate::json::{self, JsonValue};
use crate::render::render_views;
use crate::report::format_agent_json;
use std::collections::BTreeMap;
use std::io::{self, BufRead, Read, Write};
use std::panic;
use std::path::PathBuf;

const MAX_MESSAGE: u64 = 16 * 1024 * 1024;
const PROTOCOLS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

type Args = BTreeMap<String, JsonValue>;

pub fn run() {
    let mut reader = io::stdin().lock();
    let mut stdout = io::stdout();
    let mut framed = false;
    loop {
        let mut line = String::new();
        match (&mut reader).take(MAX_MESSAGE).read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let payload = if let Some(len) = trimmed.strip_prefix("Content-Length:") {
            framed = true;
            let Some(len) = len.trim().parse::<u64>().ok().filter(|l| *l <= MAX_MESSAGE) else { break };
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) == 0 || header.trim().is_empty() {
                    break;
                }
            }
            let mut buf = vec![0u8; len as usize];
            if reader.read_exact(&mut buf).is_err() {
                break;
            }
            String::from_utf8_lossy(&buf).into_owned()
        } else {
            trimmed.to_string()
        };
        if let Some(resp) = handle(&payload) {
            let sent = if framed {
                write!(stdout, "Content-Length: {}\r\n\r\n{resp}", resp.len())
            } else {
                writeln!(stdout, "{resp}")
            };
            if sent.and_then(|()| stdout.flush()).is_err() {
                break;
            }
        }
    }
}

fn error(id: &str, code: i32, message: &str) -> String {
    format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"error\":{{\"code\":{code},\"message\":{}}}}}", json::string(message))
}

fn result(id: &str, body: &str) -> String {
    format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{body}}}")
}

pub fn handle(raw: &str) -> Option<String> {
    let req = match json::parse(raw) {
        Ok(JsonValue::Object(o)) => o,
        Ok(_) => return Some(error("null", -32600, "Invalid request")),
        Err(e) => return Some(error("null", -32700, &format!("Parse error: {e}"))),
    };
    // Responses and notifications get no reply.
    let Some(JsonValue::String(method)) = req.get("method") else { return None };
    let id = match req.get("id") {
        Some(JsonValue::Number(n)) => n.to_string(),
        Some(JsonValue::String(s)) => json::string(s),
        Some(JsonValue::Null) => "null".into(),
        None => return None,
        _ => return Some(error("null", -32600, "Invalid id")),
    };
    let empty = BTreeMap::new();
    let params = match req.get("params") {
        Some(JsonValue::Object(m)) => m,
        _ => &empty,
    };
    Some(match method.as_str() {
        "initialize" => {
            let asked = match params.get("protocolVersion") {
                Some(JsonValue::String(s)) => s.as_str(),
                _ => "",
            };
            let version = PROTOCOLS.iter().find(|p| **p == asked).unwrap_or(&PROTOCOLS[0]);
            result(&id, &format!("{{\"protocolVersion\":\"{version}\",\"capabilities\":{{\"tools\":{{}}}},\"serverInfo\":{{\"name\":\"css-parity\",\"version\":\"{VERSION}\"}}}}"))
        }
        "ping" => result(&id, "{}"),
        "tools/list" => result(&id, &format!("{{\"tools\":{TOOLS}}}")),
        "tools/call" => {
            let Some(JsonValue::String(name)) = params.get("name") else {
                return Some(error(&id, -32602, "Missing tool name"));
            };
            let args = match params.get("arguments") {
                Some(JsonValue::Object(m)) => m,
                _ => &empty,
            };
            if !TOOL_NAMES.contains(&name.as_str()) {
                return Some(error(&id, -32602, &format!("Unknown tool: {name}")));
            }
            // A bug in one scan must not take the server down.
            let outcome = panic::catch_unwind(|| execute(name, args))
                .unwrap_or_else(|_| Err("internal error while running the tool".into()));
            let (text, failed) = match outcome {
                Ok(t) => (t, false),
                Err(e) => (e, true),
            };
            result(&id, &format!("{{\"content\":[{{\"type\":\"text\",\"text\":{}}}],\"isError\":{failed}}}", json::string(&text)))
        }
        other => error(&id, -32601, &format!("Method not found: {other}")),
    })
}

const TOOL_NAMES: &[&str] = &["scan_css_parity", "get_token_inventory", "preview_or_apply_fixes", "render_view_overlays", "explain_rule"];

const TOOLS: &str = concat!(
    "[",
    "{\"name\":\"scan_css_parity\",\"description\":\"Scan a codebase for CSS parity issues, Tailwind arbitrary values, CSS-in-JS leaks, theme gaps, and cascade drift.\",\"inputSchema\":{\"type\":\"object\",\"properties\":{\"targetDir\":{\"type\":\"string\"},\"minSeverity\":{\"type\":\"string\",\"enum\":[\"error\",\"warning\",\"info\"]},\"maxFindings\":{\"type\":\"number\"}},\"required\":[\"targetDir\"]}},",
    "{\"name\":\"get_token_inventory\",\"description\":\"List all CSS custom properties, W3C DTCG JSON tokens, themes, and categorized color/spacing/radius/typography tokens.\",\"inputSchema\":{\"type\":\"object\",\"properties\":{\"targetDir\":{\"type\":\"string\"}},\"required\":[\"targetDir\"]}},",
    "{\"name\":\"preview_or_apply_fixes\",\"description\":\"Preview unified diffs (dryRun=true, the default) or apply token auto-fixes that cannot change the computed result (dryRun=false).\",\"inputSchema\":{\"type\":\"object\",\"properties\":{\"targetDir\":{\"type\":\"string\"},\"dryRun\":{\"type\":\"boolean\"}},\"required\":[\"targetDir\"]}},",
    "{\"name\":\"render_view_overlays\",\"description\":\"Render per-view SVG box-model diagrams (margin in orange, padding in green, gap in purple), an HTML gallery, a live DOM overlay script, and optional headless Chromium screenshots.\",\"inputSchema\":{\"type\":\"object\",\"properties\":{\"targetDir\":{\"type\":\"string\"},\"outputDir\":{\"type\":\"string\"},\"liveUrl\":{\"type\":\"string\"},\"routes\":{\"type\":\"array\",\"items\":{\"type\":\"string\"}}},\"required\":[\"targetDir\",\"outputDir\"]}},",
    "{\"name\":\"explain_rule\",\"description\":\"Explain one or all css-parity rule IDs with remediation guidance.\",\"inputSchema\":{\"type\":\"object\",\"properties\":{\"ruleId\":{\"type\":\"string\"}}}}",
    "]"
);

fn text_arg<'a>(args: &'a Args, key: &str) -> Result<Option<&'a str>, String> {
    match args.get(key) {
        None | Some(JsonValue::Null) => Ok(None),
        Some(JsonValue::String(s)) => Ok(Some(s)),
        Some(_) => Err(format!("\"{key}\" must be a string")),
    }
}

fn required(args: &Args, key: &str) -> Result<PathBuf, String> {
    text_arg(args, key)?.filter(|s| !s.is_empty()).map(PathBuf::from).ok_or_else(|| format!("\"{key}\" is required"))
}

fn rule_json(m: &RuleMeta) -> String {
    format!(
        "{{\"id\":{},\"category\":{},\"defaultSeverity\":{},\"summary\":{},\"agentGuidance\":{}}}",
        json::string(m.id),
        json::string(m.category),
        json::string(m.default_severity.as_str()),
        json::string(m.summary),
        json::string(m.agent_guidance)
    )
}

fn execute(name: &str, args: &Args) -> Result<String, String> {
    if name == "explain_rule" {
        return match text_arg(args, "ruleId")? {
            Some(id) => rule_meta(id).map(rule_json).ok_or_else(|| format!("Unknown ruleId: {id}")),
            None => Ok(format!("{{\"rules\":[{}]}}", RULE_CATALOG.iter().map(rule_json).collect::<Vec<_>>().join(","))),
        };
    }
    let target = required(args, "targetDir")?;
    let mut opts = AnalyzeOptions::default();
    match name {
        "scan_css_parity" => {
            if let Some(s) = text_arg(args, "minSeverity")? {
                opts.min_severity = Some(Severity::from_str(s).ok_or("minSeverity must be error, warning or info")?);
            }
            let max = match args.get("maxFindings") {
                None | Some(JsonValue::Null) => 50,
                Some(JsonValue::Number(n)) if *n >= 0.0 => *n as usize,
                Some(_) => return Err("\"maxFindings\" must be a non-negative number".into()),
            };
            Ok(format_agent_json(&analyze(&target, &opts)?, Some(max)))
        }
        "get_token_inventory" => {
            let r = analyze(&target, &opts)?;
            let list = |v: &[crate::analyze::NamedValue]| {
                v.iter()
                    .map(|t| format!("{{\"name\":{},\"value\":{}}}", json::string(&t.name), json::string(&t.value)))
                    .collect::<Vec<_>>()
                    .join(",")
            };
            let themes: Vec<String> = r.themes_detected.iter().map(|t| json::string(t)).collect();
            Ok(format!(
                "{{\"tokensDefined\":{},\"themesDetected\":[{}],\"colors\":[{}],\"spacing\":[{}],\"radius\":[{}],\"fontSize\":[{}]}}",
                r.tokens_defined,
                themes.join(","),
                list(&r.color_tokens),
                list(&r.spacing_tokens),
                list(&r.radius_tokens),
                list(&r.font_size_tokens)
            ))
        }
        "preview_or_apply_fixes" => {
            let dry_run = match args.get("dryRun") {
                None | Some(JsonValue::Null) => true,
                Some(JsonValue::Bool(b)) => *b,
                Some(_) => return Err("\"dryRun\" must be true or false".into()),
            };
            let fixed = apply_fixes(&analyze(&target, &opts)?, dry_run).map_err(|e| e.to_string())?;
            let items: Vec<String> = fixed
                .results
                .iter()
                .map(|f| format!("{{\"file\":{},\"fixesApplied\":{},\"diff\":{}}}", json::string(&f.file), f.fixes_applied, json::string(&f.diff)))
                .collect();
            let warnings: Vec<String> = fixed.warnings.iter().map(|w| json::string(w)).collect();
            Ok(format!(
                "{{\"mode\":{},\"filesAffected\":{},\"warnings\":[{}],\"fixes\":[{}]}}",
                json::string(if dry_run { "dry-run" } else { "applied" }),
                items.len(),
                warnings.join(","),
                items.join(",")
            ))
        }
        "render_view_overlays" => {
            let out_dir = required(args, "outputDir")?;
            let live_url = text_arg(args, "liveUrl")?;
            let routes = match args.get("routes") {
                None | Some(JsonValue::Null) => Vec::new(),
                Some(JsonValue::Array(a)) => a
                    .iter()
                    .map(|v| match v {
                        JsonValue::String(s) => Ok(s.clone()),
                        _ => Err("\"routes\" must be an array of strings".to_string()),
                    })
                    .collect::<Result<Vec<_>, _>>()?,
                Some(_) => return Err("\"routes\" must be an array of strings".into()),
            };
            if let Ok(dir) = std::fs::canonicalize(&out_dir) {
                opts.exclude.push(dir);
            }
            let report = analyze(&target, &opts)?;
            let rendered = render_views(&report, &out_dir, live_url, &routes).map_err(|e| e.to_string())?;
            let views: Vec<String> = rendered
                .views
                .iter()
                .map(|v| {
                    format!(
                        "{{\"view\":{},\"svg\":{},\"screenshot\":{},\"marginIssues\":{},\"paddingIssues\":{},\"gapIssues\":{},\"otherIssues\":{}}}",
                        json::string(&v.view_name),
                        json::string(&v.svg_file),
                        json::opt_string(&v.screenshot_file),
                        v.margin_issues,
                        v.padding_issues,
                        v.gap_issues,
                        v.other_issues
                    )
                })
                .collect();
            let warnings: Vec<String> = rendered.warnings.iter().map(|w| json::string(w)).collect();
            Ok(format!(
                "{{\"outputDir\":{},\"galleryHtml\":\"index.html\",\"liveOverlayScript\":\"overlay-runtime.js\",\"viewsRendered\":{},\"warnings\":[{}],\"views\":[{}]}}",
                json::string(&out_dir.to_string_lossy()),
                views.len(),
                warnings.join(","),
                views.join(",")
            ))
        }
        _ => Err(format!("Unknown tool: {name}")),
    }
}
