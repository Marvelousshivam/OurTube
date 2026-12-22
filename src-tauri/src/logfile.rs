//! A small log on this PC, for problem reports. It is never sent anywhere by
//! the app: the user sees a report in full and decides what to do with it.
//!
//! Kept in the app's log folder as `ourtube.log`, plus one older file, so what
//! led up to a crash is still there after a restart.

use serde::Serialize;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::webview::cookie::time::OffsetDateTime;
use tauri::{AppHandle, Manager};

const MAX_BYTES: u64 = 512 * 1024;
const MAX_LINE: usize = 1500;
/// How much of the log a report can use.
const READ_BYTES: u64 = 60 * 1024;

static DIR: Mutex<Option<PathBuf>> = Mutex::new(None);

fn current(dir: &Path) -> PathBuf {
    dir.join("ourtube.log")
}
fn older(dir: &Path) -> PathBuf {
    dir.join("ourtube.old.log")
}

pub fn init(app: &AppHandle) {
    if let Ok(dir) = app.path().app_log_dir() {
        if std::fs::create_dir_all(&dir).is_ok() {
            if let Ok(mut d) = DIR.lock() {
                *d = Some(dir);
            }
        }
    }
    note(&format!("---- OurTube {} started", app.package_info().version));

    let usual = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        note(&format!("CRASH {info}"));
        usual(info);
    }));
}

fn stamp() -> String {
    let t = OffsetDateTime::now_utc();
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        t.year(),
        t.month() as u8,
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    )
}

/// Adds a line from the Rust side.
pub fn note(message: &str) {
    eprintln!("{message}");
    append(&[format!("{} app   {message}", stamp())]);
}

fn append(lines: &[String]) {
    // try_lock: a panic while this lock is held must not deadlock the hook.
    let Ok(dir) = DIR.try_lock() else { return };
    if let Some(dir) = dir.as_deref() {
        let _ = append_in(dir, lines);
    }
}

fn append_in(dir: &Path, lines: &[String]) -> std::io::Result<()> {
    let path = current(dir);
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > MAX_BYTES) {
        std::fs::rename(&path, older(dir))?;
    }
    let mut text = String::new();
    for line in lines {
        text.extend(line.chars().take(MAX_LINE).map(|c| if c == '\n' || c == '\r' { ' ' } else { c }));
        text.push('\n');
    }
    OpenOptions::new().create(true).append(true).open(path)?.write_all(text.as_bytes())
}

fn tail(path: &Path, max: u64) -> String {
    let read = || -> std::io::Result<String> {
        let mut f = File::open(path)?;
        let len = f.metadata()?.len();
        f.seek(SeekFrom::Start(len.saturating_sub(max)))?;
        let mut bytes = Vec::new();
        f.read_to_end(&mut bytes)?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        // Start on a whole line.
        Ok(match (len > max, text.split_once('\n')) {
            (true, Some((_, rest))) => rest.to_string(),
            _ => text,
        })
    };
    read().unwrap_or_default()
}

fn recent(dir: &Path) -> String {
    let now = tail(&current(dir), READ_BYTES);
    let room = READ_BYTES.saturating_sub(now.len() as u64);
    // Just rolled over: fill up from the file before.
    if room > 1024 {
        tail(&older(dir), room) + &now
    } else {
        now
    }
}

/// Lines from the page (already time-stamped and cleaned there).
#[tauri::command]
pub async fn log_write(lines: Vec<String>) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        append(&lines[..lines.len().min(200)]);
    })
    .await;
}

#[tauri::command]
pub async fn log_read() -> String {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = DIR.lock().ok().and_then(|d| d.clone());
        dir.map(|d| recent(&d)).unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

#[derive(Serialize)]
pub struct SystemInfo {
    version: String,
    os: String,
    arch: String,
    webview: String,
}

#[tauri::command]
pub fn system_info(app: AppHandle) -> SystemInfo {
    SystemInfo {
        version: app.package_info().version.to_string(),
        os: os_name(),
        arch: std::env::consts::ARCH.into(),
        webview: tauri::webview_version().unwrap_or_else(|_| "unknown".into()),
    }
}

#[cfg(windows)]
fn os_name() -> String {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    let Ok(key) = winreg::RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
    else {
        return "Windows".into();
    };
    let build: String = key.get_value("CurrentBuildNumber").unwrap_or_default();
    let patch: u32 = key.get_value("UBR").unwrap_or(0);
    let release: String = key.get_value("DisplayVersion").unwrap_or_default();
    // Windows 11 still calls itself "Windows 10" in ProductName.
    let name = if build.parse::<u32>().unwrap_or(0) >= 22000 { "Windows 11" } else { "Windows 10" };
    format!("{name} {release} (build {build}.{patch})")
}

#[cfg(not(windows))]
fn os_name() -> String {
    std::env::consts::OS.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_recent_lines_across_a_rollover() {
        let dir = std::env::temp_dir().join(format!("ourtube-log-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..9000 {
            append_in(&dir, &[format!("line {i} {}\nstill the same line", "x".repeat(60))]).unwrap();
        }
        let size = std::fs::metadata(current(&dir)).unwrap().len();
        assert!(size <= MAX_BYTES + 200);
        assert!(older(&dir).exists());
        let text = recent(&dir);
        assert!(text.len() as u64 <= READ_BYTES);
        let numbers: Vec<usize> = text
            .lines()
            .map(|l| l.split(' ').nth(1).unwrap().parse().unwrap())
            .collect();
        assert_eq!(numbers.last(), Some(&8999));
        assert!(numbers.windows(2).all(|w| w[1] == w[0] + 1));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
