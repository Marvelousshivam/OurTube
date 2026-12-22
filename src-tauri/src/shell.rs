//! Desktop shell: tray icon, close-to-tray, the mini player window and the
//! system media controls (media keys, the Windows media flyout, lock screen).
//!
//! The web app owns playback state. It pushes what the OS should show through
//! `media_update`, and every control the OS or the tray offers comes back to
//! the main window as a `player-command` event, so both audio engines (HTML
//! `<audio>` and the native DAC) are driven the same way.

use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig,
    SeekDirection,
};

/// WebView2 browser arguments. Must be identical for every window: WebView2
/// refuses to create a webview whose arguments differ from the others sharing
/// its data directory. Keep in sync with `additionalBrowserArgs` in
/// tauri.conf.json (the main window). Tauri's own defaults are repeated
/// because this list replaces them; `HardwareMediaKeyHandling` stops Chromium
/// from also reacting to media keys, which the SMTC integration below owns.
pub const WEBVIEW_BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling";

const MAIN_LABEL: &str = "main";
const MINI_LABEL: &str = "mini";
const TRAY_ID: &str = "ourtube-tray";

/// When true (the default) closing the main window hides it to the tray and
/// music keeps playing. The web app syncs the user's setting at startup.
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);
/// Set once the user picks Quit, so the close request is allowed through.
static QUITTING: AtomicBool = AtomicBool::new(false);
/// Set once the page has called `shell_ready`.
static PAGE_READY: AtomicBool = AtomicBool::new(false);

thread_local! {
    // SMTC objects are created on, and only touched from, the main thread.
    static MEDIA_CONTROLS: RefCell<Option<MediaControls>> = const { RefCell::new(None) };
}

/// A control for the main window's player, from the tray, the mini player or
/// the OS media controls.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerCommand {
    pub action: &'static str,
    /// Seconds for `seek` / `seekBy`, 0.0-1.0 for `volume`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
}

pub fn send_command(app: &AppHandle, action: &'static str, value: Option<f64>) {
    let _ = app.emit_to(MAIN_LABEL, "player-command", PlayerCommand { action, value });
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    build_tray(app)?;
    init_media_controls(app);
    show_main_if_page_never_loads(app.clone());
    Ok(())
}

// ---- Main window lifecycle ---------------------------------------------------

/// Called from the main window's `CloseRequested`. Returns true when the close
/// should be cancelled because the window was hidden to the tray instead.
pub fn hide_instead_of_close(app: &AppHandle) -> bool {
    if QUITTING.load(Ordering::SeqCst) || !CLOSE_TO_TRAY.load(Ordering::SeqCst) {
        return false;
    }
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let _ = main.hide();
    }
    true
}

pub fn show_main(app: &AppHandle) {
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
}

fn quit(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    let _ = crate::dac::dac_stop();
    app.exit(0);
}

/// The main window is created hidden (`visible: false` in tauri.conf.json) so
/// it can appear already styled, or stay in the tray when Windows started it.
/// The page calls this once its settings are read.
#[tauri::command]
pub fn shell_ready(app: AppHandle, custom_title_bar: bool, start_in_tray: bool) {
    set_title_bar(&app, custom_title_bar);
    let first = !PAGE_READY.swap(true, Ordering::SeqCst);
    // Later calls are page reloads: leave the window as the user has it.
    if first && !(crate::autostart::launched_at_login() && start_in_tray) {
        show_main(&app);
    }
}

/// Safety net: if the page fails to load, show the window anyway with the
/// normal Windows title bar, so it can still be seen and closed.
fn show_main_if_page_never_loads(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(8));
        if !PAGE_READY.load(Ordering::SeqCst) && !crate::autostart::launched_at_login() {
            show_main(&app);
        }
    });
}

fn set_title_bar(app: &AppHandle, custom: bool) {
    if let Some(main) = app.get_webview_window(MAIN_LABEL) {
        let _ = main.set_decorations(!custom);
    }
}

#[tauri::command]
pub fn shell_set_custom_title_bar(app: AppHandle, enabled: bool) {
    set_title_bar(&app, enabled);
}

/// The custom title bar's window buttons. Close goes through the same path as
/// the native button, so close-to-tray still applies.
#[tauri::command]
pub fn shell_window(app: AppHandle, action: String) {
    let Some(main) = app.get_webview_window(MAIN_LABEL) else { return };
    let _ = match action.as_str() {
        "minimize" => main.minimize(),
        "maximize" => {
            if main.is_maximized().unwrap_or(false) {
                main.unmaximize()
            } else {
                main.maximize()
            }
        }
        "close" => main.close(),
        _ => Ok(()),
    };
}

