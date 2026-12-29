//! css-parity, zero-dependency CSS styling parity auditor, visual overlay
//! renderer and MCP server.
//!
//! Build:  cargo build --release
//!   or:   rustc -O --edition 2021 src/main.rs -o css-parity

mod analyze;
mod color;
mod config;
mod css;
mod fix;
mod js;
mod json;
mod mcp;
mod render;
mod report;
mod runtime;
mod scan;
mod tokens;
mod value;
mod walk;

const IN_MEMORY: bool = false;

use analyze::{analyze, AnalyzeOptions, AuditReport};
use config::{Config, Severity, VERSION};
use std::collections::{BTreeMap, HashSet};
use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process;
use std::thread;
use std::time::{Duration, SystemTime};

const HELP: &str = r#"css-parity — Zero-dependency Rust CSS parity auditor, visual overlay renderer & MCP server

Usage:
  css-parity [target] [options]
  css-parity --mcp

Options:
  --format <terminal|agent|json|sarif|markdown|md>  Output format (default: terminal)
  --config <path>             Path to css-parity.config.json
  --tokens <path>             External W3C DTCG JSON token file (repeatable)
  --fix                       Apply auto-fixes that cannot change the computed result
  --dry-run                   Preview auto-fixes as unified diffs
  --render-views <dir>        Render per-view SVG diagrams + HTML gallery
  --live-url <url>            Running app (http/https) for headless Chromium screenshots
  --routes <r1,r2,...>        Routes to capture with --live-url (default: /)
  --watch                     Re-run automatically on file changes
  --baseline <path>           Suppress findings present in baseline JSON
  --write-baseline <path>     Write current findings to baseline JSON
  --fail-on <error|warning|info|none>  Exit 1 at this severity or above (default: error)
  --severity <error|warning|info>      Minimum severity to show (default: info)
  --rule <ruleId>             Only run this rule (repeatable)
  --mcp                       Run as stdio MCP server
  --version, -V               Show the version
  --help, -h                  Show this help

Suppress in source: css-parity-ignore-line, css-parity-ignore-next-line or
css-parity-ignore-file, optionally followed by rule ids.

Exit codes: 0 clean, 1 findings at --fail-on, 2 usage or configuration error."#;

struct Cli {
    target: PathBuf,
    format: String,
    write_baseline: Option<PathBuf>,
    render_dir: Option<PathBuf>,
    live_url: Option<String>,
    routes: Vec<String>,
    fix: bool,
    dry_run: bool,
    watch: bool,
    mcp: bool,
    fail_on: Severity,
    opts: AnalyzeOptions,
}

/// Ignores a closed pipe, as in `css-parity . | head`.
fn out(text: &str) {
    let _ = writeln!(std::io::stdout(), "{text}");
}

fn parse_args(args: &[String]) -> Result<Option<Cli>, String> {
    let mut cli = Cli {
        target: PathBuf::from("."),
        format: "terminal".into(),
        write_baseline: None,
        render_dir: None,
        live_url: None,
        routes: Vec::new(),
        fix: false,
        dry_run: false,
        watch: false,
        mcp: false,
        fail_on: Severity::Error,
        opts: AnalyzeOptions::default(),
    };
    let mut targets = 0;
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        let mut value = || it.next().filter(|v| !v.starts_with("--")).cloned().ok_or_else(|| format!("{arg} needs a value"));
        match arg.as_str() {
            "--help" | "-h" => {
                out(HELP);
                return Ok(None);
            }
            "--version" | "-V" => {
                out(&format!("css-parity {VERSION}"));
                return Ok(None);
            }
            "--mcp" => cli.mcp = true,
            "--fix" => cli.fix = true,
            "--dry-run" => cli.dry_run = true,
            "--watch" => cli.watch = true,
            "--format" => {
                cli.format = value()?;
                if !["terminal", "agent", "json", "sarif", "markdown", "md"].contains(&cli.format.as_str()) {
                    return Err(format!("unknown format \"{}\"", cli.format));
                }
            }
            "--config" => cli.opts.config_path = Some(value()?.into()),
            "--tokens" => cli.opts.extra_token_files.push(value()?),
            "--render-views" => cli.render_dir = Some(value()?.into()),
            "--live-url" => {
                let url = value()?;
                render::check_live_url(&url)?;
                cli.live_url = Some(url);
            }
            "--routes" => cli.routes = value()?.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect(),
            "--baseline" => cli.opts.baseline_path = Some(value()?.into()),
            "--write-baseline" => cli.write_baseline = Some(value()?.into()),
            "--fail-on" => {
                let v = value()?;
                cli.fail_on = Severity::from_str(&v).ok_or_else(|| format!("unknown severity \"{v}\""))?;
            }
            "--severity" => {
                let v = value()?;
                cli.opts.min_severity = Some(Severity::from_str(&v).ok_or_else(|| format!("unknown severity \"{v}\""))?);
            }
            "--rule" => {
                cli.opts.rule_filter.insert(value()?);
            }
            a if !a.starts_with('-') => {
                targets += 1;
                if targets > 1 {
                    return Err("only one target can be scanned at a time".into());
                }
                cli.target = a.into();
            }
            other => return Err(format!("unknown option: {other}")),
        }
    }
    if cli.live_url.is_some() && cli.render_dir.is_none() {
        return Err("--live-url needs --render-views".into());
    }
    if cli.fix && cli.dry_run {
        return Err("use either --fix or --dry-run".into());
    }
    analyze::check_rules(&cli.opts.rule_filter)?;
    Ok(Some(cli))
}

