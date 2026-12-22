//! Start with Windows: a per-user entry under the registry's Run key, the same
//! list Task Manager's "Startup apps" page shows. No admin rights needed.

/// Passed by the Run entry, so the app can tell a login start from a click.
const LOGIN_ARG: &str = "--autostart";

pub fn launched_at_login() -> bool {
    std::env::args().any(|a| a == LOGIN_ARG)
}

/// The command Windows runs. Quoted: the install path can contain spaces.
fn run_command(exe: &std::path::Path) -> String {
    format!("\"{}\" {LOGIN_ARG}", exe.display())
}

#[cfg(windows)]
mod registry {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// Where Task Manager records entries the user switched off there.
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const NAME: &str = "OurTube";

    pub fn enabled() -> bool {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let listed = user
            .open_subkey(RUN)
            .and_then(|k| k.get_value::<String, _>(NAME))
            .is_ok();
        // First byte odd = disabled in Task Manager.
        let blocked = user
            .open_subkey(APPROVED)
            .and_then(|k| k.get_raw_value(NAME))
            .map(|v| v.bytes.first().is_some_and(|b| b & 1 == 1))
            .unwrap_or(false);
        listed && !blocked
    }

    pub fn set(command: Option<&str>) -> std::io::Result<()> {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let (run, _) = user.create_subkey(RUN)?;
        match command {
            Some(command) => {
                run.set_value(NAME, &command)?;
                // Turning it on here overrides an earlier "off" in Task Manager.
                if let Ok(k) = user.open_subkey_with_flags(APPROVED, KEY_SET_VALUE) {
                    let _ = k.delete_value(NAME);
                }
                Ok(())
            }
            None => match run.delete_value(NAME) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
                _ => Ok(()),
            },
        }
    }
}

#[tauri::command]
pub fn autostart_get() -> bool {
    #[cfg(windows)]
    return registry::enabled();
    #[cfg(not(windows))]
    false
}

#[tauri::command]
pub fn autostart_set(enabled: bool) -> Result<bool, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let command = run_command(&exe);
    #[cfg(windows)]
    {
        registry::set(enabled.then_some(command.as_str())).map_err(|e| e.to_string())?;
        Ok(registry::enabled())
    }
    #[cfg(not(windows))]
    {
        let _ = (enabled, command);
        Err("Only available on Windows".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_is_quoted() {
        let c = run_command(std::path::Path::new("C:/Users/A B/OurTube/ourtube.exe"));
        assert_eq!(c, "\"C:/Users/A B/OurTube/ourtube.exe\" --autostart");
    }
}