#[tauri::command]
pub fn shell_set_close_to_tray(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
pub fn shell_show_main(app: AppHandle) {
    show_main(&app);
}

// ---- Tray ------------------------------------------------------------------------

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let play_pause = MenuItem::with_id(app, "toggle", "Play / Pause", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "Next track", true, None::<&str>)?;
    let previous = MenuItem::with_id(app, "previous", "Previous track", true, None::<&str>)?;
    let mini = MenuItem::with_id(app, "mini", "Mini player", true, None::<&str>)?;
    let show = MenuItem::with_id(app, "show", "Open OurTube", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &play_pause,
            &next,
            &previous,
            &PredefinedMenuItem::separator(app)?,
            &mini,
            &show,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("OurTube")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle" => send_command(app, "toggle", None),
            "next" => send_command(app, "next", None),
            "previous" => send_command(app, "previous", None),
            "mini" => toggle_mini(app),
            "show" => show_main(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Left click brings the app back; right click opens the menu.
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

fn set_tray_tooltip(app: &AppHandle, text: &str) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        // Windows caps tray tooltips at 127 characters.
        let short: String = text.chars().take(120).collect();
        let _ = tray.set_tooltip(Some(short));
    }
}

// ---- Mini player -------------------------------------------------------------------

pub fn toggle_mini(app: &AppHandle) {
    if let Some(mini) = app.get_webview_window(MINI_LABEL) {
        let _ = mini.close();
        return;
    }
    let built = WebviewWindowBuilder::new(app, MINI_LABEL, WebviewUrl::App("mini.html".into()))
        .title("OurTube mini player")
        .inner_size(380.0, 132.0)
        .min_inner_size(320.0, 112.0)
        .max_inner_size(640.0, 180.0)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .additional_browser_args(WEBVIEW_BROWSER_ARGS)
        .build();
    if let Err(e) = built {
        crate::logfile::note(&format!("[OurTube shell] mini player failed to open: {e}"));
    }
}

#[tauri::command]
pub fn mini_player_toggle(app: AppHandle) {
    toggle_mini(&app);
}

/// Commands from the mini player window, forwarded to the main window's player.
#[tauri::command]
pub fn mini_player_command(app: AppHandle, action: String, value: Option<f64>) {
    let action: &'static str = match action.as_str() {
        "toggle" => "toggle",
        "next" => "next",
        "previous" => "previous",
        "seek" => "seek",
        "volume" => "volume",
        "like" => "like",
        "open" => {
            show_main(&app);
            return;
        }
        _ => return,
    };
    send_command(&app, action, value);
}

// ---- System media controls (SMTC on Windows) ----------------------------------------

fn init_media_controls(app: &AppHandle) {
    #[cfg(windows)]
    let hwnd = app
        .get_webview_window(MAIN_LABEL)
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as *mut std::ffi::c_void);
    #[cfg(not(windows))]
    let hwnd = None;

    #[cfg(windows)]
    {
        if hwnd.is_none() {
            crate::logfile::note(&format!("[OurTube shell] no main window handle; media keys disabled"));
            return;
        }
    }

    let config = PlatformConfig {
        display_name: "OurTube",
        dbus_name: "ourtube",
        hwnd,
    };
    let mut controls = match MediaControls::new(config) {
        Ok(c) => c,
        Err(e) => {
            crate::logfile::note(&format!("[OurTube shell] media controls unavailable: {e:?}"));
            return;
        }
    };
    let handle = app.clone();
    let attached = controls.attach(move |event| match event {
        MediaControlEvent::Play => send_command(&handle, "play", None),
        MediaControlEvent::Pause => send_command(&handle, "pause", None),
        MediaControlEvent::Toggle => send_command(&handle, "toggle", None),
        MediaControlEvent::Next => send_command(&handle, "next", None),
        MediaControlEvent::Previous => send_command(&handle, "previous", None),
        MediaControlEvent::Stop => send_command(&handle, "pause", None),
        MediaControlEvent::Seek(dir) => send_command(&handle, "seekBy", Some(seek_step(dir, 10.0))),
        MediaControlEvent::SeekBy(dir, by) => {
            send_command(&handle, "seekBy", Some(seek_step(dir, by.as_secs_f64())))
        }
        MediaControlEvent::SetPosition(MediaPosition(at)) => {
            send_command(&handle, "seek", Some(at.as_secs_f64()))
        }
        MediaControlEvent::SetVolume(v) => send_command(&handle, "volume", Some(v)),
        MediaControlEvent::Raise => show_main(&handle),
        MediaControlEvent::Quit => quit(&handle),
        MediaControlEvent::OpenUri(_) => {}
    });
    if let Err(e) = attached {
        crate::logfile::note(&format!("[OurTube shell] media controls attach failed: {e:?}"));
        return;
    }
    MEDIA_CONTROLS.with(|slot| *slot.borrow_mut() = Some(controls));
}

fn seek_step(dir: SeekDirection, secs: f64) -> f64 {
    match dir {
        SeekDirection::Forward => secs,
        SeekDirection::Backward => -secs,
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaTrack {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub artwork_url: Option<String>,
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaUpdate {
    /// Sent when the track changes; omitted for play/pause/seek updates.
    pub track: Option<MediaTrack>,
    /// None = nothing loaded (controls show as stopped).
    pub playing: Option<bool>,
    pub position_sec: Option<f64>,
}

fn secs(v: f64) -> Duration {
    Duration::from_secs_f64(if v.is_finite() && v > 0.0 { v } else { 0.0 })
}

/// What the OS media controls and the tray tooltip should show.
#[tauri::command]
pub fn media_update(app: AppHandle, update: MediaUpdate) {
    if let Some(track) = &update.track {
        set_tray_tooltip(&app, &format!("{} - {}", track.title, track.artist));
    } else if update.playing.is_none() {
        set_tray_tooltip(&app, "OurTube");
    }

    let _ = app.run_on_main_thread(move || {
        MEDIA_CONTROLS.with(|slot| {
            let mut slot = slot.borrow_mut();
            let Some(controls) = slot.as_mut() else { return };
            if let Some(track) = &update.track {
                let artwork = track
                    .artwork_url
                    .as_deref()
                    .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
                    .map(crate::library::art_url_for_windows);
                let _ = controls.set_metadata(MediaMetadata {
                    title: Some(track.title.as_str()),
                    artist: Some(track.artist.as_str()),
                    album: track.album.as_deref(),
                    cover_url: artwork.as_deref(),
                    duration: track.duration_sec.map(secs),
                });
            }
            let progress = update.position_sec.map(|p| MediaPosition(secs(p)));
            let playback = match update.playing {
                Some(true) => MediaPlayback::Playing { progress },
                Some(false) => MediaPlayback::Paused { progress },
                None => MediaPlayback::Stopped,
            };
            let _ = controls.set_playback(playback);
        });
    });
}
