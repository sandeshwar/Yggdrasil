//! Single-use, in-memory adapter. The binary builds the same analyzer modules
//! with the native file loader, full reports and CLI-only commands.
#![allow(dead_code)] // Native entry points in the shared modules.

mod analyze;
mod color;
mod config;
mod css;
mod js;
mod json;
mod report;
mod runtime;
mod scan;
mod tokens;
mod value;
mod walk;

const IN_MEMORY: bool = true;
const MAX_REQUEST: usize = 32 * 1024 * 1024;
const MAX_SOURCE: usize = 4 * 1024 * 1024;

use json::JsonValue;
use std::collections::BTreeMap;

fn string_field(fields: &mut BTreeMap<String, JsonValue>, key: &str) -> Result<String, String> {
    match fields.remove(key) {
        Some(JsonValue::String(s)) => Ok(s),
        _ => Err(format!("Expected a string for {key}")),
    }
}

fn run(input: &str) -> Result<String, String> {
    let JsonValue::Object(mut request) = json::parse(input)? else {
        return Err("Expected an audit object".into());
    };
    let Some(JsonValue::Array(files)) = request.remove("files") else {
        return Err("Expected a files array".into());
    };
    let Some(JsonValue::Object(tokens)) = request.remove("tokens") else {
        return Err("Expected a tokens object".into());
    };
    let mut options = analyze::AnalyzeOptions::default();
    if request.contains_key("ruleId") {
        let rule = string_field(&mut request, "ruleId")?;
        if config::rule_meta(&rule).is_none() { return Err("Invalid CSS rule".into()); }
        options.selection.rule = Some(rule);
    }
    if request.contains_key("severity") {
        let level = string_field(&mut request, "severity")?;
        options.selection.severity = Some(match level.as_str() {
            "error" => config::Severity::Error,
            "warning" => config::Severity::Warning,
            "info" => config::Severity::Info,
            _ => return Err("Invalid CSS severity".into()),
        });
    }
    let mut config = config::Config::default();
    if request.contains_key("config") {
        let raw = string_field(&mut request, "config")?;
        if raw.len() > 64 * 1024 {
            return Err("CSS parity configuration exceeds 64 KiB".into());
        }
        config.apply(&raw).map_err(|e| format!("invalid config: {e}"))?;
    }
    if config.ignore_patterns.iter().any(|p| p.matches('/').count() > 128 || p.matches("**").count() > 8) {
        return Err("Ignore pattern too complex".into());
    }
    if config.token_files.len() > 16 || config.token_files.iter().any(|s| s.len() > 1024) {
        return Err("Too many token files or token path too long".into());
    }
    let read_token = |path: &str| match tokens.get(path) {
        Some(JsonValue::String(s)) if s.len() <= 1024 * 1024 => Ok(s.clone()),
        Some(_) => Err("expected a JSON string up to 1 MiB".to_string()),
        None => Err("not supplied".to_string()),
    };

    let include = walk::memory_filter(&config);
    let mut scans = Vec::new();
    let mut warnings = config.warnings.clone();
    let mut bytes = 0;
    let mut budget = 0;
    for file in files {
        let JsonValue::Object(mut fields) = file else {
            return Err("Expected a file object".into());
        };
        let path = string_field(&mut fields, "path")?;
        let package = string_field(&mut fields, "package")?;
        let text = string_field(&mut fields, "text")?;
        if path.is_empty() || path.len() > 1024 || package.len() > 1024 {
            return Err("Invalid or oversized file path".into());
        }
        if !include(&path) || text.lines().take(3).any(|l| l.contains(analyze::GENERATED_MARKER)) {
            continue;
        }
        bytes += text.len();
        if bytes > MAX_SOURCE || text.len() > 512 * 1024 || scans.len() >= 2000 {
            return Err("CSS scan exceeds file or size limits".into());
        }
        let file = scan::scan(path, package, text);
        // Bound expansion before building cross-file indexes. A rule with N
        // selectors and M declarations can produce N*M drift entries.
        budget += scan_cost(&file);
        if budget > 64 * 1024 * 1024 {
            warnings.push("CSS analysis reached the scan limit. Remaining files omitted.".into());
            break;
        }
        scans.push(file);
    }
    scans.sort_by(|a, b| a.rel.cmp(&b.rel));
    let mut result = analyze::analyze_scans(scans, &config, &options, Default::default(), warnings, read_token)?;
    let mut remaining = 192 * 1024_usize;
    let mut shortened = false;
    for list in [&mut result.color_tokens, &mut result.spacing_tokens] {
        list.retain(|token| {
            let bytes = token.name.len() + token.value.len() + 32;
            if token.name.len() > 1024 || token.value.len() > 1024 || bytes > remaining {
                shortened = true;
                return false;
            }
            remaining -= bytes;
            true
        });
    }
    if shortened {
        result.warnings.push("Large token inventory shortened.".into());
    }
    if result.warnings.len() > 64 {
        result.warnings.truncate(63);
        result.warnings.push("Additional CSS warnings omitted.".into());
    }
    let output = report::format_agent_json(&result, None);
    if output.len() > 4 * 1024 * 1024 {
        return Err("CSS report exceeds 4 MiB. Try a smaller folder.".into());
    }
    Ok(output)
}

