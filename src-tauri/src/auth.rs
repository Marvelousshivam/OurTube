//! YouTube sign-in for the desktop app.
//!
//! Replaces the extension's cookie access (`apps/extension/src/background/auth.ts`).
//! The user signs in to Google in a dedicated app window; that window shares
//! the app's WebView2 cookie store, so the session persists across restarts.
//!
//! Cookies never leave Rust: the proxy reads them here and attaches
//! `Cookie` + `Authorization: SAPISIDHASH ...` to signed YouTube requests.
//! The webview JS only ever learns *whether* a session exists.

use sha1::{Digest, Sha1};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::webview::cookie::Cookie;
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

static APP: OnceLock<AppHandle> = OnceLock::new();

const SIGNING_COOKIES: [&str; 3] = ["SAPISID", "__Secure-3PAPISID", "__Secure-1PAPISID"];
const FALLBACK_COOKIE_URLS: [&str; 3] = [
    "https://music.youtube.com/",
    "https://www.youtube.com/",
    "https://youtube.com/",
];
const LOGIN_LABEL: &str = "login";
const LOGOUT_LABEL: &str = "logout";
const KEEPALIVE_LABEL: &str = "session-keepalive";
const KEEPALIVE_URL: &str = "https://music.youtube.com/";
/// First refresh shortly after launch, then every few hours.
const KEEPALIVE_FIRST: Duration = Duration::from_secs(3 * 60);
const KEEPALIVE_EVERY: Duration = Duration::from_secs(4 * 60 * 60);
/// Long enough for YouTube Music's own scripts to run Google's cookie rotation.
const KEEPALIVE_DWELL: Duration = Duration::from_secs(45);
const LOGIN_URL: &str =
    "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F";
const ADD_SESSION_URL: &str =
    "https://accounts.google.com/AddSession?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F";
const LOGOUT_URL: &str =
    "https://accounts.google.com/Logout?continue=https%3A%2F%2Fmusic.youtube.com%2F";

pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    start_session_keepalive(app.clone());
}

/// Writes `Set-Cookie` headers from a signed YouTube response back into the
/// shared WebView2 cookie store.
///
/// Signed requests leave from Rust, so the browser never sees YouTube's
/// cookie updates (SIDCC and friends). Without this the stored session drifts
/// from what Google expects until the account looks signed out.
/// Must run off the main thread (WebView2 cookie calls deadlock there).
pub fn store_response_cookies(request_host: &str, set_cookie_headers: &[String]) {
    if set_cookie_headers.is_empty() {
        return;
    }
    let Some(app) = APP.get() else { return };
    let Some(window) = app.get_webview_window("main") else { return };
    for raw in set_cookie_headers {
        let Ok(mut cookie) = Cookie::parse(raw.to_string()) else {
            continue;
        };
        if cookie.domain().is_none() {
            cookie.set_domain(request_host.to_string());
        }
        if cookie.path().is_none() {
            cookie.set_path("/");
        }
        if let Err(e) = window.set_cookie(cookie) {
            eprintln!("[OurTube auth] could not store a rotated cookie: {e}");
        }
    }
}

/// Google rotates part of the session (`__Secure-1PSIDTS`) only from its own
/// page scripts. The main window never loads youtube.com, so a hidden window
/// opens YouTube Music for a moment every few hours while a session exists.
fn start_session_keepalive(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(KEEPALIVE_FIRST);
        loop {
            if has_session() && app.get_webview_window(LOGIN_LABEL).is_none() {
                refresh_session_once(&app);
            }
            std::thread::sleep(KEEPALIVE_EVERY);
        }
    });
}

fn refresh_session_once(app: &AppHandle) {
    if let Some(stale) = app.get_webview_window(KEEPALIVE_LABEL) {
        let _ = stale.close();
    }
    let Ok(url) = Url::parse(KEEPALIVE_URL) else { return };
    let built = WebviewWindowBuilder::new(app, KEEPALIVE_LABEL, WebviewUrl::External(url))
        .visible(false)
        .skip_taskbar(true)
        .additional_browser_args(crate::shell::WEBVIEW_BROWSER_ARGS)
        .focused(false)
        .build();
    match built {
        Ok(window) => {
            std::thread::sleep(KEEPALIVE_DWELL);
            let _ = window.close();
        }
        Err(e) => eprintln!("[OurTube auth] session keep-alive window failed: {e}"),
    }
}

