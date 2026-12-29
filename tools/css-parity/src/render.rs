//! Per-view SVG overlays, an HTML gallery, a DOM overlay script and optional
//! browser screenshots.

use crate::analyze::{fnv1a, AuditReport, Finding, GENERATED_MARKER};
use crate::config::Severity;
use crate::fix::write_atomic;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct RenderedView {
    pub view_name: String,
    pub svg_file: String,
    pub screenshot_file: Option<String>,
    pub margin_issues: usize,
    pub padding_issues: usize,
    pub gap_issues: usize,
    pub other_issues: usize,
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn view_key_from_path(rel_path: &str) -> String {
    let p = Path::new(rel_path);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("view");
    let clean_stem = stem.strip_suffix(".module").unwrap_or(stem);
    if let Some(parent) = p.parent().and_then(|d| d.file_name()).and_then(|s| s.to_str()) {
        if clean_stem.eq_ignore_ascii_case("index") || clean_stem.eq_ignore_ascii_case("styles") {
            return parent.to_string();
        }
    }
    clean_stem.to_string()
}

fn classify_box_issue(f: &Finding) -> &'static str {
    let prop = f.property.as_deref().unwrap_or("").to_ascii_lowercase();
    if prop.contains("margin") {
        "margin"
    } else if prop.contains("padding") {
        "padding"
    } else if prop.contains("gap") {
        "gap"
    } else {
        "other"
    }
}

fn sanitize_filename(name: &str) -> String {
    name.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect()
}

fn find_headless_browser() -> Option<String> {
    let mut candidates: Vec<String> = std::env::var("CSS_PARITY_BROWSER").into_iter().collect();
    candidates.extend(
        [
            "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome", "msedge",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        ]
        .map(String::from),
    );
    candidates
        .into_iter()
        .find(|bin| run_with_timeout(Command::new(bin).arg("--version"), Duration::from_secs(10)))
}

fn run_with_timeout(cmd: &mut Command, limit: Duration) -> bool {
    let Ok(mut child) = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() else {
        return false;
    };
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if started.elapsed() < limit => thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// Chromium rejects running as root with its sandbox on.
fn needs_no_sandbox() -> bool {
    std::env::var_os("CSS_PARITY_NO_SANDBOX").is_some()
        || fs::read_to_string("/proc/self/status")
            .is_ok_and(|s| s.lines().any(|l| l.starts_with("Uid:") && l.split_whitespace().nth(1) == Some("0")))
}

/// Only web addresses reach the browser; anything else could be read as a
/// command-line flag or a local file.
pub fn check_live_url(url: &str) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if (lower.starts_with("http://") || lower.starts_with("https://")) && !url.contains(char::is_whitespace) {
        Ok(())
    } else {
        Err(format!("live URL must start with http:// or https://, got \"{url}\""))
    }
}

fn capture_live_screenshot(browser: &str, url: &str, out_png: &Path) -> bool {
    let _ = fs::remove_file(out_png);
    let mut cmd = Command::new(browser);
    cmd.args(["--headless=new", "--disable-gpu", "--window-size=1440,900"]);
    if needs_no_sandbox() {
        cmd.arg("--no-sandbox");
    }
    cmd.arg(format!("--screenshot={}", out_png.display())).arg(url);
    run_with_timeout(&mut cmd, Duration::from_secs(45)) && out_png.exists()
}