fn scan_cost(file: &scan::FileScan) -> u64 {
    let facts = &file.facts;
    let mut cost = (facts.var_refs.len() + facts.classes.len() + facts.inline.len()
        + facts.runtime_defs.len() + facts.used_names.len()) as u64 * 160;
    cost += facts.palette_writes.len() as u64 * 4096;
    for block in facts.sheets.iter().flat_map(|s| &s.blocks) {
        let label = block.label().len() as u64;
        cost += 128 + label;
        for d in &block.decls {
            cost += 320 + block.selectors.len() as u64 * 128;
            if d.prop.starts_with("--") {
                cost += label + (file.rel.len() + file.package.len() + 512) as u64;
            }
        }
    }
    cost
}

fn audit_bytes(bytes: &[u8]) -> String {
    let result = std::str::from_utf8(bytes)
        .map_err(|_| "Invalid UTF-8".to_string())
        .and_then(run);
    result.unwrap_or_else(|e| format!("{{\"error\":{}}}", json::string(&e.chars().take(512).collect::<String>())))
}

#[cfg(target_arch = "wasm32")]
mod abi {
    use std::cell::RefCell;

    // The host writes the request directly into this buffer. Replacing it
    // with the result keeps the bytes alive until the instance is discarded.
    thread_local! {
        static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    #[no_mangle]
    pub extern "C" fn alloc(nbytes: usize) -> *mut u8 {
        if nbytes > super::MAX_REQUEST {
            return std::ptr::null_mut();
        }
        BUFFER.with_borrow_mut(|buf| {
            buf.resize(nbytes, 0);
            buf.as_mut_ptr()
        })
    }

    #[no_mangle]
    pub extern "C" fn audit(ptr: *const u8, nbytes: usize) -> *const u8 {
        BUFFER.with_borrow_mut(|buf| {
            let output = if ptr == buf.as_ptr() && nbytes == buf.len() {
                super::audit_bytes(buf)
            } else {
                r#"{"error":"Invalid audit buffer"}"#.to_string()
            };
            *buf = output.into_bytes();
            buf.as_ptr()
        })
    }

    #[no_mangle]
    pub extern "C" fn result_len() -> usize {
        BUFFER.with_borrow(Vec::len)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn object(value: &JsonValue) -> &BTreeMap<String, JsonValue> {
        let JsonValue::Object(fields) = value else { panic!("Expected object: {value:?}") };
        fields
    }

    fn report(input: &str) -> JsonValue {
        let value = json::parse(&run(input).unwrap()).unwrap();
        assert!(!object(&value).contains_key("instructionsForAgent"));
        value
    }

    fn findings(value: &JsonValue) -> &[JsonValue] {
        let JsonValue::Array(items) = &object(value)["findings"] else { panic!() };
        assert!(items.iter().all(|item| !object(item).contains_key("context")));
        items
    }

    #[test]
    fn all_rules_and_package_scoped_patches() {
        let value = report(r##"{"files":[
            {"path":"b.css","package":"","text":".a{color:blue}"},
            {"path":"a.css","package":"","text":":root{--brand-fg:red;--brand-bg:blue;--unused:#111}.dark{--brand-bg:black}.a{color:red!important;padding:3px 5px 7px 2rem;border-radius:6px;font-size:17px;z-index:77;background:var(--missing)}"},
            {"path":"c.tsx","package":"","text":"<p style={{margin:3}} className='p-[13px]'/>"},
            {"path":"p/d.css","package":"p","text":".a{color:red}"}
        ],"tokens":{}}"##);
        let summary = object(&object(&value)["summary"]);
        let counts = object(&summary["byRule"]);
        for rule in config::RULE_CATALOG {
            assert!(counts.contains_key(rule.id), "missing {}", rule.id);
        }
        for item in findings(&value) {
            let f = object(item);
            if f["ruleId"] == JsonValue::String("hardcoded-color".into()) {
                // Red is constant only in the root package. Blue changes in dark mode.
                if f["file"] == JsonValue::String("a.css".into()) {
                    assert_eq!(object(&f["patch"])["newText"], JsonValue::String("var(--brand-fg)".into()));
                } else {
                    assert_eq!(f["patch"], JsonValue::Null);
                }
            }
        }
    }

    #[test]
    fn config_ignores_directives_and_exact_tokens() {
        let value = report(r##"{"files":[
            {"path":"skip/a.css","package":"","text":"x{color:red}"},
            {"path":"lib/temp/a.css","package":"","text":"x{color:red}"},
            {"path":"b.css","package":"","text":"/* css-parity-ignore-file hardcoded-spacing */\n/* css-parity-ignore-next-line hardcoded-color */\nx{color:red;padding:13px}\ny{color:blue;z-index:82}"}
        ],"config":"{\"ignoreDirs\":[\"temp\"],\"ignorePatterns\":[\"skip/**\"],\"rules\":{\"z-index-chaos\":\"off\",\"hardcoded-color\":\"info\"},\"tokenFiles\":[\"t.json\"]}",
        "tokens":{"t.json":"{\"brand\":{\"$value\":\"blue\"}}","extra.json":"broken"}}"##);
        assert_eq!(object(&object(&value)["summary"])["filesScanned"], JsonValue::Number(1.0));
        assert_eq!(findings(&value).len(), 1);
        let finding = object(&findings(&value)[0]);
        assert_eq!(finding["severity"], JsonValue::String("info".into()));
        assert_eq!(finding["patch"], JsonValue::Null);
        assert!(matches!(&finding["expected"], JsonValue::String(s) if s.contains("--brand")));
    }

