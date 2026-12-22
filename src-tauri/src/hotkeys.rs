//! Global hotkeys: shortcuts that control playback while another app has the
//! keyboard. The web app owns the user's choices and sends the whole set each
//! time it changes; an empty set turns them off.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::shell;

#[derive(Debug, Deserialize)]
pub struct Binding {
    pub action: String,
    /// "Ctrl+Alt+KeyP" style: modifiers, then a KeyboardEvent.code.
    pub keys: String,
}

#[derive(Debug, Serialize)]
pub struct BindingError {
    pub action: String,
    pub message: String,
}

/// Actions a hotkey may run; anything else is refused.
fn known(action: &str) -> Option<&'static str> {
    [
        "toggle", "next", "previous", "volumeUp", "volumeDown", "like", "seekBack", "seekForward",
        "show", "mini",
    ]
    .into_iter()
    .find(|a| *a == action)
}

fn run(app: &AppHandle, action: &'static str) {
    match action {
        "show" => shell::show_main(app),
        "mini" => shell::toggle_mini(app),
        "volumeUp" => shell::send_command(app, "volumeBy", Some(0.05)),
        "volumeDown" => shell::send_command(app, "volumeBy", Some(-0.05)),
        "seekBack" => shell::send_command(app, "seekBy", Some(-10.0)),
        "seekForward" => shell::send_command(app, "seekBy", Some(10.0)),
        other => shell::send_command(app, other, None),
    }
}

/// Replaces every registered hotkey. Returns the ones that could not be set,
/// usually because another app already owns the combination.
#[tauri::command]
pub fn hotkeys_set(app: AppHandle, bindings: Vec<Binding>) -> Vec<BindingError> {
    let shortcuts = app.global_shortcut();
    if let Err(e) = shortcuts.unregister_all() {
        crate::logfile::note(&format!("[OurTube hotkeys] couldn't clear the old set: {e}"));
    }
    let mut errors = Vec::new();
    for binding in bindings {
        let mut fail = |message: &str| {
            errors.push(BindingError { action: binding.action.clone(), message: message.into() })
        };
        let Some(action) = known(&binding.action) else {
            fail("Unknown action");
            continue;
        };
        let Ok(shortcut) = binding.keys.parse::<Shortcut>() else {
            fail("That key can't be used");
            continue;
        };
        // A bare key would be taken away from every other app.
        if shortcut.mods.is_empty() {
            fail("Add Ctrl, Alt or Win");
            continue;
        }
        let registered = shortcuts.on_shortcut(shortcut, move |app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                run(app, action);
            }
        });
        if registered.is_err() {
            fail("Another app is using this shortcut");
        }
    }
    errors
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_the_settings_page_sends_parse() {
        for keys in [
            "Ctrl+Alt+Space", "Ctrl+Alt+ArrowRight", "Ctrl+Alt+ArrowUp", "Ctrl+Shift+KeyL",
            "Alt+Shift+Digit5", "Ctrl+Alt+Super+F9", "Ctrl+Alt+Comma", "Ctrl+Alt+Numpad4",
        ] {
            assert!(keys.parse::<Shortcut>().is_ok(), "{keys}");
        }
        assert!("Ctrl+Alt+Nope".parse::<Shortcut>().is_err());
    }

    #[test]
    fn only_known_actions_run() {
        assert_eq!(known("toggle"), Some("toggle"));
        assert_eq!(known("quit"), None);
    }
}
