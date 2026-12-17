use crate::drift::{normalize_path, path_matches_pattern};
use crate::model::{Graph, ImplCheckReport, NodeImplStatus, Status};
use crate::storage::{parse_checklist_progress, read_node_spec};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_SCAN_FILES: usize = 15_000;
const MAX_READ_BYTES: u64 = 512 * 1024;
const SKIP_DIRS: &[&str] = &[
    ".git",
    ".bloxd",
    "node_modules",
    "target",
    "dist",
    "build",
    "__pycache__",
    ".venv",
    ".next",
    ".turbo",
    ".cache",
    "out",
];

fn count_non_empty_lines(path: &Path) -> u32 {
    let Ok(meta) = fs::metadata(path) else {
        return 0;
    };
    if !meta.is_file() || meta.len() == 0 {
        return 0;
    }
    if meta.len() > MAX_READ_BYTES {
        return 1;
    }
    let Ok(bytes) = fs::read(path) else {
        return 0;
    };
    if bytes.iter().take(1024).any(|&b| b == 0) {
        return 1;
    }
    let text = String::from_utf8_lossy(&bytes);
    text.lines().filter(|l| !l.trim().is_empty()).count() as u32
}

fn collect_repo_files(project_dir: &Path) -> Vec<(String, u32)> {
    let mut out = Vec::new();
    let mut stack: Vec<PathBuf> = vec![project_dir.to_path_buf()];

    while let Some(dir) = stack.pop() {
        if out.len() >= MAX_SCAN_FILES {
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if path.is_dir() {
                if SKIP_DIRS.contains(&name_str.as_ref()) {
                    continue;
                }
                stack.push(path);
            } else if path.is_file() {
                if out.len() >= MAX_SCAN_FILES {
                    break;
                }
                if let Ok(rel) = path.strip_prefix(project_dir) {
                    let norm = normalize_path(&rel.to_string_lossy());
                    let loc = count_non_empty_lines(&path);
                    out.push((norm, loc));
                }
            }
        }
    }

    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

fn extract_backtick_paths(text: &str) -> Vec<String> {
    let exts = [
        ".rs", ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".java", ".cs", ".cpp", ".c", ".h",
        ".sql", ".yaml", ".yml", ".json", ".toml", ".html", ".css",
    ];
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find('`') {
        rest = &rest[start + 1..];
        let Some(end) = rest.find('`') else {
            break;
        };
        let token = rest[..end].trim();
        rest = &rest[end + 1..];
        if token.is_empty() || token.contains(char::is_whitespace) || token.starts_with("http") {
            continue;
        }
        let looks_like_path =
            token.contains('/') || exts.iter().any(|ext| token.to_ascii_lowercase().ends_with(ext));
        if looks_like_path {
            out.push(normalize_path(token));
        }
    }
    out
}

/// Scans `linked_files`, heuristic path references, spec checklists, and status for staging/planned nodes.
pub fn check_implementation(project_dir: &Path, graph: &Graph) -> ImplCheckReport {
    let repo_files = collect_repo_files(project_dir);
    let mut report = ImplCheckReport::default();

    for node in &graph.nodes {
        if !node.proposed && !node.staged && node.status != Status::Planned {
            continue;
        }

        let spec_text = read_node_spec(project_dir, &node.id).unwrap_or_default();
        let checklist = parse_checklist_progress(&spec_text);

        let mut matched_set = BTreeSet::new();
        let mut missing_patterns = Vec::new();
        let mut loc: u32 = 0;

        if !node.linked_files.is_empty() {
            for pat in &node.linked_files {
                let mut hit = false;
                for (rel, file_loc) in &repo_files {
                    if path_matches_pattern(rel, pat) {
                        hit = true;
                        if matched_set.insert(rel.clone()) {
                            loc = loc.saturating_add(*file_loc);
                        }
                    }
                }
                if !hit {
                    missing_patterns.push(pat.clone());
                }
            }
        } else {
            let clues = extract_backtick_paths(&format!("{}\n{}", node.summary, spec_text));
            for clue in clues {
                for (rel, file_loc) in &repo_files {
                    if path_matches_pattern(rel, &clue) || rel.ends_with(&format!("/{clue}")) {
                        if matched_set.insert(rel.clone()) {
                            loc = loc.saturating_add(*file_loc);
                        }
                    }
                }
            }
        }

        let matched_files: Vec<String> = matched_set.into_iter().collect();
        let has_explicit_files = !node.linked_files.is_empty();
        let has_checklist = checklist.total > 0;

        let file_score = if has_explicit_files {
            let pat_total = node.linked_files.len() as f64;
            let pat_hits = (node.linked_files.len().saturating_sub(missing_patterns.len())) as f64;
            let ratio = pat_hits / pat_total;
            if loc == 0 && ratio > 0.0 {
                ratio * 0.25
            } else {
                ratio
            }
        } else if !matched_files.is_empty() && loc >= 5 {
            0.65
        } else if !matched_files.is_empty() {
            0.25
        } else {
            0.0
        };

        let check_score = if has_checklist {
            checklist.done as f64 / checklist.total as f64
        } else {
            0.0
        };

        let has_files_ref = has_explicit_files || !matched_files.is_empty();
        let mut raw_score = match (has_files_ref, has_checklist) {
            (true, true) => 0.6 * file_score + 0.4 * check_score,
            (true, false) => file_score,
            (false, true) => check_score,
            (false, false) => 0.0,
        };

        if node.status == Status::InProgress && raw_score < 0.25 {
            raw_score = 0.25;
        }

        let ready_to_promote = node.status == Status::Done
            || (has_explicit_files
                && missing_patterns.is_empty()
                && loc > 0
                && (!has_checklist || checklist.done == checklist.total));

        let percent = if node.status == Status::Done || ready_to_promote {
            100
        } else {
            ((raw_score * 100.0).round() as u8).min(99)
        };

        report.nodes.insert(
            node.id.clone(),
            NodeImplStatus {
                node_id: node.id.clone(),
                percent,
                matched_files,
                missing_patterns,
                loc,
                checklist_done: checklist.done,
                checklist_total: checklist.total,
                ready_to_promote,
            },
        );
    }

    report
}
