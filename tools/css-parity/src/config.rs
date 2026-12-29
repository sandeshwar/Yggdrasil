use crate::json::{self, JsonValue};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

pub const VERSION: &str = "0.3.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Severity {
    Off = 0,
    Info = 1,
    Warning = 2,
    Error = 3,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Off => "off",
            Severity::Info => "info",
            Severity::Warning => "warning",
            Severity::Error => "error",
        }
    }

    pub fn sarif_level(self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
            Severity::Info | Severity::Off => "note",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s.to_ascii_lowercase().as_str() {
            "error" => Some(Severity::Error),
            "warning" | "warn" => Some(Severity::Warning),
            "info" | "note" => Some(Severity::Info),
            "off" | "none" => Some(Severity::Off),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct RuleMeta {
    pub id: &'static str,
    pub category: &'static str,
    pub default_severity: Severity,
    pub summary: &'static str,
    pub agent_guidance: &'static str,
}

pub const RULE_CATALOG: &[RuleMeta] = &[
    RuleMeta {
        id: "hardcoded-color",
        category: "tokens",
        default_severity: Severity::Error,
        summary: "Raw color literal (hex, rgb, hsl, oklch, oklab, named) used instead of a design token.",
        agent_guidance: "Replace the raw color literal with the suggested var(--...) token, or define a semantic color token in your root theme file if none matches.",
    },
    RuleMeta {
        id: "hardcoded-spacing",
        category: "tokens",
        default_severity: Severity::Warning,
        summary: "Raw margin, padding, or gap dimension used outside spacing tokens or design scale.",
        agent_guidance: "Replace with the matching spacing token var(--space-*) or align the value to the project spacing scale.",
    },
    RuleMeta {
        id: "hardcoded-typography",
        category: "tokens",
        default_severity: Severity::Warning,
        summary: "Hardcoded font-size or font-family bypassing centralized typography tokens.",
        agent_guidance: "Use centralized typography custom properties (e.g., var(--font-sans), var(--text-base)) to keep typographic parity.",
    },
    RuleMeta {
        id: "hardcoded-radius-shadow",
        category: "tokens",
        default_severity: Severity::Warning,
        summary: "Hardcoded border-radius or box-shadow literal instead of surface/elevation tokens.",
        agent_guidance: "Replace with the nearest border-radius or shadow token (e.g., var(--radius-md), var(--shadow-sm)).",
    },
    RuleMeta {
        id: "tailwind-arbitrary-value",
        category: "tokens",
        default_severity: Severity::Warning,
        summary: "Tailwind arbitrary bracket value (e.g., bg-[#...], p-[13px], m-[18px]) bypasses theme scale.",
        agent_guidance: "Replace the arbitrary bracket utility with a standard theme utility or CSS variable utility (e.g., p-4 or bg-[var(--color-primary)]).",
    },
    RuleMeta {
        id: "undefined-var",
        category: "parity",
        default_severity: Severity::Error,
        summary: "CSS custom property referenced via var() is never defined in the scanned codebase.",
        agent_guidance: "Fix the typo in the variable name, define the missing token in your root theme stylesheet, or verify runtime injection.",
    },
    RuleMeta {
        id: "unused-token",
        category: "hygiene",
        default_severity: Severity::Info,
        summary: "CSS custom property defined in a theme/root block is never referenced anywhere.",
        agent_guidance: "Remove the dead token to keep the theme surface clean, or verify dynamic JavaScript consumption.",
    },
    RuleMeta {
        id: "theme-parity-gap",
        category: "parity",
        default_severity: Severity::Error,
        summary: "A theme block (e.g., dark mode) is missing a semantic custom property defined in the baseline/sibling theme.",
        agent_guidance: "Add the missing custom property with an appropriate theme value inside the flagged theme selector so all themes maintain parity.",
    },
    RuleMeta {
        id: "duplicate-selector-drift",
        category: "cascade",
        default_severity: Severity::Warning,
        summary: "The same global selector is declared in multiple files with conflicting values for the same CSS property.",
        agent_guidance: "Consolidate the duplicated selector into one shared stylesheet or scope component styles (e.g., CSS Modules).",
    },
    RuleMeta {
        id: "important-override",
        category: "cascade",
        default_severity: Severity::Warning,
        summary: "Use of !important indicates specificity escalation and fragile cascade overrides.",
        agent_guidance: "Remove !important and resolve specificity cleanly via simplified selectors or CSS @layer ordering.",
    },
    RuleMeta {
        id: "z-index-chaos",
        category: "scale",
        default_severity: Severity::Warning,
        summary: "Arbitrary magic z-index number outside the defined stacking scale or z-index tokens.",
        agent_guidance: "Replace the magic z-index number with a semantic stacking token (e.g., var(--z-modal)) or a value from allowedZIndex.",
    },
    RuleMeta {
        id: "inline-style-leak",
        category: "architecture",
        default_severity: Severity::Warning,
        summary: "Hardcoded literal visual properties in inline JSX/HTML style attributes bypass centralized theming.",
        agent_guidance: "Move static visual styles into a tokenized CSS class; keep inline styles strictly for dynamic runtime coordinates/transforms.",
    },
    RuleMeta {
        id: "unit-inconsistency",
        category: "parity",
        default_severity: Severity::Info,
        summary: "Mixed CSS length units (px vs rem) used inconsistently across the same property family.",
        agent_guidance: "Standardize the property to match the codebase dominant unit (e.g., convert px to rem using baseFontSize).",
    },
];

pub fn rule_meta(id: &str) -> Option<&'static RuleMeta> {
    RULE_CATALOG.iter().find(|r| r.id == id)
}

#[derive(Debug, Clone)]
pub struct Config {
    pub ignore_dirs: HashSet<String>,
    pub ignore_patterns: Vec<String>,
    pub ignore_var_prefixes: Vec<String>,
    pub token_files: Vec<String>,
    pub base_font_size: f64,
    pub color_match_threshold: f64,
    pub spacing_scale_px: Vec<f64>,
    pub allowed_z_index: Vec<i64>,
    pub preferred_typography_unit: String,
    pub preferred_spacing_unit: String,
    pub rules: HashMap<String, Severity>,
    pub warnings: Vec<String>,
}

impl Default for Config {
    fn default() -> Self {
        let ignore_dirs = [
            "node_modules", ".git", "dist", "build", "target", ".next", ".nuxt", ".svelte-kit",
            "coverage", "out", "vendor", ".turbo", ".cache", "__pycache__", "storybook-static",
            ".storybook",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        // Variables injected at runtime by third-party frameworks.
        let ignore_var_prefixes = [
            "--tw-", "--radix-", "--chakra-", "--mui-", "--mantine-", "--next-", "--webkit-", "--bs-",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        Self {
            ignore_dirs,
            ignore_patterns: Vec::new(),
            ignore_var_prefixes,
            token_files: Vec::new(),
            base_font_size: 16.0,
            color_match_threshold: 28.0,
            spacing_scale_px: vec![
                0.0, 2.0, 4.0, 8.0, 12.0, 16.0, 20.0, 24.0, 32.0, 40.0, 48.0, 64.0, 80.0, 96.0,
            ],
            allowed_z_index: vec![-1, 0, 1, 10, 20, 30, 40, 50, 100, 200, 300, 400, 500],
            preferred_typography_unit: "rem".to_string(),
            preferred_spacing_unit: "auto".to_string(),
            rules: RULE_CATALOG
                .iter()
                .map(|r| (r.id.to_string(), r.default_severity))
                .collect(),
            warnings: Vec::new(),
        }
    }
}

fn strings(key: &str, v: &JsonValue) -> Result<Vec<String>, String> {
    let JsonValue::Array(a) = v else {
        return Err(format!("\"{key}\" must be an array of strings"));
    };
    a.iter()
        .map(|i| match i {
            JsonValue::String(s) => Ok(s.clone()),
            _ => Err(format!("\"{key}\" must be an array of strings")),
        })
        .collect()
}

fn numbers(key: &str, v: &JsonValue) -> Result<Vec<f64>, String> {
    let JsonValue::Array(a) = v else {
        return Err(format!("\"{key}\" must be an array of numbers"));
    };
    a.iter()
        .map(|i| match i {
            JsonValue::Number(n) => Ok(*n),
            _ => Err(format!("\"{key}\" must be an array of numbers")),
        })
        .collect()
}

fn number(key: &str, v: &JsonValue) -> Result<f64, String> {
    match v {
        JsonValue::Number(n) if n.is_finite() && *n >= 0.0 => Ok(*n),
        _ => Err(format!("\"{key}\" must be a non-negative number")),
    }
}

fn unit(key: &str, v: &JsonValue) -> Result<String, String> {
    match v {
        JsonValue::String(s) if matches!(s.as_str(), "px" | "rem" | "auto") => Ok(s.clone()),
        _ => Err(format!("\"{key}\" must be \"px\", \"rem\" or \"auto\"")),
    }
}

impl Config {
    /// Loads configuration. A broken or missing explicit config is an error:
    /// silently falling back to defaults would change what a CI run checks.
    pub fn load(
        root: &Path,
        explicit: Option<&Path>,
        extra_token_files: &[String],
    ) -> Result<Self, String> {
        let mut cfg = Config::default();
        let path = match explicit {
            Some(p) => Some(PathBuf::from(p)),
            None => Some(root.join("css-parity.config.json")).filter(|p| p.exists()),
        };
        if let Some(p) = path {
            let raw = fs::read_to_string(&p)
                .map_err(|e| format!("cannot read config {}: {e}", p.display()))?;
            cfg.apply(&raw)
                .map_err(|e| format!("invalid config {}: {e}", p.display()))?;
        }
        for tf in extra_token_files {
            if !cfg.token_files.contains(tf) {
                cfg.token_files.push(tf.clone());
            }
        }
        Ok(cfg)
    }

    pub(crate) fn apply(&mut self, raw: &str) -> Result<(), String> {
        let JsonValue::Object(map) = json::parse(raw)? else {
            return Err("top level must be an object".into());
        };
        for (k, v) in &map {
            match k.as_str() {
                "$schema" => {}
                "baseFontSize" => {
                    self.base_font_size = number(k, v)?;
                    if self.base_font_size <= 0.0 {
                        return Err("\"baseFontSize\" must be above 0".into());
                    }
                }
                "colorMatchThreshold" => self.color_match_threshold = number(k, v)?,
                "ignoreDirs" => self.ignore_dirs.extend(strings(k, v)?),
                "ignorePatterns" => self.ignore_patterns.extend(strings(k, v)?),
                "ignoreVarPrefixes" => self.ignore_var_prefixes.extend(strings(k, v)?),
                "tokenFiles" => self.token_files.extend(strings(k, v)?),
                "spacingScalePx" => self.spacing_scale_px = numbers(k, v)?,
                "allowedZIndex" => {
                    self.allowed_z_index = numbers(k, v)?.iter().map(|n| *n as i64).collect()
                }
                "preferredUnits" => {
                    let JsonValue::Object(units) = v else {
                        return Err("\"preferredUnits\" must be an object".into());
                    };
                    for (uk, uv) in units {
                        match uk.as_str() {
                            "typography" => self.preferred_typography_unit = unit(uk, uv)?,
                            "spacing" => self.preferred_spacing_unit = unit(uk, uv)?,
                            _ => self.warnings.push(format!("unknown config key preferredUnits.{uk}")),
                        }
                    }
                }
                "rules" => {
                    let JsonValue::Object(rules) = v else {
                        return Err("\"rules\" must be an object".into());
                    };
                    for (id, sev) in rules {
                        if rule_meta(id).is_none() {
                            return Err(format!("unknown rule \"{id}\""));
                        }
                        let sev = match sev {
                            JsonValue::String(s) => Severity::from_str(s),
                            _ => None,
                        }
                        .ok_or_else(|| format!("rule \"{id}\" needs error, warning, info or off"))?;
                        self.rules.insert(id.clone(), sev);
                    }
                }
                _ => self.warnings.push(format!("unknown config key \"{k}\"")),
            }
        }
        Ok(())
    }

    pub fn rule_severity(&self, rule_id: &str) -> Severity {
        self.rules.get(rule_id).copied().unwrap_or(Severity::Warning)
    }

    pub fn is_ignored_var(&self, name: &str) -> bool {
        self.ignore_var_prefixes.iter().any(|p| name.starts_with(p.as_str()))
    }
}
