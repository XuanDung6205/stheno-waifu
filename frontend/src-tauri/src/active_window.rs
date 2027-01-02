use serde::Serialize;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ActiveWindowInfo {
    pub exe: String,
    pub title: String,
    pub idle_sec: u32,
    pub is_private: bool,
    pub is_fullscreen: bool,
}

#[cfg(windows)]
mod win32 {
    use super::ActiveWindowInfo;
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::path::Path;
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId,
    };

    const PRIVATE_KEYWORDS: &[&str] = &[
        "incognito",
        "inprivate",
        "ẩn danh",
        "bitwarden",
        "keepass",
        "1password",
    ];

    const IGNORED_TITLES: &[&str] = &[
        "Task Switching",
        "Snipping Tool Overlay",
    ];

    pub fn get_idle_sec() -> u32 {
        unsafe {
            let mut lii = LASTINPUTINFO {
                cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
                dwTime: 0,
            };
            if GetLastInputInfo(&mut lii) == 0 {
                return 0;
            }
            // Dùng GetTickCount + wrapping_sub vì dwTime là u32 (quay vòng mỗi ~49.7 ngày)
            GetTickCount().wrapping_sub(lii.dwTime) / 1000
        }
    }

    unsafe fn is_window_fullscreen(hwnd: HWND) -> bool {
        let mut win_rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(hwnd, &mut win_rect) == 0 {
            return false;
        }

        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if monitor.is_null() {
            return false;
        }

        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            rcWork: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            dwFlags: 0,
        };
        if GetMonitorInfoW(monitor, &mut mi) == 0 {
            return false;
        }

        let mon = mi.rcMonitor;
        win_rect.left <= mon.left + 1
            && win_rect.top <= mon.top + 1
            && win_rect.right >= mon.right - 1
            && win_rect.bottom >= mon.bottom - 1
    }

    pub fn get_active_window() -> Option<ActiveWindowInfo> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() {
                return None;
            }

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 || pid == std::process::id() {
                return None;
            }

            let mut title_buf = [0u16; 512];
            let title_len = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
            let raw_title = if title_len > 0 {
                String::from_utf16_lossy(&title_buf[..title_len as usize])
            } else {
                String::new()
            };

            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if IGNORED_TITLES.contains(&raw_title.as_str()) {
                if !handle.is_null() {
                    CloseHandle(handle);
                }
                return None;
            }
            let exe = if !handle.is_null() {
                let mut path_buf = [0u16; 1024];
                let mut size = path_buf.len() as u32;
                let ok = QueryFullProcessImageNameW(handle, 0, path_buf.as_mut_ptr(), &mut size);
                CloseHandle(handle);
                if ok != 0 && size > 0 {
                    let os = OsString::from_wide(&path_buf[..size as usize]);
                    Path::new(&os)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_lowercase()
                } else {
                    String::new()
                }
            } else {
                String::new()
            };
            if exe == "msedgewebview2.exe" && raw_title.starts_with("DevTools") {
                return None;
            }

            let title_lower = raw_title.to_lowercase();
            let is_private = PRIVATE_KEYWORDS
                .iter()
                .any(|kw| exe.contains(kw) || title_lower.contains(kw));
            let is_fullscreen = if is_private {
                false
            } else {
                is_window_fullscreen(hwnd)
            };

            Some(ActiveWindowInfo {
                exe: if is_private { "private".into() } else { exe },
                title: if is_private { String::new() } else { raw_title },
                idle_sec: get_idle_sec(),
                is_private,
                is_fullscreen,
            })
        }
    }
}

#[cfg(windows)]
pub fn spawn_monitor(app: AppHandle) {
    use std::thread;
    use std::time::Duration;
    use tauri::Emitter;

    const IDLE_THRESHOLD_SEC: u32 = 180;

    thread::spawn(move || {
        let mut last_key: Option<(String, String, bool, bool)> = None;

        loop {
            if let Some(info) = win32::get_active_window() {
                let key = (
                    info.exe.clone(),
                    info.title.clone(),
                    info.idle_sec >= IDLE_THRESHOLD_SEC,
                    info.is_fullscreen,
                );
                if last_key.as_ref() != Some(&key) {
                    last_key = Some(key);
                    let _ = app.emit("stheno://active-window", &info);
                }
            }
            thread::sleep(Duration::from_millis(1500));
        }
    });
}

#[cfg(not(windows))]
pub fn spawn_monitor(_app: AppHandle) {}