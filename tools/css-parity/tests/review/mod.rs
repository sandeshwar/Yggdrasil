//! Additional CLI regressions share the same temporary project and binary.
use super::Project;

mod rules;
mod runtime;
mod script;

impl Project {
    // Both clean scans and scans with error findings are expected here.
    fn audit(&self, args: &[&str]) -> String {
        let mut options = vec!["."];
        options.extend_from_slice(args);
        let (code, out, err) = self.run(&options);
        assert!(matches!(code, 0 | 1), "{err}");
        out
    }

    fn rule(&self, id: &str) -> Vec<String> {
        self.audit(&["--rule", id]).lines().filter(|s| s.contains(&format!("  {id}  ")))
            .map(|s| s.trim().to_string()).collect()
    }

    fn missing(&self, names: &[&str]) {
        let findings = self.rule("undefined-var");
        assert_eq!(findings.len(), names.len(), "{findings:?}");
        for name in names {
            assert!(findings.iter().any(|line| line.contains(&format!("\"--{name}\""))), "{name}: {findings:?}");
        }
    }
}
