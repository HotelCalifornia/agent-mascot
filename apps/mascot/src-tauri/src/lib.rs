mod bridge;
mod sessions;
mod vroid;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(serde::Serialize, Clone, Copy)]
struct GlobalCursor {
    x: f64,
    y: f64,
}

#[derive(Default)]
struct DragSyncState {
    last_pos: std::sync::Mutex<std::collections::HashMap<String, tauri::PhysicalPosition<i32>>>,
    independent: std::sync::Mutex<std::collections::HashSet<String>>,
}

#[cfg(target_os = "macos")]
fn set_macos_child_window(
    parent: &tauri::WebviewWindow,
    child: &tauri::WebviewWindow,
    attach: bool,
) {
    if let (Ok(p_ns), Ok(c_ns)) = (parent.ns_window(), child.ns_window()) {
        use objc2::msg_send;
        unsafe {
            let p_obj = p_ns as *mut objc2::runtime::AnyObject;
            let c_obj = c_ns as *mut objc2::runtime::AnyObject;
            if attach {
                // NSWindowAbove = 1
                let _: () = msg_send![p_obj, addChildWindow: c_obj, ordered: 1isize];
            } else {
                let _: () = msg_send![p_obj, removeChildWindow: c_obj];
            }
        }
    }
}

#[tauri::command]
fn start_mascot_drag(
    window: tauri::WebviewWindow,
    drag_state: tauri::State<'_, DragSyncState>,
    independent: bool,
) -> Result<(), String> {
    let label = window.label().to_string();
    if let Ok(pos) = window.outer_position() {
        if let Ok(mut map) = drag_state.last_pos.lock() {
            map.insert(label.clone(), pos);
        }
    }
    if let Ok(mut set) = drag_state.independent.lock() {
        if independent {
            set.insert(label.clone());
        } else {
            set.remove(&label);
        }
    }

    #[cfg(target_os = "macos")]
    {
        let win_clone = window.clone();
        let bubble_label = format!("bubble_{label}");
        let _ = window.run_on_main_thread(move || {
            if let Some(bwin) = win_clone.app_handle().get_webview_window(&bubble_label) {
                let attach = !independent && bwin.is_visible().unwrap_or(false);
                set_macos_child_window(&win_clone, &bwin, attach);
            }
            let _ = win_clone.start_dragging();
        });
        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
fn start_bubble_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let win_clone = window.clone();
        let parent_label = window
            .label()
            .strip_prefix("bubble_")
            .map(|s| s.to_string());
        let _ = window.run_on_main_thread(move || {
            if let Some(plabel) = parent_label {
                if let Some(pwin) = win_clone.app_handle().get_webview_window(&plabel) {
                    set_macos_child_window(&pwin, &win_clone, false);
                }
            }
            let _ = win_clone.start_dragging();
        });
        Ok(())
    }

    #[cfg(not(target_os = "macos"))]
    window.start_dragging().map_err(|e| e.to_string())
}

fn ensure_windows_on_screen(app: &tauri::AppHandle) {
    let Ok(monitors) = app.available_monitors() else {
        return;
    };
    if monitors.is_empty() {
        return;
    }
    let Some(primary) = app
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| monitors.first().cloned())
    else {
        return;
    };
    let p_work = primary.work_area();

    for (_label, win) in app.webview_windows() {
        if !win.is_visible().unwrap_or(false) {
            continue;
        }
        let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
            continue;
        };
        let wx = pos.x;
        let wy = pos.y;
        let ww = size.width as i32;
        let wh = size.height as i32;
        if ww <= 0 || wh <= 0 {
            continue;
        }

        let on_any_monitor = monitors.iter().any(|m| {
            let wa = m.work_area();
            let mx1 = wa.position.x;
            let my1 = wa.position.y;
            let mx2 = mx1 + wa.size.width as i32;
            let my2 = my1 + wa.size.height as i32;

            let overlap_w = (wx + ww).min(mx2) - wx.max(mx1);
            let overlap_h = (wy + wh).min(my2) - wy.max(my1);
            overlap_w >= 48 && overlap_h >= 48
        });

        if !on_any_monitor {
            let min_x = p_work.position.x;
            let max_x = (p_work.position.x + p_work.size.width as i32 - ww).max(min_x);
            let min_y = p_work.position.y;
            let max_y = (p_work.position.y + p_work.size.height as i32 - wh).max(min_y);

            let nx = wx.clamp(min_x, max_x);
            let ny = wy.clamp(min_y, max_y);
            let win_clone = win.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = win_clone.set_position(tauri::PhysicalPosition::new(nx, ny));
            });
        }
    }
}

