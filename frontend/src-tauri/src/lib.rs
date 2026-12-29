use serde::Serialize;
use std::{thread, time::Duration};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, WindowEvent,
};
mod active_window;
mod audio_monitor;

#[derive(Serialize, Clone)]
struct CursorPayload {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    inside: bool,
}

fn spawn_cursor_tracker(app: tauri::AppHandle) {
    thread::spawn(move || {
        let mut last_key: Option<(i32, i32, i32, i32)> = None;
        loop {
            let Some(window) = app.get_webview_window("main") else {
                break;
            };
            let snapshot = (|| -> tauri::Result<_> {
                let cursor = window.cursor_position()?;
                let win_pos = window.inner_position()?;
                let win_size = window.inner_size()?;
                let scale = window.scale_factor()?;
                Ok((cursor, win_pos, win_size, scale))
            })();

            if let Ok((cursor, win_pos, win_size, scale)) = snapshot {
                let key = (
                    cursor.x.round() as i32,
                    cursor.y.round() as i32,
                    win_pos.x,
                    win_pos.y,
                );
                if last_key != Some(key) {
                    last_key = Some(key);
                    let rel_x_phys = cursor.x - win_pos.x as f64;
                    let rel_y_phys = cursor.y - win_pos.y as f64;
                    let w_phys = win_size.width as f64;
                    let h_phys = win_size.height as f64;
                    let inside = rel_x_phys >= 0.0
                        && rel_x_phys <= w_phys
                        && rel_y_phys >= 0.0
                        && rel_y_phys <= h_phys;
                    let safe_scale = if scale > 0.0 { scale } else { 1.0 };
                    let _ = window.emit(
                        "cursor-global",
                        CursorPayload {
                            x: rel_x_phys / safe_scale,
                            y: rel_y_phys / safe_scale,
                            width: w_phys / safe_scale,
                            height: h_phys / safe_scale,
                            inside,
                        },
                    );
                }
            }
            thread::sleep(Duration::from_millis(33));
        }
    });
}

fn open_settings(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn toggle_overlay(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_visible().unwrap_or(true) {
            let _ = win.hide();
        } else {
            let _ = win.show();
        }
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let settings_item = MenuItem::with_id(app, "open_settings", "Mở Cài đặt...", true, None::<&str>)?;
    let open_chat_i = MenuItem::with_id(app, "open_chat", "Mở Chat...", true, None::<&str>)?;
    let overlay_item = MenuItem::with_id(app, "toggle_overlay", "Hiện / Ẩn Stheno", true, None::<&str>)?;
    let idle_item = MenuItem::with_id(app, "toggle_idle", "Bật / Tắt Idle", true, None::<&str>)?;
    let blink_item = MenuItem::with_id(app, "test_blink", "Chớp mắt thử", true, None::<&str>)?;
    let talk_item = MenuItem::with_id(app, "test_talk", "Nói thử", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Thoát Stheno", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &settings_item,
            &overlay_item,
            &idle_item,
            &blink_item,
            &talk_item,
            &quit_item,
            &open_chat_i,
        ],
    )?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open_settings" => open_settings(app),
            "open_chat" => {
                if let Some(win) = app.get_webview_window("quick-menu") {
                    let _ = win.show();
                    let _ = win.set_focus();
                    let _ = app.emit("quick-menu:opened", ());
                }
            }
            "toggle_overlay" => toggle_overlay(app),
            "toggle_idle" | "test_blink" | "test_talk" => {
                if let Some(main_win) = app.get_webview_window("main") {
                    let _ = main_win.emit("tray-action", event.id.as_ref());
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                open_settings(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let _tray = builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            spawn_cursor_tracker(app.handle().clone());
            setup_tray(app)?;
            active_window::spawn_monitor(app.handle().clone());
            audio_monitor::spawn_monitor(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "settings" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