fn render_view_svg(view_name: &str, findings: &[&Finding]) -> String {
    let width = 1040usize;
    let card_h = 156usize;
    let header_h = 92usize;
    let pad = 24usize;
    let max_cards = findings.len().min(18);
    let height = header_h + pad + max_cards * (card_h + 16) + 32;

    let mut margin_n = 0usize;
    let mut padding_n = 0usize;
    let mut gap_n = 0usize;
    let mut other_n = 0usize;
    for f in findings {
        match classify_box_issue(f) {
            "margin" => margin_n += 1,
            "padding" => padding_n += 1,
            "gap" => gap_n += 1,
            _ => other_n += 1,
        }
    }

    let mut svg = String::new();
    svg.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\" viewBox=\"0 0 {width} {height}\">\n"
    ));
    svg.push_str(
        r###"  <defs>
    <pattern id="margin-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="8" stroke="#f97316" stroke-width="1.5" stroke-opacity="0.35" />
    </pattern>
    <pattern id="padding-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
      <line x1="0" y1="0" x2="0" y2="8" stroke="#10b981" stroke-width="1.5" stroke-opacity="0.35" />
    </pattern>
  </defs>
"###,
    );

    svg.push_str(&format!("  <rect width=\"{width}\" height=\"{height}\" fill=\"#0b1120\" rx=\"12\" />\n"));
    svg.push_str(&format!("  <rect x=\"0\" y=\"0\" width=\"{width}\" height=\"{header_h}\" fill=\"#111827\" rx=\"12\" />\n"));
    svg.push_str(&format!(
        "  <text x=\"28\" y=\"38\" fill=\"#f8fafc\" font-family=\"ui-sans-serif, system-ui, sans-serif\" font-size=\"22\" font-weight=\"700\">View: {}</text>\n",
        xml_escape(view_name)
    ));
    svg.push_str(&format!(
        "  <text x=\"28\" y=\"66\" fill=\"#94a3b8\" font-family=\"ui-monospace, monospace\" font-size=\"13\">Margin: {}  |  Padding: {}  |  Gap: {}  |  Other: {}  (showing {}/{})</text>\n",
        margin_n, padding_n, gap_n, other_n, max_cards, findings.len()
    ));

    svg.push_str(
        r##"  <rect x="650" y="24" width="110" height="28" rx="6" fill="#f97316" fill-opacity="0.22" stroke="#f97316" stroke-dasharray="4 2" />
  <text x="705" y="42" text-anchor="middle" fill="#fdba74" font-family="ui-monospace, monospace" font-size="12" font-weight="600">MARGIN</text>
  <rect x="772" y="24" width="110" height="28" rx="6" fill="#10b981" fill-opacity="0.22" stroke="#10b981" />
  <text x="827" y="42" text-anchor="middle" fill="#6ee7b7" font-family="ui-monospace, monospace" font-size="12" font-weight="600">PADDING</text>
  <rect x="894" y="24" width="110" height="28" rx="6" fill="#8b5cf6" fill-opacity="0.22" stroke="#8b5cf6" />
  <text x="949" y="42" text-anchor="middle" fill="#c4b5fd" font-family="ui-monospace, monospace" font-size="12" font-weight="600">GAP / TOKEN</text>
"##,
    );

    for (idx, f) in findings.iter().take(max_cards).enumerate() {
        let y = header_h + pad + idx * (card_h + 16);
        let kind = classify_box_issue(f);
        let is_margin = kind == "margin";
        let is_padding = kind == "padding";
        let is_gap = kind == "gap";

        svg.push_str(&format!(
            "  <rect x=\"24\" y=\"{y}\" width=\"992\" height=\"{card_h}\" rx=\"10\" fill=\"#111827\" stroke=\"#1f2937\" />\n"
        ));

        let bx = 42usize;
        let by = y + 16;
        let bw = 310usize;
        let bh = card_h - 32;

        let m_fill = if is_margin { "url(#margin-hatch)" } else { "#1e293b" };
        let m_stroke = if is_margin { "#f97316" } else { "#334155" };
        let m_sw = if is_margin { "2" } else { "1" };
        svg.push_str(&format!(
            "  <rect x=\"{bx}\" y=\"{by}\" width=\"{bw}\" height=\"{bh}\" rx=\"6\" fill=\"{m_fill}\" stroke=\"{m_stroke}\" stroke-width=\"{m_sw}\" stroke-dasharray=\"5 3\" />\n"
        ));
        svg.push_str(&format!(
            "  <text x=\"{}\" y=\"{}\" fill=\"{}\" font-family=\"ui-monospace, monospace\" font-size=\"10\" font-weight=\"600\">margin{}</text>\n",
            bx + 8,
            by + 13,
            if is_margin { "#fdba74" } else { "#64748b" },
            if is_margin { format!(": {}", xml_escape(f.actual.as_deref().unwrap_or(""))) } else { String::new() }
        ));

        let px_x = bx + 22;
        let px_y = by + 20;
        let px_w = bw - 44;
        let px_h = bh - 40;
        let p_fill = if is_padding { "url(#padding-hatch)" } else { "#0f172a" };
        let p_stroke = if is_padding { "#10b981" } else { "#334155" };
        let p_sw = if is_padding { "2" } else { "1" };
        svg.push_str(&format!(
            "  <rect x=\"{px_x}\" y=\"{px_y}\" width=\"{px_w}\" height=\"{px_h}\" rx=\"4\" fill=\"{p_fill}\" stroke=\"{p_stroke}\" stroke-width=\"{p_sw}\" />\n"
        ));
        svg.push_str(&format!(
            "  <text x=\"{}\" y=\"{}\" fill=\"{}\" font-family=\"ui-monospace, monospace\" font-size=\"10\" font-weight=\"600\">padding{}</text>\n",
            px_x + 8,
            px_y + 13,
            if is_padding { "#6ee7b7" } else { "#64748b" },
            if is_padding { format!(": {}", xml_escape(f.actual.as_deref().unwrap_or(""))) } else { String::new() }
        ));

        let cx = px_x + 18;
        let cy = px_y + 20;
        let cw = px_w - 36;
        let ch = px_h - 32;
        let c_stroke = if is_gap { "#8b5cf6" } else { "#38bdf8" };
        svg.push_str(&format!(
            "  <rect x=\"{cx}\" y=\"{cy}\" width=\"{cw}\" height=\"{ch}\" rx=\"3\" fill=\"#1e293b\" stroke=\"{c_stroke}\" stroke-width=\"1.2\" />\n"
        ));
        let sel_label = truncate_str(f.selector.as_deref().unwrap_or(&f.file), 26);
        svg.push_str(&format!(
            "  <text x=\"{}\" y=\"{}\" text-anchor=\"middle\" fill=\"#e2e8f0\" font-family=\"ui-monospace, monospace\" font-size=\"11\">{}</text>\n",
            cx + cw / 2,
            cy + ch / 2 + 4,
            xml_escape(&sel_label)
        ));

        let rx = 376usize;
        let sev_color = match f.severity {
            Severity::Error => "#ef4444",
            Severity::Warning => "#f59e0b",
            _ => "#38bdf8",
        };
        svg.push_str(&format!(
            "  <rect x=\"{rx}\" y=\"{}\" width=\"72\" height=\"22\" rx=\"4\" fill=\"{sev_color}\" fill-opacity=\"0.2\" stroke=\"{sev_color}\" />\n",
            y + 18
        ));
        svg.push_str(&format!(
            "  <text x=\"{}\" y=\"{}\" text-anchor=\"middle\" fill=\"{sev_color}\" font-family=\"ui-monospace, monospace\" font-size=\"11\" font-weight=\"700\">{}</text>\n",
            rx + 36,
            y + 33,
            f.severity.as_str().to_ascii_uppercase()
        ));
        svg.push_str(&format!(
            "  <text x=\"{}\" y=\"{}\" fill=\"#c084fc\" font-family=\"ui-monospace, monospace\" font-size=\"13\" font-weight=\"600\">{}</text>\n",
            rx + 84,
            y + 33,
            xml_escape(&f.rule_id)
        ));
        svg.push_str(&format!(
            "  <text x=\"{}\" y=\"{}\" fill=\"#94a3b8\" font-family=\"ui-monospace, monospace\" font-size=\"12\">{}:{}</text>\n",
            rx + 310,
            y + 33,
            xml_escape(&truncate_str(&f.file, 34)),
            f.line
        ));

        let prop_line = format!(
            "{}: {}",
            f.property.as_deref().unwrap_or("property"),
            f.actual.as_deref().unwrap_or("")
        );
        svg.push_str(&format!(
            "  <text x=\"{rx}\" y=\"{}\" fill=\"#f8fafc\" font-family=\"ui-monospace, monospace\" font-size=\"13\" font-weight=\"600\">Actual: {}</text>\n",
            y + 66,
            xml_escape(&truncate_str(&prop_line, 66))
        ));

        let fix_line = f.expected.as_deref().unwrap_or(&f.agent_guidance);
        svg.push_str(&format!(
            "  <text x=\"{rx}\" y=\"{}\" fill=\"#6ee7b7\" font-family=\"ui-monospace, monospace\" font-size=\"12\">Fix -&gt; {}</text>\n",
            y + 92,
            xml_escape(&truncate_str(fix_line, 74))
        ));

        let msg_line = truncate_str(&f.message, 84);
        svg.push_str(&format!(
            "  <text x=\"{rx}\" y=\"{}\" fill=\"#cbd5e1\" font-family=\"ui-sans-serif, system-ui, sans-serif\" font-size=\"12\">{}</text>\n",
            y + 120,
            xml_escape(&msg_line)
        ));

        if f.patch.is_some() {
            svg.push_str(&format!(
                "  <rect x=\"912\" y=\"{}\" width=\"88\" height=\"22\" rx=\"4\" fill=\"#10b981\" fill-opacity=\"0.2\" stroke=\"#10b981\" />\n",
                y + 18
            ));
            svg.push_str(&format!(
                "  <text x=\"956\" y=\"{}\" text-anchor=\"middle\" fill=\"#6ee7b7\" font-family=\"ui-monospace, monospace\" font-size=\"10\" font-weight=\"700\">AUTO-FIX</text>\n",
                y + 33
            ));
        }
    }

    svg.push_str("</svg>\n");
    svg
}