fn read_cookies_for(window: &tauri::WebviewWindow, raw_url: &str) -> Option<(String, String)> {
    let parsed = Url::parse(raw_url).ok()?;
    let cookies = window.cookies_for_url(parsed).ok()?;
    if cookies.is_empty() {
        return None;
    }
    let sapisid = SIGNING_COOKIES.iter().find_map(|name| {
        cookies
            .iter()
            .find(|c| c.name() == *name && !c.value().is_empty())
            .map(|c| c.value().to_string())
    })?;
    let header = cookies
        .iter()
        .map(|c| format!("{}={}", c.name(), c.value()))
        .collect::<Vec<_>>()
        .join("; ");
    Some((header, sapisid))
}

/// Cookie header + SAPISID for a YouTube URL, read from the shared WebView2 store.
///
/// Must not run on the main thread on Windows (WebView2 cookie access
/// deadlocks there); callers run inside `spawn_blocking` / worker threads.
pub fn session_for(url: &str) -> Option<(String, String)> {
    let app = APP.get()?;
    let window = app.get_webview_window("main")?;
    if let Some(found) = read_cookies_for(&window, url) {
        return Some(found);
    }
    for fallback in FALLBACK_COOKIE_URLS {
        if fallback != url {
            if let Some(found) = read_cookies_for(&window, fallback) {
                return Some(found);
            }
        }
    }
    None
}

/// `SAPISIDHASH {ts}_{sha1("{ts} {sapisid} {origin}")}` - same as the extension.
pub fn sapisid_hash(sapisid: &str, origin: &str) -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = Sha1::new();
    hasher.update(format!("{ts} {sapisid} {origin}").as_bytes());
    format!("SAPISIDHASH {ts}_{}", hex::encode(hasher.finalize()))
}

fn has_session() -> bool {
    session_for("https://music.youtube.com/").is_some()
}

#[tauri::command]
pub async fn auth_signed_in() -> bool {
    tauri::async_runtime::spawn_blocking(has_session)
        .await
        .unwrap_or(false)
}

/// Opens the Google sign-in window. When the user lands back on
/// music.youtube.com with a session (or closes the window), emits `auth-changed`.
#[tauri::command]
pub async fn auth_open_login(app: AppHandle, add_session: bool) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(LOGIN_LABEL) {
        let _ = existing.set_focus();
        return Ok(());
    }
    let start = if add_session { ADD_SESSION_URL } else { LOGIN_URL };
    let url = Url::parse(start).map_err(|e| e.to_string())?;

    let win = WebviewWindowBuilder::new(&app, LOGIN_LABEL, WebviewUrl::External(url))
        .title("Sign in to YouTube Music - OurTube")
        .inner_size(500.0, 740.0)
        .additional_browser_args(crate::shell::WEBVIEW_BROWSER_ARGS)
        .center()
        .on_page_load(|window, payload| {
            if !matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                return;
            }
            let host = payload.url().host_str().unwrap_or("");
            if host != "music.youtube.com" && host != "www.youtube.com" {
                return;
            }
            // Cookie access must happen off the event-handler thread on Windows.
            std::thread::spawn(move || {
                if has_session() {
                    let _ = window.app_handle().emit("auth-changed", true);
                    let _ = window.close();
                }
            });
        })
        .build()
        .map_err(|e| e.to_string())?;

    let app_for_close = app.clone();
    win.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let app_handle = app_for_close.clone();
            std::thread::spawn(move || {
                let signed_in = has_session();
                let _ = app_handle.emit("auth-changed", signed_in);
            });
        }
    });

    Ok(())
}

/// Signs out of Google in the shared cookie store via Google's own logout
/// page in a hidden window (keeps the app's own localStorage/settings intact).
#[tauri::command]
pub async fn auth_sign_out(app: AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(LOGOUT_LABEL) {
        let _ = existing.close();
    }
    let url = Url::parse(LOGOUT_URL).map_err(|e| e.to_string())?;
    WebviewWindowBuilder::new(&app, LOGOUT_LABEL, WebviewUrl::External(url))
        .visible(false)
        .additional_browser_args(crate::shell::WEBVIEW_BROWSER_ARGS)
        .on_page_load(|window, payload| {
            if !matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                return;
            }
            let host = payload.url().host_str().unwrap_or("");
            if host == "music.youtube.com" || host == "www.youtube.com" || host == "accounts.google.com" {
                std::thread::spawn(move || {
                    if !has_session() {
                        let _ = window.app_handle().emit("auth-changed", false);
                        let _ = window.close();
                    }
                });
            }
        })
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}