fn run_once(cli: &mut Cli) -> Result<AuditReport, String> {
    // Never scan our own output, or watch mode would feed on itself.
    cli.opts.exclude = cli
        .render_dir
        .iter()
        .chain(&cli.write_baseline)
        .filter_map(|p| fs::canonicalize(p).ok())
        .collect();
    let report = analyze(&cli.target, &cli.opts)?;
    if let Some(bp) = &cli.write_baseline {
        fix::write_baseline(&report, bp).map_err(|e| format!("cannot write baseline: {e}"))?;
        eprintln!("Wrote baseline ({} findings) to {}", report.findings.len(), bp.display());
    }
    if let Some(dir) = &cli.render_dir {
        let rendered = render::render_views(&report, dir, cli.live_url.as_deref(), &cli.routes).map_err(|e| e.to_string())?;
        for w in &rendered.warnings {
            eprintln!("warning: {w}");
        }
        eprintln!("Rendered {} view overlay(s) + gallery at {}", rendered.views.len(), dir.join("index.html").display());
    }
    if cli.fix || cli.dry_run {
        let fixed = fix::apply_fixes(&report, cli.dry_run).map_err(|e| format!("cannot apply fixes: {e}"))?;
        for w in report.warnings.iter().chain(&fixed.warnings) {
            eprintln!("warning: {w}");
        }
        if fixed.results.is_empty() {
            out("No safe deterministic auto-fixes available.");
        }
        for r in fixed.results {
            out(&format!("{} {} ({} changes)", if cli.fix { "Fixed" } else { "Would fix" }, r.file, r.fixes_applied));
            if cli.dry_run {
                out(&r.diff);
            }
        }
        return Ok(report);
    }
    match cli.format.as_str() {
        "agent" | "json" => out(&report::format_agent_json(&report, None)),
        "sarif" => {
            for w in &report.warnings {
                eprintln!("warning: {w}");
            }
            out(&report::format_sarif(&report));
        }
        "markdown" | "md" => {
            for w in &report.warnings {
                eprintln!("warning: {w}");
            }
            out(&report::format_markdown(&report));
        }
        _ => out(&report::format_terminal(&report)),
    }
    Ok(report)
}

/// Modification times of everything that can change the result.
fn snapshot(cli: &Cli) -> BTreeMap<PathBuf, SystemTime> {
    let mut map = BTreeMap::new();
    let Ok(target) = fs::canonicalize(&cli.target) else { return map };
    let root = walk::root_of(&target);
    let cfg = Config::load(&root, cli.opts.config_path.as_deref(), &cli.opts.extra_token_files).unwrap_or_default();
    let exclude: HashSet<PathBuf> = cli.render_dir.iter().filter_map(|p| fs::canonicalize(p).ok()).collect();
    let mut paths: Vec<PathBuf> = walk::walk(&target, &cfg, &exclude.into_iter().collect::<Vec<_>>())
        .files
        .into_iter()
        .map(|f| f.path)
        .collect();
    paths.push(root.join("css-parity.config.json"));
    paths.extend(cfg.token_files.iter().map(|t| root.join(t)));
    paths.extend(cli.opts.config_path.clone());
    paths.extend(cli.opts.baseline_path.clone());
    for p in paths {
        if let Ok(t) = fs::metadata(Path::new(&p)).and_then(|m| m.modified()) {
            map.insert(p, t);
        }
    }
    map
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let fail = |e: String| -> ! {
        eprintln!("css-parity error: {e}");
        process::exit(2);
    };
    let mut cli = match parse_args(&args) {
        Ok(Some(c)) => c,
        Ok(None) => return,
        Err(e) => fail(e),
    };
    if cli.mcp {
        mcp::run();
        return;
    }
    // Taken before the run, so edits made while it runs are not missed.
    let mut previous = if cli.watch { snapshot(&cli) } else { BTreeMap::new() };
    let report = match run_once(&mut cli) {
        Ok(r) => r,
        Err(e) if cli.watch => {
            eprintln!("css-parity error: {e}");
            watch(&mut cli, previous);
        }
        Err(e) => fail(e),
    };
    if cli.watch {
        // The render directory may only now exist and be excluded.
        previous.retain(|p, _| !cli.render_dir.as_ref().and_then(|d| fs::canonicalize(d).ok()).is_some_and(|d| p.starts_with(d)));
        watch(&mut cli, previous);
    }
    if !cli.fix && !cli.dry_run && cli.fail_on != Severity::Off && report.highest >= cli.fail_on {
        process::exit(1);
    }
}

fn watch(cli: &mut Cli, mut previous: BTreeMap<PathBuf, SystemTime>) -> ! {
    eprintln!("Watching {} for CSS/component changes (Ctrl+C to stop)...", cli.target.display());
    loop {
        thread::sleep(Duration::from_millis(500));
        let next = snapshot(cli);
        if next != previous {
            previous = next;
            eprintln!("\n[css-parity] Change detected, re-auditing...");
            if let Err(e) = run_once(cli) {
                eprintln!("css-parity error: {e}");
            }
            // With --fix our own edits are part of the new state.
            if cli.fix {
                previous = snapshot(cli);
            }
        }
    }
}
