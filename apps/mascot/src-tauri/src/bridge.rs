use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;

use crate::sessions::SessionRegistry;
use crate::vroid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingReply {
    pub session_id: String,
    pub text: String,
}

pub struct ReplyQueue {
    items: Mutex<Vec<PendingReply>>,
}

impl ReplyQueue {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            items: Mutex::new(Vec::new()),
        })
    }

    pub async fn push(&self, reply: PendingReply) {
        self.items.lock().await.push(reply);
    }

    pub async fn drain_filtered(
        &self,
        prefix: Option<&str>,
        exclude_prefix: Option<&str>,
    ) -> Vec<PendingReply> {
        if prefix.is_none() && exclude_prefix.is_none() {
            let mut items = self.items.lock().await;
            return std::mem::take(&mut *items);
        }
        let mut items = self.items.lock().await;
        let mut matched = Vec::new();
        let mut remaining = Vec::new();
        for item in items.drain(..) {
            let target = item
                .session_id
                .strip_prefix("__rename__:")
                .or_else(|| item.session_id.strip_prefix("__close__:"))
                .or_else(|| item.session_id.strip_prefix("__action__:"))
                .or_else(|| item.session_id.strip_prefix("__switch_model__:"))
                .or_else(|| item.session_id.strip_prefix("__switch_agent__:"))
                .or_else(|| item.session_id.strip_prefix("__switch_thinking__:"))
                .unwrap_or(&item.session_id);
            let is_omp_create = item.session_id == "omp:__create__";
            let ok_prefix = prefix.map_or(true, |p| {
                target.starts_with(p) || (p.starts_with("omp:") && is_omp_create)
            });
            let ok_exclude = exclude_prefix.map_or(true, |ep| !target.starts_with(ep));
            if ok_prefix && ok_exclude {
                matched.push(item);
            } else {
                remaining.push(item);
            }
        }
        *items = remaining;
        matched
    }
}

#[tauri::command]
pub async fn send_reply(
    window: tauri::WebviewWindow,
    session_id: Option<String>,
    text: String,
    queue: State<'_, Arc<ReplyQueue>>,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<(), String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let parent_label = window
        .label()
        .strip_prefix("bubble_")
        .unwrap_or(window.label());
    let resolved_sid = match session_id.filter(|s| !s.is_empty()) {
        Some(sid) => sid,
        None => registry
            .session_id_for_label(parent_label)
            .await
            .ok_or_else(|| "No session bound to this window yet".to_string())?,
    };
    queue
        .push(PendingReply {
            session_id: resolved_sid,
            text: trimmed.to_string(),
        })
        .await;
    Ok(())
}

#[tauri::command]
pub async fn submit_prompt_action(
    window: tauri::WebviewWindow,
    action_json: String,
    queue: State<'_, Arc<ReplyQueue>>,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<(), String> {
    let parent_label = window
        .label()
        .strip_prefix("bubble_")
        .unwrap_or(window.label());
    let resolved_sid = registry
        .session_id_for_label(parent_label)
        .await
        .ok_or_else(|| "No session bound to this window yet".to_string())?;
    queue
        .push(PendingReply {
            session_id: format!("__action__:{resolved_sid}"),
            text: action_json,
        })
        .await;
    Ok(())
}

#[tauri::command]
pub async fn switch_session_agent(
    window: tauri::WebviewWindow,
    agent_id: String,
    queue: State<'_, Arc<ReplyQueue>>,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<(), String> {
    let parent_label = window
        .label()
        .strip_prefix("bubble_")
        .unwrap_or(window.label());
    let resolved_sid = registry
        .session_id_for_label(parent_label)
        .await
        .ok_or_else(|| "No session bound to this window yet".to_string())?;
    queue
        .push(PendingReply {
            session_id: format!("__switch_agent__:{resolved_sid}"),
            text: agent_id,
        })
        .await;
    Ok(())
}

#[tauri::command]
pub async fn switch_session_model(
    window: tauri::WebviewWindow,
    provider_id: String,
    model_id: String,
    queue: State<'_, Arc<ReplyQueue>>,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<(), String> {
    let parent_label = window
        .label()
        .strip_prefix("bubble_")
        .unwrap_or(window.label());
    let resolved_sid = registry
        .session_id_for_label(parent_label)
        .await
        .ok_or_else(|| "No session bound to this window yet".to_string())?;
    let payload = serde_json::json!({
        "providerID": provider_id,
        "id": model_id,
    });
    queue
        .push(PendingReply {
            session_id: format!("__switch_model__:{resolved_sid}"),
            text: payload.to_string(),
        })
        .await;
    Ok(())
}