fn build_overlay_runtime_js(scale_px: &[f64]) -> String {
    let scale_str: Vec<String> = scale_px.iter().map(|v| format!("{v}")).collect();
    format!(
        r###"// css-parity:generated
// css-parity live DOM padding/margin/gap overlay (paste in DevTools or inject via Playwright)
(() => {{
  const SCALE = new Set([{scale}]);
  const existing = document.getElementById('__css_parity_overlay_root');
  if (existing) existing.remove();
  const root = document.createElement('div');
  root.id = '__css_parity_overlay_root';
  Object.assign(root.style, {{ position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483647' }});
  document.body.appendChild(root);

  const px = (v) => Math.round(parseFloat(v) || 0);
  const offScale = (n) => Math.abs(n) > 1 && !SCALE.has(Math.abs(n));
  let count = 0;

  for (const el of document.querySelectorAll('body *')) {{
    if (el.id === '__css_parity_overlay_root') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    const cs = getComputedStyle(el);
    const m = [px(cs.marginTop), px(cs.marginRight), px(cs.marginBottom), px(cs.marginLeft)];
    const p = [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)];
    const g = px(cs.gap);

    const badM = m.some(offScale);
    const badP = p.some(offScale);
    const badG = offScale(g);
    if (!badM && !badP && !badG) continue;
    count++;

    if (badM) {{
      const box = document.createElement('div');
      Object.assign(box.style, {{
        position: 'fixed',
        left: `${{rect.left - m[3]}}px`, top: `${{rect.top - m[0]}}px`,
        width: `${{rect.width + m[1] + m[3]}}px`, height: `${{rect.height + m[0] + m[2]}}px`,
        background: 'rgba(249,115,22,0.18)', border: '1.5px dashed #f97316', boxSizing: 'border-box'
      }});
      root.appendChild(box);
    }}
    if (badP) {{
      const box = document.createElement('div');
      Object.assign(box.style, {{
        position: 'fixed',
        left: `${{rect.left}}px`, top: `${{rect.top}}px`,
        width: `${{rect.width}}px`, height: `${{rect.height}}px`,
        background: 'rgba(16,185,129,0.20)', border: '1.5px solid #10b981', boxSizing: 'border-box'
      }});
      root.appendChild(box);
    }}
    const tag = document.createElement('div');
    const parts = [];
    if (badM) parts.push(`m:${{m.join('/')}}px`);
    if (badP) parts.push(`p:${{p.join('/')}}px`);
    if (badG) parts.push(`gap:${{g}}px`);
    tag.textContent = parts.join(' ');
    Object.assign(tag.style, {{
      position: 'fixed', left: `${{rect.left}}px`, top: `${{Math.max(2, rect.top - 18)}}px`,
      background: '#0f172a', color: badM ? '#fdba74' : '#6ee7b7',
      font: '600 10px ui-monospace, monospace', padding: '2px 5px', borderRadius: '4px',
      border: `1px solid ${{badM ? '#f97316' : '#10b981'}}`
    }});
    root.appendChild(tag);
  }}
  console.log(`[css-parity] Overlaid ${{count}} elements with off-scale margin/padding/gap.`);
}})();
"###,
        scale = scale_str.join(", ")
    )
}

pub struct Rendered {
    pub views: Vec<RenderedView>,
    pub warnings: Vec<String>,
}

/// Refuses to replace a file in the output directory that we did not write.
fn check_overwrite(path: &Path) -> io::Result<()> {
    match fs::read_to_string(path) {
        Ok(old) if !(old.contains(GENERATED_MARKER) || old.contains("css-parity")) => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("{} exists and was not generated by css-parity; choose an empty output directory", path.display()),
        )),
        _ => Ok(()),
    }
}

