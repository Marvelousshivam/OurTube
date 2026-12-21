//! Windows theming for the web UI: the system accent colour and the Mica /
//! Acrylic backdrop behind the main window.
//!
//! The main window is created transparent (tauri.conf.json), and the page
//! paints its own opaque background unless the theme asks for a backdrop.

use tauri::{AppHandle, Manager};

/// The Windows accent colour as `#rrggbb`, or `None` where there isn't one.
#[tauri::command]
pub fn system_accent_color() -> Option<String> {
    accent_color()
}

#[cfg(windows)]
fn accent_color() -> Option<String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let dwm = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Software\\Microsoft\\Windows\\DWM")
        .ok()?;
    // Stored as 0xAABBGGRR.
    let value: u32 = dwm.get_value("AccentColor").ok()?;
    let (r, g, b) = (value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff);
    Some(format!("#{r:02x}{g:02x}{b:02x}"))
}

#[cfg(not(windows))]
fn accent_color() -> Option<String> {
    None
}

/// Puts `material` ("mica", "acrylic" or "none") behind the main window.
/// Returns whether a backdrop is now active, so the page knows whether to make
/// its background see-through.
#[tauri::command]
pub fn set_window_material(app: AppHandle, material: String) -> Result<bool, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    apply(&window, &material)
}

#[cfg(windows)]
fn apply(window: &tauri::WebviewWindow, material: &str) -> Result<bool, String> {
    use tauri::window::{Color, Effect, EffectsBuilder};
    let effect = match material {
        "mica" => Some(Effect::Mica),
        "acrylic" => Some(Effect::Acrylic),
        _ => None,
    };
    match effect {
        Some(effect) => {
            window
                .set_effects(EffectsBuilder::new().effect(effect).build())
                .map_err(|e| e.to_string())?;
            // Let the backdrop show through the webview where the page is
            // transparent.
            window
                .set_background_color(Some(Color(0, 0, 0, 0)))
                .map_err(|e| e.to_string())?;
            Ok(true)
        }
        None => {
            window
                .set_effects(None::<tauri::utils::config::WindowEffectsConfig>)
                .map_err(|e| e.to_string())?;
            Ok(false)
        }
    }
}

#[cfg(not(windows))]
fn apply(_window: &tauri::WebviewWindow, _material: &str) -> Result<bool, String> {
    Ok(false)
}