#[tauri::command]
pub async fn switch_thinking_level(
    window: tauri::WebviewWindow,
    level: String,
    queue: State<'_, Arc<ReplyQueue>>,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<(), String> {
    let parent_label = window
        .label()
        .strip_prefix("bubble_")
        .unwrap_or(window.label());
    let resolved_sid = registry
        .session_id_for_label(parent_label)
        .await
        .ok_or_else(|| "No session bound to this window yet".to_string())?;
    queue
        .push(PendingReply {
            session_id: format!("__switch_thinking__:{resolved_sid}"),
            text: level,
        })
        .await;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MascotModelRef {
    #[serde(rename = "providerID")]
    pub provider_id: String,
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub variants: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsage {
    pub used: u64,
    pub limit: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MascotEvent {
    pub state: String,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub tool_name: Option<String>,
    #[serde(default)]
    pub source_event: Option<String>,
    #[serde(default)]
    pub model_url: Option<String>,
    #[serde(default)]
    pub model: Option<MascotModelRef>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<String>,
    #[serde(default)]
    pub context_usage: Option<ContextUsage>,
    #[serde(default)]
    pub prompt_actions: Option<serde_json::Value>,
    pub timestamp: u64,
}

fn urlencoding_decode(input: &str) -> String {
    let mut out = Vec::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub async fn serve(app: AppHandle, addr: &str) {
    let listener = match TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(err) => {
            eprintln!("[agent-mascot] failed to bind bridge on {addr}: {err}");
            return;
        }
    };

    loop {
        let Ok((stream, _)) = listener.accept().await else {
            continue;
        };
        let app_handle = app.clone();
        tauri::async_runtime::spawn(async move {
            handle_connection(stream, app_handle).await;
        });
    }
}

async fn handle_connection(mut stream: TcpStream, app: AppHandle) {
    let mut buf = vec![0u8; 16 * 1024];
    let Ok(n) = stream.read(&mut buf).await else {
        return;
    };
    if n == 0 {
        return;
    }

    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let full_path = parts.next().unwrap_or("");
    let (path, query) = full_path.split_once('?').unwrap_or((full_path, ""));

    if method == "GET" && path == "/vroid/callback" {
        let (code, html) = vroid::handle_oauth_callback(&app, query).await;
        let status = if code == 200 {
            "200 OK"
        } else if code == 400 {
            "400 Bad Request"
        } else {
            "500 Internal Server Error"
        };
        let response = format!(
            "HTTP/1.1 {status}\r\n\
             Content-Type: text/html; charset=utf-8\r\n\
             Content-Length: {}\r\n\
             Connection: close\r\n\r\n{html}",
            html.len()
        );
        let _ = stream.write_all(response.as_bytes()).await;
        return;
    }

    let (status, body) = if method == "GET" && path == "/health" {
        ("200 OK", r#"{"ok":true}"#.to_string())
    } else if method == "GET" && path == "/replies" {
        let mut prefix: Option<String> = None;
        let mut exclude_prefix: Option<String> = None;
        for pair in query.split('&').filter(|s| !s.is_empty()) {
            if let Some((k, v)) = pair.split_once('=') {
                let decoded = urlencoding_decode(v);
                if k == "prefix" && !decoded.is_empty() {
                    prefix = Some(decoded);
                } else if k == "excludePrefix" && !decoded.is_empty() {
                    exclude_prefix = Some(decoded);
                }
            }
        }
        let registry = app.state::<Arc<SessionRegistry>>();
        if prefix.as_deref().is_some_and(|p| p.starts_with("omp:")) {
            registry.mark_harness_seen("omp").await;
        } else if exclude_prefix.as_deref() == Some("omp:") {
            registry.mark_harness_seen("opencode").await;
        }
        let queue = app.state::<Arc<ReplyQueue>>();
        let replies = queue
            .drain_filtered(prefix.as_deref(), exclude_prefix.as_deref())
            .await;
        let json = serde_json::to_string(&replies).unwrap_or_else(|_| "[]".to_string());
        ("200 OK", json)
    } else if method == "POST" && path == "/sessions/upsert" {
        let json_body = req.split("\r\n\r\n").nth(1).unwrap_or("").trim();
        match serde_json::from_str::<crate::sessions::KnownSession>(json_body) {
            Ok(item) => {
                let registry = app.state::<std::sync::Arc<SessionRegistry>>();
                if item.id.starts_with("omp:") {
                    registry.mark_harness_seen("omp").await;
                }
                registry.upsert_known_session(item).await;
                ("200 OK", r#"{"ok":true}"#.to_string())
            }
            Err(_) => (
                "400 Bad Request",
                r#"{"error":"invalid session json"}"#.to_string(),
            ),
        }
    } else if method == "POST" && path == "/sessions/remove" {
        let json_body = req.split("\r\n\r\n").nth(1).unwrap_or("").trim();
        match serde_json::from_str::<serde_json::Value>(json_body) {
            Ok(v) if v.get("id").and_then(|s| s.as_str()).is_some() => {
                let id = v.get("id").and_then(|s| s.as_str()).unwrap();
                let registry = app.state::<std::sync::Arc<SessionRegistry>>();
                registry.remove_known_session(id).await;
                ("200 OK", r#"{"ok":true}"#.to_string())
            }
            _ => (
                "400 Bad Request",
                r#"{"error":"invalid session remove json"}"#.to_string(),
            ),
        }
    } else if method == "POST" && path == "/sessions" {
        let json_body = req.split("\r\n\r\n").nth(1).unwrap_or("").trim();
        match serde_json::from_str::<Vec<crate::sessions::KnownSession>>(json_body) {
            Ok(list) => {
                let registry = app.state::<std::sync::Arc<SessionRegistry>>();
                registry.mark_harness_seen("opencode").await;
                registry.set_known_sessions(list).await;
                ("200 OK", r#"{"ok":true}"#.to_string())
            }
            Err(_) => (
                "400 Bad Request",
                r#"{"error":"invalid sessions json"}"#.to_string(),
            ),
        }
    } else if method == "POST" && path == "/agents" {
        let mut harness = "opencode".to_string();
        for pair in query.split('&').filter(|s| !s.is_empty()) {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "harness" && !v.is_empty() {
                    harness = urlencoding_decode(v);
                }
            }
        }
        let json_body = req.split("\r\n\r\n").nth(1).unwrap_or("").trim();
        match serde_json::from_str::<Vec<crate::sessions::KnownAgent>>(json_body) {
            Ok(list) => {
                let registry = app.state::<std::sync::Arc<SessionRegistry>>();
                registry.set_known_agents(&harness, list).await;
                ("200 OK", r#"{"ok":true}"#.to_string())
            }
            Err(_) => (
                "400 Bad Request",
                r#"{"error":"invalid agents json"}"#.to_string(),
            ),
        }
    } else if method == "POST" && path == "/models" {
        let mut harness = "opencode".to_string();
        for pair in query.split('&').filter(|s| !s.is_empty()) {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "harness" && !v.is_empty() {
                    harness = urlencoding_decode(v);
                }
            }
        }
        let json_body = req.split("\r\n\r\n").nth(1).unwrap_or("").trim();
        match serde_json::from_str::<Vec<crate::sessions::KnownModel>>(json_body) {
            Ok(list) => {
                let registry = app.state::<std::sync::Arc<SessionRegistry>>();
                registry.set_known_models(&harness, list).await;
                ("200 OK", r#"{"ok":true}"#.to_string())
            }
            Err(_) => (
                "400 Bad Request",
                r#"{"error":"invalid models json"}"#.to_string(),
            ),
        }
    } else if method == "POST" && path == "/commands" {
        let json_body = req.split("\r\n\r\n").nth(1).unwrap_or("").trim();
        match serde_json::from_str::<Vec<crate::sessions::KnownCommand>>(json_body) {
            Ok(list) => {
                let registry = app.state::<std::sync::Arc<SessionRegistry>>();
                registry.set_known_commands(list).await;
                ("200 OK", r#"{"ok":true}"#.to_string())
            }
            Err(_) => (
                "400 Bad Request",
                r#"{"error":"invalid commands json"}"#.to_string(),
            ),
        }
    } else if method == "POST" && path == "/event" {
        let json_body = req.split("\r\n\r\n").nth(1).unwrap_or("").trim();
        match serde_json::from_str::<MascotEvent>(json_body) {
            Ok(event) => {
                let registry = app.state::<std::sync::Arc<SessionRegistry>>();
                registry.route_event(&app, event).await;
                ("200 OK", r#"{"ok":true}"#.to_string())
            }
            Err(_) => (
                "400 Bad Request",
                r#"{"error":"invalid mascot event json"}"#.to_string(),
            ),
        }
    } else if method == "OPTIONS" {
        ("204 No Content", String::new())
    } else {
        ("404 Not Found", r#"{"error":"not found"}"#.to_string())
    };

    let response = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: application/json\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
}
