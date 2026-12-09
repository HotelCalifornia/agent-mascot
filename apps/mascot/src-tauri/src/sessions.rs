use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::Mutex;

use crate::bridge::MascotEvent;

const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const SWEEP_INTERVAL: Duration = Duration::from_secs(15);

struct SessionEntry {
    label: String,
    last_seen: Instant,
    is_idle: bool,
    last_event: Option<MascotEvent>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BubblePayload {
    pub title: String,
    pub detail: String,
    pub visible: bool,
    #[serde(default)]
    pub model: Option<crate::bridge::MascotModelRef>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<String>,
    #[serde(default)]
    pub context_usage: Option<crate::bridge::ContextUsage>,
    #[serde(default)]
    pub prompt_actions: Option<serde_json::Value>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct KnownSession {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct KnownCommand {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownModel {
    pub id: String,
    #[serde(rename = "providerID")]
    pub provider_id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub variants: Option<Vec<String>>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownAgent {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
}

pub struct SessionRegistry {
    sessions: Mutex<HashMap<String, SessionEntry>>,
    bubbles: Mutex<HashMap<String, BubblePayload>>,
    bubble_create_lock: Mutex<()>,
    known_sessions: Mutex<Vec<KnownSession>>,
    known_commands: Mutex<Vec<KnownCommand>>,
    known_models: Mutex<HashMap<String, Vec<KnownModel>>>,
    known_agents: Mutex<HashMap<String, Vec<KnownAgent>>>,
    dismissed_sessions: Mutex<HashSet<String>>,
    dismissed_path: Option<PathBuf>,
    active_harnesses: Mutex<HashMap<String, Instant>>,
    spawn_counter: Mutex<u32>,
}

impl SessionRegistry {
    pub fn new(app: &AppHandle) -> Arc<Self> {
        let dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| PathBuf::from("."));
        let _ = std::fs::create_dir_all(&dir);
        let dismissed_path = dir.join("dismissed_sessions.json");
        let dismissed: HashSet<String> = std::fs::read_to_string(&dismissed_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
            .map(|v| v.into_iter().collect())
            .unwrap_or_default();

        Arc::new(Self {
            sessions: Mutex::new(HashMap::new()),
            bubbles: Mutex::new(HashMap::new()),
            bubble_create_lock: Mutex::new(()),
            known_sessions: Mutex::new(Vec::new()),
            known_commands: Mutex::new(Vec::new()),
            known_models: Mutex::new(HashMap::new()),
            known_agents: Mutex::new(HashMap::new()),
            dismissed_sessions: Mutex::new(dismissed),
            dismissed_path: Some(dismissed_path),
            active_harnesses: Mutex::new(HashMap::new()),
            spawn_counter: Mutex::new(0),
        })
    }

    pub async fn mark_harness_seen(&self, harness: &str) {
        self.active_harnesses
            .lock()
            .await
            .insert(harness.to_string(), Instant::now());
    }

    pub async fn get_active_harnesses(&self) -> Vec<String> {
        let mut map = self.active_harnesses.lock().await;
        let now = Instant::now();
        map.retain(|_, ts| now.duration_since(*ts) < Duration::from_secs(15));
        let mut out: Vec<String> = Vec::new();
        if map.contains_key("opencode") {
            out.push("opencode".to_string());
        }
        if map.contains_key("omp") {
            out.push("omp".to_string());
        }
        out
    }

    pub async fn set_known_commands(&self, list: Vec<KnownCommand>) {
        *self.known_commands.lock().await = list;
    }

    pub async fn get_known_commands(&self) -> Vec<KnownCommand> {
        self.known_commands.lock().await.clone()
    }

    pub async fn set_known_models(&self, harness: &str, list: Vec<KnownModel>) {
        self.known_models
            .lock()
            .await
            .insert(harness.to_string(), list);
    }

    pub async fn get_known_models(&self, harness: &str) -> Vec<KnownModel> {
        let map = self.known_models.lock().await;
        if let Some(list) = map.get(harness) {
            return list.clone();
        }
        map.values().next().cloned().unwrap_or_default()
    }

    pub async fn set_known_agents(&self, harness: &str, list: Vec<KnownAgent>) {
        self.known_agents
            .lock()
            .await
            .insert(harness.to_string(), list);
    }

    pub async fn get_known_agents(&self, harness: &str) -> Vec<KnownAgent> {
        let map = self.known_agents.lock().await;
        if let Some(list) = map.get(harness) {
            return list.clone();
        }
        map.values().next().cloned().unwrap_or_default()
    }

    pub async fn set_known_sessions(&self, list: Vec<KnownSession>) {
        let dismissed = self.dismissed_sessions.lock().await.clone();
        let mut known = self.known_sessions.lock().await;
        let preserved: Vec<KnownSession> = known
            .iter()
            .filter(|s| s.id.starts_with("omp:") && !dismissed.contains(&s.id))
            .cloned()
            .collect();
        *known = list
            .into_iter()
            .filter(|s| !dismissed.contains(&s.id))
            .collect();
        known.extend(preserved);
    }

    pub async fn upsert_known_session(&self, item: KnownSession) {
        if self.dismissed_sessions.lock().await.contains(&item.id) {
            return;
        }
        let mut known = self.known_sessions.lock().await;
        if let Some(existing) = known.iter_mut().find(|s| s.id == item.id) {
            existing.title = item.title;
        } else {
            known.insert(0, item);
        }
    }

    pub async fn remove_known_session(&self, id: &str) {
        let mut known = self.known_sessions.lock().await;
        known.retain(|s| s.id != id);
    }

    pub async fn get_known_sessions(&self) -> Vec<KnownSession> {
        self.known_sessions.lock().await.clone()
    }

    pub async fn bind_label_to_session(&self, label: &str, session_id: String) {
        let mut sessions = self.sessions.lock().await;
        sessions.retain(|_, e| e.label != label);
        sessions.insert(
            session_id,
            SessionEntry {
                label: label.to_string(),
                last_seen: Instant::now(),
                is_idle: true,
                last_event: None,
            },
        );
    }

    pub async fn rename_known_session(&self, session_id: &str, title: String) {
        let mut known = self.known_sessions.lock().await;
        if let Some(s) = known.iter_mut().find(|s| s.id == session_id) {
            s.title = Some(title);
        }
    }

    pub async fn close_or_hide_window(&self, app: &AppHandle, label: &str) {
        let bubble_label = format!("bubble_{label}");
        if label == "main" {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.hide();
            }
            if let Some(bwin) = app.get_webview_window(&bubble_label) {
                let _ = bwin.hide();
            }
            return;
        }

        {
            let mut sessions = self.sessions.lock().await;
            sessions.retain(|_, entry| entry.label != label);
        }

        if let Some(bwin) = app.get_webview_window(&bubble_label) {
            let _ = bwin.close();
        }
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.close();
        }
    }

    pub async fn unbind_and_remove_session(&self, app: &AppHandle, session_id: &str) {
        {
            let mut dismissed = self.dismissed_sessions.lock().await;
            dismissed.insert(session_id.to_string());
            if let Some(path) = &self.dismissed_path {
                let list: Vec<&String> = dismissed.iter().collect();
                if let Ok(json) = serde_json::to_string(&list) {
                    let _ = std::fs::write(path, json);
                }
            }
        }
        let label_opt = {
            let mut sessions = self.sessions.lock().await;
            sessions.remove(session_id).map(|e| e.label)
        };
        {
            let mut known = self.known_sessions.lock().await;
            known.retain(|s| s.id != session_id);
        }
        if let Some(label) = label_opt {
            let bubble_label = format!("bubble_{label}");
            if label != "main" {
                if let Some(win) = app.get_webview_window(&label) {
                    let _ = win.close();
                }
                if let Some(bwin) = app.get_webview_window(&bubble_label) {
                    let _ = bwin.close();
                }
            } else if let Some(bwin) = app.get_webview_window(&bubble_label) {
                let _ = bwin.hide();
            }
        }
    }

    pub async fn route_event(&self, app: &AppHandle, event: MascotEvent) {
        let Some(session_id) = event.session_id.clone().filter(|s| !s.is_empty()) else {
            let _ = app.emit_to("main", "mascot://state", &event);
            return;
        };

        let label = self.ensure_window_for_session(app, &session_id, &event).await;
        let _ = app.emit_to(&label, "mascot://state", &event);
    }

    async fn ensure_window_for_session(
        &self,
        app: &AppHandle,
        session_id: &str,
        event: &MascotEvent,
    ) -> String {
        let now = Instant::now();
        let is_idle = event.state == "idle";
        let mut sessions = self.sessions.lock().await;

        // 1. Existing session whose window is still open
        if let Some(entry) = sessions.get_mut(session_id) {
            if app.get_webview_window(&entry.label).is_some() {
                entry.last_seen = now;
                entry.is_idle = is_idle;
                entry.last_event = Some(event.clone());
                return entry.label.clone();
            }
            sessions.remove(session_id);
        }

        // 2. Check if the default "main" window is free
        let main_in_use = sessions.values().any(|e| {
            e.label == "main" && app.get_webview_window("main").is_some()
        });

        if !main_in_use && app.get_webview_window("main").is_some() {
            sessions.insert(
                session_id.to_string(),
                SessionEntry {
                    label: "main".to_string(),
                    last_seen: now,
                    is_idle,
                    last_event: Some(event.clone()),
                },
            );
            return "main".to_string();
        }

        // 3. Otherwise spawn a dedicated window for this session
        let label = sanitize_label(session_id);
        if app.get_webview_window(&label).is_none() {
            let mut counter = self.spawn_counter.lock().await;
            *counter += 1;
            let offset_idx = ((*counter - 1) % 5 + 1) as f64;
            drop(counter);

            let (lx, ly) = if let Some(main_win) = app.get_webview_window("main") {
                let scale = main_win.scale_factor().unwrap_or(1.0);
                let pos = main_win
                    .outer_position()
                    .unwrap_or(tauri::PhysicalPosition::new(100, 100));
                let base_lx = pos.x as f64 / scale;
                let base_ly = pos.y as f64 / scale;
                let step = 320.0 + 16.0;
                ((base_lx - step * offset_idx).max(16.0), base_ly)
            } else {
                (100.0, 100.0)
            };

            let app_url = match event.model_url.as_deref() {
                Some(m) if !m.is_empty() => format!("index.html?model={m}"),
                _ => "index.html".to_string(),
            };

            if let Ok(win) = WebviewWindowBuilder::new(
                app,
                &label,
                WebviewUrl::App(app_url.into()),
            )
            .title("Agent Mascot")
            .inner_size(320.0, 420.0)
            .position(lx, ly)
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .shadow(false)
            .resizable(true)
            .build() {
                crate::configure_macos_overlay_window(&win);
            }
        }

        sessions.insert(
            session_id.to_string(),
            SessionEntry {
                label: label.clone(),
                last_seen: now,
                is_idle,
                last_event: Some(event.clone()),
            },
        );

        // Prune any untracked secondary windows and orphaned companion bubble windows
        for (win_label, win) in app.webview_windows() {
            if let Some(parent) = win_label.strip_prefix("bubble_") {
                if app.get_webview_window(parent).is_none() {
                    let _ = win.close();
                }
            } else if win_label != "main" && !sessions.values().any(|e| e.label == win_label) {
                let _ = win.close();
            }
        }

        label
    }

    pub async fn initial_state_for_label(&self, label: &str) -> Option<MascotEvent> {
        let sessions = self.sessions.lock().await;
        sessions
            .values()
            .find(|e| e.label == label)
            .and_then(|e| e.last_event.clone())
    }

    pub async fn session_id_for_label(&self, label: &str) -> Option<String> {
        let sessions = self.sessions.lock().await;
        if let Some((sid, _)) = sessions.iter().find(|(_, e)| e.label == label) {
            return Some(sid.clone());
        }
        // Fallback: if this is the main window and a session exists, pick the most recently seen
        if label == "main" {
            return sessions
                .iter()
                .max_by_key(|(_, e)| e.last_seen)
                .map(|(sid, _)| sid.clone());
        }
        None
    }

    pub async fn sweep_idle(&self, app: &AppHandle) {
        let now = Instant::now();
        let mut to_close: Vec<String> = Vec::new();

        {
            let mut sessions = self.sessions.lock().await;
            let mut expired_keys = Vec::new();

            for (sid, entry) in sessions.iter() {
                let elapsed = now.duration_since(entry.last_seen);
                if entry.is_idle && elapsed >= IDLE_TIMEOUT {
                    expired_keys.push(sid.clone());
                    if entry.label != "main" {
                        to_close.push(entry.label.clone());
                    }
                }
            }

            for k in expired_keys {
                sessions.remove(&k);
            }
        }

        for label in to_close {
            if let Some(win) = app.get_webview_window(&label) {
                let _ = win.close();
            }
            let bubble_label = format!("bubble_{label}");
            if let Some(bwin) = app.get_webview_window(&bubble_label) {
                let _ = bwin.close();
            }
        }
    }
}

pub async fn run_idle_sweeper(app: AppHandle, registry: Arc<SessionRegistry>) {
    let mut interval = tokio::time::interval(SWEEP_INTERVAL);
    loop {
        interval.tick().await;
        registry.sweep_idle(&app).await;
    }
}

fn sanitize_label(session_id: &str) -> String {
    let clean: String = session_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    format!("mascot_{clean}")
}

#[tauri::command]
pub async fn list_known_commands(
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<Vec<KnownCommand>, String> {
    Ok(registry.get_known_commands().await)
}

#[tauri::command]
pub async fn list_known_models(
    window: WebviewWindow,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<Vec<KnownModel>, String> {
    let parent_label = window
        .label()
        .strip_prefix("bubble_")
        .unwrap_or(window.label());
    let sid = registry.session_id_for_label(parent_label).await;
    let harness = if sid.as_deref().is_some_and(|s| s.starts_with("omp:")) {
        "omp"
    } else {
        "opencode"
    };
    Ok(registry.get_known_models(harness).await)
}

#[tauri::command]
pub async fn list_known_agents(
    window: WebviewWindow,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<Vec<KnownAgent>, String> {
    let parent_label = window
        .label()
        .strip_prefix("bubble_")
        .unwrap_or(window.label());
    let sid = registry.session_id_for_label(parent_label).await;
    let harness = if sid.as_deref().is_some_and(|s| s.starts_with("omp:")) {
        "omp"
    } else {
        "opencode"
    };
    Ok(registry.get_known_agents(harness).await)
}

#[tauri::command]
pub async fn list_known_sessions(
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<Vec<KnownSession>, String> {
    Ok(registry.get_known_sessions().await)
}

#[tauri::command]
pub async fn bind_window_session(
    window: WebviewWindow,
    session_id: String,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<(), String> {
    registry
        .bind_label_to_session(window.label(), session_id)
        .await;
    Ok(())
}

#[tauri::command]
pub async fn rename_session(
    session_id: String,
    title: String,
    registry: State<'_, Arc<SessionRegistry>>,
    queue: State<'_, Arc<crate::bridge::ReplyQueue>>,
) -> Result<(), String> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    registry
        .rename_known_session(&session_id, trimmed.to_string())
        .await;
    queue
        .push(crate::bridge::PendingReply {
            session_id: format!("__rename__:{session_id}"),
            text: trimmed.to_string(),
        })
        .await;
    Ok(())
}

#[tauri::command]
pub async fn close_session(
    app: AppHandle,
    session_id: String,
    registry: State<'_, Arc<SessionRegistry>>,
    queue: State<'_, Arc<crate::bridge::ReplyQueue>>,
) -> Result<(), String> {
    registry.unbind_and_remove_session(&app, &session_id).await;
    queue
        .push(crate::bridge::PendingReply {
            session_id: "__delete__".to_string(),
            text: session_id,
        })
        .await;
    Ok(())
}

#[tauri::command]
pub async fn close_mascot_window(
    app: AppHandle,
    window: tauri::WebviewWindow,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<(), String> {
    registry.close_or_hide_window(&app, window.label()).await;
    Ok(())
}

#[tauri::command]
pub async fn list_active_harnesses(
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<Vec<String>, String> {
    Ok(registry.get_active_harnesses().await)
}

fn find_opencode_binary() -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join("opencode");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let mut fallbacks = vec![
        PathBuf::from("/opt/homebrew/bin/opencode"),
        PathBuf::from("/usr/local/bin/opencode"),
    ];
    if let Ok(home) = std::env::var("HOME") {
        fallbacks.push(PathBuf::from(&home).join(".opencode/bin/opencode"));
        fallbacks.push(PathBuf::from(&home).join(".local/bin/opencode"));
    }
    fallbacks.into_iter().find(|p| p.is_file())
}

#[tauri::command]
pub async fn create_new_session(
    harness: Option<String>,
    registry: State<'_, Arc<SessionRegistry>>,
    queue: State<'_, Arc<crate::bridge::ReplyQueue>>,
) -> Result<String, String> {
    let mut active = registry.get_active_harnesses().await;
    if active.is_empty() && harness.as_deref() != Some("omp") {
        let Some(bin) = find_opencode_binary() else {
            return Err(
                "No active OpenCode or omp connection detected, and `opencode` was not found."
                    .to_string(),
            );
        };
        let mut cmd = std::process::Command::new(&bin);
        cmd.arg("serve")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        cmd.spawn()
            .map_err(|e| format!("Failed to start `opencode serve`: {e}"))?;

        for _ in 0..30 {
            tokio::time::sleep(Duration::from_millis(250)).await;
            active = registry.get_active_harnesses().await;
            if active.iter().any(|h| h == "opencode") {
                break;
            }
        }
        if !active.iter().any(|h| h == "opencode") {
            return Err(
                "Started `opencode serve`, but the OpenCode mascot plugin did not connect in time."
                    .to_string(),
            );
        }
    }
    if active.is_empty() {
        return Err("No active OpenCode or omp connection detected.".to_string());
    }
    let chosen = match harness {
        Some(h) if h == "opencode" || h == "omp" => h,
        _ => active[0].clone(),
    };
    let sid = if chosen == "omp" {
        "omp:__create__".to_string()
    } else {
        "__create__".to_string()
    };
    queue
        .push(crate::bridge::PendingReply {
            session_id: sid,
            text: String::new(),
        })
        .await;
    Ok(chosen)
}

#[tauri::command]
pub async fn get_initial_state(
    window: WebviewWindow,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<Option<MascotEvent>, String> {
    Ok(registry.initial_state_for_label(window.label()).await)
}

#[tauri::command]
pub async fn get_initial_bubble(
    window: WebviewWindow,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<Option<BubblePayload>, String> {
    let bubbles = registry.bubbles.lock().await;
    Ok(bubbles.get(window.label()).cloned())
}

#[tauri::command]
pub async fn update_bubble(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    detail: String,
    visible: bool,
    model: Option<crate::bridge::MascotModelRef>,
    agent: Option<String>,
    thinking_level: Option<String>,
    context_usage: Option<crate::bridge::ContextUsage>,
    prompt_actions: Option<serde_json::Value>,
    registry: State<'_, Arc<SessionRegistry>>,
) -> Result<(), String> {
    if window.label().starts_with("bubble_") {
        return Ok(());
    }
    let bubble_label = format!("bubble_{}", window.label());
    let payload = BubblePayload {
        title,
        detail,
        visible,
        model,
        agent,
        thinking_level,
        context_usage,
        prompt_actions,
    };

    {
        let mut bubbles = registry.bubbles.lock().await;
        bubbles.insert(bubble_label.clone(), payload.clone());
    }

    if !visible {
        if let Some(bwin) = app.get_webview_window(&bubble_label) {
            let _ = bwin.hide();
        }
        return Ok(());
    }

    let _create_guard = registry.bubble_create_lock.lock().await;

    if let Some(bwin) = app.get_webview_window(&bubble_label) {
        let _ = bwin.show();
        let _ = app.emit_to(&bubble_label, "mascot://bubble", &payload);
        return Ok(());
    }

    // Position the bubble window directly above the mascot window
    let bubble_w = 340.0;
    let bubble_h = 250.0;
    let (bx, by) = if let (Ok(pos), Ok(scale)) = (window.outer_position(), window.scale_factor()) {
        let mx = pos.x as f64 / scale;
        let my = pos.y as f64 / scale;
        let (min_x, min_y, max_x, max_y) = if let Ok(Some(mon)) = window.current_monitor() {
            let wa = mon.work_area();
            let ms = mon.scale_factor();
            let wx = wa.position.x as f64 / ms;
            let wy = wa.position.y as f64 / ms;
            let ww = wa.size.width as f64 / ms;
            let wh = wa.size.height as f64 / ms;
            (wx + 8.0, wy + 8.0, (wx + ww - bubble_w - 8.0).max(wx + 8.0), (wy + wh - bubble_h - 8.0).max(wy + 8.0))
        } else {
            (16.0, 36.0, f64::MAX, f64::MAX)
        };
        ((mx - 10.0).clamp(min_x, max_x), (my - bubble_h - 8.0).clamp(min_y, max_y))
    } else {
        (100.0, 100.0)
    };

    if let Ok(bwin) = WebviewWindowBuilder::new(
        &app,
        &bubble_label,
        WebviewUrl::App("index.html?mode=bubble".into()),
    )
    .title("Agent Response")
    .inner_size(bubble_w, bubble_h)
    .position(bx, by)
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .shadow(false)
    .resizable(true)
    .build()
    {
        crate::configure_macos_overlay_window(&bwin);
        let _ = app.emit_to(&bubble_label, "mascot://bubble", &payload);
    }

    Ok(())
}