    #[test]
    fn errors_are_json_and_never_resolve_paths() {
        for input in [
            "{", r#"{"files":[],"tokens":{},"config":"[]"}"#,
            r#"{"files":[],"tokens":{"t.json":"{}"},"config":"{\"tokenFiles\":[\"./t.json\"]}"}"#,
            r#"{"files":[],"tokens":{"t":"{"},"config":"{\"tokenFiles\":[\"t\"]}"}"#,
        ] {
            let value = json::parse(&audit_bytes(input.as_bytes())).unwrap();
            assert!(matches!(object(&value)["error"], JsonValue::String(_)));
        }
    }

    #[test]
    fn dense_line_keeps_late_errors_and_counts_every_hit() {
        let css = format!(".a{{{}color:red}}", "padding:13px;".repeat(3000));
        let input = format!(r#"{{"files":[{{"path":"a.css","package":"","text":{}}}],"tokens":{{}}}}"#, json::string(&css));
        let value = report(&input);
        let summary = object(&object(&value)["summary"]);
        assert_eq!(summary["totalFindings"], JsonValue::Number(3001.0));
        assert_eq!(summary["truncated"], JsonValue::Bool(true));
        assert_eq!(findings(&value).len(), 500);
        assert_eq!(object(&findings(&value)[0])["severity"], JsonValue::String("error".into()));
    }
}
