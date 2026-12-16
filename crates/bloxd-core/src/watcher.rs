use crate::model::Graph;
use crate::storage::{load_graph, BloxdError};
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::Path;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread::{self, JoinHandle};
use std::time::Duration;

const DEBOUNCE_MS: u64 = 250;
const LOAD_RETRIES: usize = 3;
const LOAD_RETRY_BACKOFF_MS: u64 = 50;

/// Typed change categories emitted by `ProjectWatcher`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchKind {
    Graph,
    AgentState,
    Queue,
}

/// Attempts to load `.bloxd/graph.yaml` with up to 3 retries (50 ms backoff) to ride out brief Windows file locks.
pub fn load_graph_with_retry(project_dir: &Path) -> Result<Graph, BloxdError> {
    let mut last_err = None;
    for attempt in 0..=LOAD_RETRIES {
        match load_graph(project_dir) {
            Ok(graph) => return Ok(graph),
            Err(err) => {
                last_err = Some(err);
                if attempt < LOAD_RETRIES {
                    thread::sleep(Duration::from_millis(LOAD_RETRY_BACKOFF_MS));
                }
            }
        }
    }
    Err(last_err.expect("retry loop executes at least once"))
}

/// Watches `.bloxd/` files (`graph.yaml`, `specs/`, `.agent-state.json`, `queue.yaml`) with 250 ms debounce.
pub struct ProjectWatcher {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl ProjectWatcher {
    /// Starts watching `.bloxd/` and invokes `on_change` for semantic graph/spec edits only.
    pub fn start<F>(project_dir: &Path, on_change: F) -> Result<Self, BloxdError>
    where
        F: Fn() + Send + 'static,
    {
        Self::start_typed(project_dir, move |kind| {
            if kind == WatchKind::Graph {
                on_change();
            }
        })
    }

    /// Starts watching `.bloxd/` and emits independent `WatchKind` channels after 250 ms debounce.
    pub fn start_typed<F>(project_dir: &Path, on_change: F) -> Result<Self, BloxdError>
    where
        F: Fn(WatchKind) + Send + 'static,
    {
        let bloxd_root = project_dir.join(".bloxd");
        let (tx, rx) = mpsc::channel::<notify::Result<Event>>();

        let mut watcher = RecommendedWatcher::new(
            move |res| {
                let _ = tx.send(res);
            },
            Config::default(),
        )
        .map_err(|e| BloxdError::Io(std::io::Error::other(e.to_string())))?;

        watcher
            .watch(&bloxd_root, RecursiveMode::Recursive)
            .map_err(|e| BloxdError::Io(std::io::Error::other(e.to_string())))?;

        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);

        let handle = thread::spawn(move || {
            let _watcher = watcher;
            let mut dirty_graph = false;
            let mut dirty_agent = false;
            let mut dirty_queue = false;

            loop {
                if stop_thread.load(Ordering::Relaxed) {
                    break;
                }

                match rx.recv_timeout(Duration::from_millis(DEBOUNCE_MS)) {
                    Ok(Ok(event)) => {
                        for p in &event.paths {
                            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                            if name == "layout.json" || name.ends_with(".tmp") {
                                continue;
                            }
                            if name == ".agent-state.json" {
                                dirty_agent = true;
                            } else if name == "queue.yaml" {
                                dirty_queue = true;
                            } else if name == "graph.yaml"
                                || p.components().any(|c| c.as_os_str() == "specs")
                            {
                                dirty_graph = true;
                            }
                        }
                    }
                    Ok(Err(_)) => {}
                    Err(RecvTimeoutError::Timeout) => {
                        if dirty_graph {
                            dirty_graph = false;
                            on_change(WatchKind::Graph);
                        }
                        if dirty_agent {
                            dirty_agent = false;
                            on_change(WatchKind::AgentState);
                        }
                        if dirty_queue {
                            dirty_queue = false;
                            on_change(WatchKind::Queue);
                        }
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
        });

        Ok(Self {
            stop,
            handle: Some(handle),
        })
    }
}

impl Drop for ProjectWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}
