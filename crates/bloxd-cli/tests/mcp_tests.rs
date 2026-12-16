use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{ChildStdin, ChildStdout, Command, Stdio};
use tempfile::TempDir;

fn send_and_read(
    stdin: &mut ChildStdin,
    reader: &mut BufReader<ChildStdout>,
    req: Value,
) -> Value {
    writeln!(stdin, "{}", serde_json::to_string(&req).unwrap()).unwrap();
    stdin.flush().unwrap();
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    serde_json::from_str(&line).expect("valid JSON-RPC response")
}

#[test]
fn mcp_stdio_end_to_end() {
    let dir = TempDir::new().unwrap();
    let bin = env!("CARGO_BIN_EXE_bloxd");

    let mut child = Command::new(bin)
        .arg("mcp")
        .arg("--project")
        .arg(dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn bloxd mcp");

    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let mut reader = BufReader::new(stdout);

    // 1. initialize
    let init_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {}
        }),
    );
    assert_eq!(init_resp["result"]["serverInfo"]["name"], "bloxd");

    // 2. notifications/initialized (no response expected)
    writeln!(
        stdin,
        "{}",
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })
    )
    .unwrap();
    stdin.flush().unwrap();

    // 3. tools/list
    let tools_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }),
    );
    let tools = tools_resp["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 15);

    // 4. upsert_node (x2)
    let up1 = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "upsert_node",
                "arguments": {
                    "id": "api",
                    "title": "API Service",
                    "kind": "service",
                    "summary": "Handles HTTP requests",
                    "spec_markdown": "# API Spec\n\nREST endpoints."
                }
            }
        }),
    );
    assert!(up1["result"]["isError"].is_null());

    let up2 = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "upsert_node",
                "arguments": {
                    "id": "db",
                    "title": "Database",
                    "kind": "module",
                    "parent_id": "api"
                }
            }
        }),
    );
    assert!(up2["result"]["isError"].is_null());

    // 5. upsert_edge
    let edge_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "upsert_edge",
                "arguments": {
                    "source": "api",
                    "target": "db",
                    "label": "queries",
                    "kind": "data_flow"
                }
            }
        }),
    );
    assert!(edge_resp["result"]["isError"].is_null());

    // 6. update_status
    let st_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "update_status",
                "arguments": {
                    "node_id": "api",
                    "status": "done",
                    "linked_files": ["src/api.rs"]
                }
            }
        }),
    );
    assert!(st_resp["result"]["isError"].is_null());

    // 7. get_graph
    let graph_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "get_graph",
                "arguments": {}
            }
        }),
    );
    let text = graph_resp["result"]["content"][0]["text"].as_str().unwrap();
    let parsed: Value = serde_json::from_str(text).unwrap();
    assert_eq!(parsed["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(parsed["edges"].as_array().unwrap().len(), 1);

    // 8. prompts/get
    let prompt_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "prompts/get",
            "params": { "name": "map_repo" }
        }),
    );
    let prompt_text = prompt_resp["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(prompt_text.contains("upsert_node"));

    // 9. propose_node and propose_edge (Ghost-Node proposals)
    let prop_node_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {
                "name": "propose_node",
                "arguments": {
                    "id": "cache",
                    "title": "Redis Cache",
                    "kind": "service",
                    "summary": "Caches hot player payloads",
                    "proposal_note": "Avoids hitting external API on every request"
                }
            }
        }),
    );
    assert!(prop_node_resp["result"]["isError"].is_null());

    let prop_edge_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "propose_edge",
                "arguments": {
                    "source": "api",
                    "target": "cache",
                    "label": "reads cache",
                    "kind": "data_flow",
                    "proposal_note": "Fast read path"
                }
            }
        }),
    );
    assert!(prop_edge_resp["result"]["isError"].is_null());

    let graph_after_prop = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {
                "name": "get_graph",
                "arguments": {}
            }
        }),
    );
    let parsed_prop: Value = serde_json::from_str(
        graph_after_prop["result"]["content"][0]["text"].as_str().unwrap(),
    )
    .unwrap();
    let cache_node = parsed_prop["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == "cache")
        .unwrap();
    assert_eq!(cache_node["proposed"], true);
    assert_eq!(
        cache_node["proposal_note"],
        "Avoids hitting external API on every request"
    );
    let cache_edge = parsed_prop["edges"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == "e-api-cache")
        .unwrap();
    assert_eq!(cache_edge["proposed"], true);

    // 10. set_active_focus & log_activity (Phase 2 presence)
    let focus_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": {
                "name": "set_active_focus",
                "arguments": {
                    "agent_name": "test-agent",
                    "node_id": "api",
                    "message": "Refactoring handlers"
                }
            }
        }),
    );
    assert!(focus_resp["result"]["isError"].is_null());

    let log_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 13,
            "method": "tools/call",
            "params": {
                "name": "log_activity",
                "arguments": {
                    "agent_name": "test-agent",
                    "node_id": "api",
                    "summary": "Added request validation"
                }
            }
        }),
    );
    assert!(log_resp["result"]["isError"].is_null());
    let agent_state = bloxd_core::load_agent_state(dir.path()).unwrap();
    assert_eq!(agent_state.active_node_id.as_deref(), Some("api"));
    assert_eq!(agent_state.recent_activity[0].summary, "Added request validation");

    // 11. Task Queue lifecycle via MCP (Phase 3)
    let queued = bloxd_core::enqueue_task(dir.path(), vec!["api".into()], "Add logging").unwrap();
    let next_task_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 14,
            "method": "tools/call",
            "params": {
                "name": "get_next_task",
                "arguments": { "agent_name": "test-agent" }
            }
        }),
    );
    let next_parsed: Value = serde_json::from_str(
        next_task_resp["result"]["content"][0]["text"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(next_parsed["has_task"], true);
    assert_eq!(next_parsed["task"]["id"], queued.id);
    assert!(next_parsed["compiled_context"].as_str().unwrap().contains("Add logging"));

    let claim_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 15,
            "method": "tools/call",
            "params": {
                "name": "claim_task",
                "arguments": { "task_id": queued.id, "agent_name": "test-agent" }
            }
        }),
    );
    assert!(claim_resp["result"]["isError"].is_null());

    let complete_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 16,
            "method": "tools/call",
            "params": {
                "name": "complete_task",
                "arguments": { "task_id": queued.id, "summary": "Structured logs enabled" }
            }
        }),
    );
    assert!(complete_resp["result"]["isError"].is_null());

    // 12. prompts/get crystallize_moodboard (Phase 4)
    let crys_resp = send_and_read(
        &mut stdin,
        &mut reader,
        json!({
            "jsonrpc": "2.0",
            "id": 17,
            "method": "prompts/get",
            "params": { "name": "crystallize_moodboard" }
        }),
    );
    let crys_text = crys_resp["result"]["messages"][0]["content"]["text"]
        .as_str()
        .unwrap();
    assert!(crys_text.contains("propose_node"));

    drop(stdin);
    let status = child.wait().unwrap();
    assert!(status.success());

    // Verify layout.json was untouched (no node coordinates written by MCP)
    let layout = bloxd_core::load_layout(dir.path()).unwrap();
    assert!(layout.nodes.is_empty());
}