async fn run_global_cursor_tracker(app: tauri::AppHandle) {
    let mut last_pos = tauri::PhysicalPosition::new(-999.0, -999.0);
    let mut interval = tokio::time::interval(std::time::Duration::from_millis(33)); // ~30 fps
    loop {
        interval.tick().await;
        if let Ok(cur_pos) = app.cursor_position() {
            let dx = cur_pos.x - last_pos.x;
            let dy = cur_pos.y - last_pos.y;
            if dx.abs() < 1.0 && dy.abs() < 1.0 {
                continue;
            }
            last_pos = cur_pos;

            for (_label, win) in app.webview_windows() {
                if let (Ok(win_pos), Ok(win_size)) = (win.outer_position(), win.outer_size()) {
                    let w = win_size.width as f64;
                    let h = win_size.height as f64;
                    if w > 0.0 && h > 0.0 {
                        let center_x = win_pos.x as f64 + w * 0.5;
                        let center_y = win_pos.y as f64 + h * 0.5;
                        // Normalized: [-1, 1] within window, outside spans across full monitor
                        let rel_x = (cur_pos.x - center_x) / (w * 0.5);
                        let rel_y = -((cur_pos.y - center_y) / (h * 0.5));
                        let _ = win.emit("mascot://cursor", GlobalCursor { x: rel_x, y: rel_y });
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub fn configure_macos_overlay_window(w: &tauri::WebviewWindow) {
    let win_target = w.clone();
    let label = w.label().to_string();
    let _ = w.run_on_main_thread(move || {
        match win_target.ns_window() {
            Ok(ns_win) => {
                use objc2::msg_send;
                unsafe {
                    let obj = ns_win as *mut objc2::runtime::AnyObject;

                    // 1. Order out first
                    let _: () = msg_send![obj, orderOut: std::ptr::null::<objc2::runtime::AnyObject>()];

                    // 2. Disable hidesOnDeactivate
                    let _: () = msg_send![obj, setHidesOnDeactivate: false];

                    // 3. NSWindowCollectionBehaviorCanJoinAllSpaces (1 << 0)
                    //    NSWindowCollectionBehaviorFullScreenAuxiliary (1 << 8)
                    let behavior: usize = (1 << 0) | (1 << 8);
                    let _: () = msg_send![obj, setCollectionBehavior: behavior];

                    // 4. Level 1001 (kCGScreenSaverWindowLevel + 1)
                    let level: isize = 1001;
                    let _: () = msg_send![obj, setLevel: level];

                    // 5. Order front regardless
                    let _: () = msg_send![obj, orderFrontRegardless];

                    let is_active_space: bool = msg_send![obj, isOnActiveSpace];
                    let current_behavior: usize = msg_send![obj, collectionBehavior];
                    let current_level: isize = msg_send![obj, level];
                    let hides_on_deactivate: bool = msg_send![obj, hidesOnDeactivate];
                    let is_visible: bool = msg_send![obj, isVisible];

                    eprintln!(
                        "[overlay] window {}: visible={}, onActiveSpace={}, behavior={}, level={}, hidesOnDeact={}",
                        label, is_visible, is_active_space, current_behavior, current_level, hides_on_deactivate
                    );
                }
            }
            Err(e) => {
                eprintln!("[overlay] failed to get ns_window for {}: {:?}", label, e);
            }
        }
    });
}

#[cfg(not(target_os = "macos"))]
pub fn configure_macos_overlay_window(_w: &tauri::WebviewWindow) {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(target_os = "macos")]
            let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            let registry = sessions::SessionRegistry::new(&handle);
            app.manage(DragSyncState::default());
            app.manage(vroid::VroidState::load(&handle));
            app.manage(registry.clone());
            app.manage(bridge::ReplyQueue::new());

            // Position and spawn main mascot window after activation policy is set to Accessory
            let (lx, ly) = if let Ok(Some(monitor)) = app.primary_monitor() {
                let scale = monitor.scale_factor();
                let work = monitor.work_area();
                let width = 320.0 * scale;
                let height = 420.0 * scale;
                let margin = 24.0 * scale;
                let x = (work.position.x as f64 + work.size.width as f64 - width - margin) / scale;
                let y = (work.position.y as f64 + work.size.height as f64 - height - margin) / scale;
                (x, y)
            } else {
                (100.0, 100.0)
            };

            if let Ok(main_win) = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("index.html".into()),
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
                configure_macos_overlay_window(&main_win);
            }

            // Cross-platform system tray / status bar icon (macOS menu bar, Windows tray, GNOME AppIndicator)
            let toggle_item = MenuItem::with_id(app, "toggle", "Show / Hide Mascots", true, None::<&str>)?;
            let hide_bubbles_item = MenuItem::with_id(app, "hide_bubbles", "Dismiss Response Bubbles", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let m_claude = MenuItem::with_id(app, "model_claude", "Model: mzem Claude", true, None::<&str>)?;
            let m_fish = MenuItem::with_id(app, "model_fish", "Model: BlueFatFish", true, None::<&str>)?;
            let m_yaya = MenuItem::with_id(app, "model_yaya", "Model: Yaya (娅娅)", true, None::<&str>)?;
            let m_kemei = MenuItem::with_id(app, "model_kemei", "Model: Kemei", true, None::<&str>)?;
            let m_xiaochai = MenuItem::with_id(app, "model_xiaochai", "Model: Xiaochai", true, None::<&str>)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Agent Mascot", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[
                    &toggle_item,
                    &hide_bubbles_item,
                    &sep1,
                    &m_claude,
                    &m_fish,
                    &m_yaya,
                    &m_kemei,
                    &m_xiaochai,
                    &sep2,
                    &quit_item,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .tooltip("Agent Mascot")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => {
                        let any_visible = app
                            .webview_windows()
                            .values()
                            .any(|w| w.is_visible().unwrap_or(false));
                        for (label, win) in app.webview_windows() {
                            if any_visible {
                                let _ = win.hide();
                            } else if !label.starts_with("bubble_") {
                                let _ = win.show();
                            }
                        }
                    }
                    "hide_bubbles" => {
                        for (label, win) in app.webview_windows() {
                            if label.starts_with("bubble_") {
                                let _ = win.hide();
                            }
                        }
                    }
                    "model_claude" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.emit("mascot://switch-model", "/models/mzem-claude.vrm");
                        }
                    }
                    "model_fish" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.emit("mascot://switch-model", "/models/bluefatfish.vrm");
                        }
                    }
                    "model_yaya" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.emit("mascot://switch-model", "/models/yaya.vrm");
                        }
                    }
                    "model_kemei" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.emit("mascot://switch-model", "/models/kemei.vrm");
                        }
                    }
                    "model_xiaochai" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.emit("mascot://switch-model", "/models/xiaochai.vrm");
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                });

            let tray_icon = tauri::include_image!("icons/tray-icon.png");
            #[cfg(target_os = "macos")]
            {
                tray_builder = tray_builder.icon_templated(tray_icon);
            }
            #[cfg(not(target_os = "macos"))]
            {
                tray_builder = tray_builder.icon(tray_icon);
            }
            let _ = tray_builder.build(app);

            let bridge_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                bridge::serve(bridge_handle, "127.0.0.1:47890").await;
            });

            let cursor_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                run_global_cursor_tracker(cursor_handle).await;
            });

            let screen_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
                loop {
                    interval.tick().await;
                    ensure_windows_on_screen(&screen_handle);
                }
            });

            tauri::async_runtime::spawn(async move {
                sessions::run_idle_sweeper(handle, registry).await;
            });
            Ok(())
        })
        .on_window_event(|_window, _event| {
            #[cfg(not(target_os = "macos"))]
            if let tauri::WindowEvent::Moved(new_pos) = _event {
                let window = _window;
                let label = window.label();
                if label.starts_with("bubble_") {
                    return;
                }
                let app = window.app_handle();
                let drag_state = app.state::<DragSyncState>();
                let prev_pos = drag_state
                    .last_pos
                    .lock()
                    .ok()
                    .and_then(|mut map| map.insert(label.to_string(), *new_pos));
                let is_independent = drag_state
                    .independent
                    .lock()
                    .map(|set| set.contains(label))
                    .unwrap_or(false);

                if let Some(prev) = prev_pos {
                    let dx = new_pos.x - prev.x;
                    let dy = new_pos.y - prev.y;
                    if (dx != 0 || dy != 0) && !is_independent {
                        let bubble_label = format!("bubble_{label}");
                        if let Some(bwin) = app.get_webview_window(&bubble_label) {
                            if let Ok(bpos) = bwin.outer_position() {
                                let _ = bwin.set_position(tauri::PhysicalPosition::new(
                                    bpos.x + dx,
                                    bpos.y + dy,
                                ));
                            }
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            start_mascot_drag,
            start_bubble_drag,
            vroid::vroid_get_status,
            vroid::vroid_configure,
            vroid::vroid_start_auth,
            vroid::vroid_load_model,
            sessions::get_initial_state,
            sessions::get_initial_bubble,
            sessions::update_bubble,
            sessions::list_known_sessions,
            sessions::list_active_harnesses,
            sessions::list_known_commands,
            sessions::list_known_models,
            sessions::list_known_agents,
            sessions::bind_window_session,
            sessions::create_new_session,
            sessions::rename_session,
            sessions::close_session,
            sessions::close_mascot_window,
            bridge::send_reply,
            bridge::submit_prompt_action,
            bridge::switch_session_model,
            bridge::switch_session_agent,
            bridge::switch_thinking_level,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Agent Mascot");
}