/// One view per component: `Button.tsx` and `Button.module.css` share it.
/// Short names are used unless two folders would collide.
fn view_names(files: &[&str]) -> HashMap<String, String> {
    let full = |rel: &str| {
        let no_ext = rel.rsplit_once('.').map_or(rel, |(a, _)| a);
        no_ext.strip_suffix(".module").unwrap_or(no_ext).to_string()
    };
    let mut groups: HashMap<String, HashSet<String>> = HashMap::new();
    for f in files {
        groups.entry(view_key_from_path(f)).or_default().insert(full(f));
    }
    files
        .iter()
        .map(|f| {
            let short = view_key_from_path(f);
            let name = if groups[&short].len() > 1 { full(f) } else { short };
            (f.to_string(), name)
        })
        .collect()
}

fn route_matches(route: &str, view: &str) -> bool {
    let path = route.split(['?', '#']).next().unwrap_or("").trim_matches('/');
    let last = path.rsplit('/').next().unwrap_or("");
    let view = view.rsplit('/').next().unwrap_or(view).to_ascii_lowercase();
    if last.is_empty() {
        matches!(view.as_str(), "home" | "index" | "page" | "app")
    } else {
        view == last.to_ascii_lowercase()
    }
}

pub fn render_views(
    report: &AuditReport,
    out_dir: &Path,
    live_url: Option<&str>,
    routes: &[String],
) -> io::Result<Rendered> {
    if let Some(url) = live_url {
        check_live_url(url).map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;
    }
    fs::create_dir_all(out_dir)?;
    for f in ["index.html", "overlay-runtime.js"] {
        check_overwrite(&out_dir.join(f))?;
    }
    let mut warnings = Vec::new();
    write_atomic(&out_dir.join("overlay-runtime.js"), &build_overlay_runtime_js(&report.spacing_scale_px))?;

    let files: Vec<&str> = report.findings.iter().map(|f| f.file.as_str()).collect();
    let names = view_names(&files);
    let mut by_view: BTreeMap<String, Vec<&Finding>> = BTreeMap::new();
    for f in &report.findings {
        by_view.entry(names[&f.file].clone()).or_default().push(f);
    }

    let mut live_shots: Vec<(String, String)> = Vec::new();
    if let Some(base_url) = live_url {
        match find_headless_browser() {
            None => warnings.push("no Chrome or Chromium found, so no screenshots (set CSS_PARITY_BROWSER)".to_string()),
            Some(bin) => {
                let default = ["/".to_string()];
                let list = if routes.is_empty() { &default[..] } else { routes };
                for (n, route) in list.iter().enumerate() {
                    let route = format!("/{}", route.trim_start_matches('/'));
                    let url = format!("{}{route}", base_url.trim_end_matches('/'));
                    let slug = if route == "/" { "home".to_string() } else { sanitize_filename(route.trim_start_matches('/')) };
                    let png = format!("live_{n}_{}.png", truncate_str(&slug, 60).replace('…', ""));
                    if capture_live_screenshot(&bin, &url, &out_dir.join(&png)) {
                        live_shots.push((route, png));
                    } else {
                        warnings.push(format!("screenshot failed for {url}"));
                    }
                }
            }
        }
    }

    let mut used_files = HashSet::new();
    let mut matched = HashSet::new();
    let mut rendered = Vec::new();
    for (view_name, items) in &by_view {
        let mut safe = sanitize_filename(view_name);
        if safe.len() > 100 || !used_files.insert(safe.to_ascii_lowercase()) {
            safe = format!("{}_{:08x}", truncate_str(&safe, 80).replace('…', ""), fnv1a(view_name) as u32);
        }
        let svg_file = format!("{safe}.overlay.svg");
        write_atomic(&out_dir.join(&svg_file), &render_view_svg(view_name, items))?;
        let count = |kind: &str| items.iter().filter(|f| classify_box_issue(f) == kind).count();
        let screenshot_file = live_shots.iter().find(|(r, _)| route_matches(r, view_name)).map(|(_, png)| png.clone());
        matched.extend(screenshot_file.clone());
        rendered.push(RenderedView {
            view_name: view_name.clone(),
            svg_file,
            screenshot_file,
            margin_issues: count("margin"),
            padding_issues: count("padding"),
            gap_issues: count("gap"),
            other_issues: count("other"),
        });
    }
    // Captures that match no view are still shown.
    let captures_html: String = live_shots
        .iter()
        .filter(|(_, png)| !matched.contains(png))
        .map(|(route, png)| {
            format!(
                "<section class=\"view-card\"><div class=\"view-head\"><h2>Live capture: {}</h2></div><div class=\"view-grid\"><img src=\"{}\" alt=\"live capture\" /></div></section>\n",
                xml_escape(route),
                xml_escape(png)
            )
        })
        .collect();

    let mut cards_html = String::new();
    for rv in &rendered {
        let shot_html = match &rv.screenshot_file {
            Some(png) => format!(
                "<div class=\"shot\"><h4>Live Browser Capture</h4><img src=\"{}\" alt=\"{} live\" /></div>",
                xml_escape(png),
                xml_escape(&rv.view_name)
            ),
            None => String::new(),
        };
        cards_html.push_str(&format!(
            "<section class=\"view-card\" data-margin=\"{}\" data-padding=\"{}\" data-gap=\"{}\">\n\
             <div class=\"view-head\"><h2>{}</h2><div class=\"badges\">\
             <span class=\"b-margin\">Margin: {}</span>\
             <span class=\"b-padding\">Padding: {}</span>\
             <span class=\"b-gap\">Gap: {}</span>\
             <span class=\"b-other\">Other: {}</span></div></div>\n\
             <div class=\"view-grid\">{shot_html}<div class=\"overlay\"><img src=\"{}\" alt=\"{} overlay\" /></div></div>\n\
             </section>\n",
            rv.margin_issues, rv.padding_issues, rv.gap_issues,
            xml_escape(&rv.view_name),
            rv.margin_issues, rv.padding_issues, rv.gap_issues, rv.other_issues,
            xml_escape(&rv.svg_file), xml_escape(&rv.view_name),
        ));
    }

    let html = format!(
        r###"<!doctype html>
<!-- css-parity:generated -->
<html lang="en">
<head>
<meta charset="utf-8" />
<title>css-parity — Visual View Overlays</title>
<style>
  body {{ margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; background: #020617; color: #f8fafc; }}
  header {{ padding: 24px 32px; background: #0f172a; border-bottom: 1px solid #1e293b; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px; }}
  h1 {{ margin: 0; font-size: 20px; }}
  .meta {{ color: #94a3b8; font-size: 13px; font-family: ui-monospace, monospace; }}
  .filters button {{ background: #1e293b; color: #e2e8f0; border: 1px solid #334155; padding: 6px 12px; border-radius: 6px; cursor: pointer; margin-left: 6px; font-size: 12px; }}
  .filters button.active {{ background: #2563eb; border-color: #3b82f6; color: #fff; }}
  main {{ max-width: 1240px; margin: 24px auto; padding: 0 24px; display: flex; flex-direction: column; gap: 24px; }}
  .view-card {{ background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; overflow: hidden; }}
  .view-head {{ padding: 14px 20px; background: #111827; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }}
  .view-head h2 {{ margin: 0; font-size: 16px; }}
  .badges span {{ font-family: ui-monospace, monospace; font-size: 12px; padding: 3px 8px; border-radius: 5px; margin-left: 6px; }}
  .b-margin {{ background: rgba(249,115,22,0.2); color: #fdba74; border: 1px solid #f97316; }}
  .b-padding {{ background: rgba(16,185,129,0.2); color: #6ee7b7; border: 1px solid #10b981; }}
  .b-gap {{ background: rgba(139,92,246,0.2); color: #c4b5fd; border: 1px solid #8b5cf6; }}
  .b-other {{ background: rgba(148,163,184,0.15); color: #cbd5e1; border: 1px solid #475569; }}
  .view-grid {{ padding: 16px; display: grid; grid-template-columns: 1fr; gap: 16px; }}
  .view-grid img {{ width: 100%; height: auto; border-radius: 8px; display: block; }}
</style>
</head>
<body>
<header>
  <div>
    <h1>css-parity — Per-View Padding &amp; Margin Overlays</h1>
    <div class="meta">Score: {score}/100 | Views: {views} | Findings: {findings} | Live DOM script: <code>overlay-runtime.js</code></div>
  </div>
  <div class="filters">
    <button class="active" onclick="filterViews('all', this)">All Views</button>
    <button onclick="filterViews('margin', this)">Margin Issues</button>
    <button onclick="filterViews('padding', this)">Padding Issues</button>
    <button onclick="filterViews('gap', this)">Gap Issues</button>
  </div>
</header>
<main>
{cards}
{captures}
</main>
<script>
function filterViews(kind, btn) {{
  document.querySelectorAll('.filters button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.querySelectorAll('.view-card').forEach(card => {{
    if (kind === 'all') {{ card.style.display = ''; return; }}
    card.style.display = Number(card.dataset[kind] || 0) > 0 ? '' : 'none';
  }});
}}
</script>
</body>
</html>
"###,
        score = report.parity_score,
        views = rendered.len(),
        findings = report.findings.len(),
        cards = cards_html,
        captures = captures_html
    );

    write_atomic(&out_dir.join("index.html"), &html)?;
    Ok(Rendered { views: rendered, warnings })
}
