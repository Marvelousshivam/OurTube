//! Native Discord Rich Presence via Discord's local IPC named pipe.
//!
//! Unlike the browser extension (which had to read the user's Discord token
//! and maintain a Gateway WebSocket), a desktop app can talk directly to the
//! local Discord client over `\\.\pipe\discord-ipc-0..9` using OurTube's
//! registered application ID (`1543679166967193620`). No Discord login or user
//! token is required.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const APPLICATION_ID: &str = "1543679166967193620";
const PROJECT_URL: &str = "https://github.com/Marvelousshivam/OurTube";
const DEFAULT_BUTTON_1: &str = "Listen on YouTube Music";
const DEFAULT_BUTTON_2: &str = "Visit OurTube";
const APP_NAME: &str = "OurTube";

const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordUserInfo {
    pub id: String,
    pub name: String,
    pub username: String,
    pub avatar_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiscordState {
    pub available: bool,
    pub connected: bool,
    pub enabled: bool,
    pub user: Option<DiscordUserInfo>,
    pub gateway: String,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordNowPlaying {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub artwork_url: Option<String>,
    pub position_ms: f64,
    pub duration_ms: f64,
    pub playback_rate: Option<f64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordPresenceOptions {
    pub activity_type: Option<String>,
    pub use_details: Option<bool>,
    pub activity_name: Option<String>,
    pub show_elapsed: Option<bool>,
    pub show_artwork: Option<bool>,
    pub show_buttons: Option<bool>,
    pub button1_text: Option<String>,
    pub button1_visible: Option<bool>,
    pub button2_text: Option<String>,
    pub button2_visible: Option<bool>,
    pub incognito: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub struct DiscordSetPresencePayload {
    pub track: Option<DiscordNowPlaying>,
    #[serde(default)]
    pub options: DiscordPresenceOptions,
}

/// State the commands read and write. Only short critical sections: the pipe
/// itself is owned by the worker thread, so a stalled Discord client can never
/// block a command (or the async runtime) while it holds this lock.
struct Shared {
    connected: bool,
    user: Option<DiscordUserInfo>,
    enabled: bool,
    manually_disconnected: bool,
    problem: Option<String>,
}

fn shared() -> &'static Mutex<Shared> {
    static STATE: OnceLock<Mutex<Shared>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(Shared {
            connected: false,
            user: None,
            enabled: true,
            manually_disconnected: false,
            problem: None,
        })
    })
}

fn lock_shared() -> std::sync::MutexGuard<'static, Shared> {
    shared().lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

enum Job {
    /// Connect if not connected; reply when done.
    Connect(Option<Sender<Result<(), String>>>),
    /// Drop the current pipe and connect again; reply when done.
    Reconnect(Sender<Result<(), String>>),
    /// Clear the activity and close the pipe.
    Disconnect,
    /// Set (Some) or clear (None) the activity. Only the newest one queued is sent.
    Presence(Option<Value>),
}

/// How long a command waits for the worker before answering with what it knows.
const REPLY_TIMEOUT: Duration = Duration::from_secs(4);

fn worker() -> &'static Mutex<Sender<Job>> {
    static TX: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = channel::<Job>();
        std::thread::Builder::new()
            .name("discord-ipc".into())
            .spawn(move || run_worker(rx))
            .expect("discord ipc thread");
        Mutex::new(tx)
    })
}

fn submit(job: Job) {
    if let Ok(tx) = worker().lock() {
        let _ = tx.send(job);
    }
}

fn submit_and_wait(make: impl FnOnce(Sender<Result<(), String>>) -> Job) -> Result<(), String> {
    let (reply_tx, reply_rx) = channel();
    submit(make(reply_tx));
    match reply_rx.recv_timeout(REPLY_TIMEOUT) {
        Ok(result) => result,
        Err(_) => {
            let msg = "Discord is not responding. Try restarting Discord.".to_string();
            lock_shared().problem = Some(msg.clone());
            Err(msg)
        }
    }
}

struct Connection {
    pipe: Option<File>,
    nonce: u64,
}

fn run_worker(rx: Receiver<Job>) {
    let mut conn = Connection { pipe: None, nonce: 1 };
    while let Ok(first) = rx.recv() {
        // Coalesce: everything queued so far, keeping only the newest presence.
        let mut jobs = vec![first];
        while let Ok(more) = rx.try_recv() {
            jobs.push(more);
        }
        let last_presence = jobs.iter().rposition(|j| matches!(j, Job::Presence(_)));
        for (i, job) in jobs.into_iter().enumerate() {
            match job {
                Job::Connect(reply) => {
                    let result = ensure_connected(&mut conn);
                    if let Some(reply) = reply {
                        let _ = reply.send(result);
                    }
                }
                Job::Reconnect(reply) => {
                    close_pipe(&mut conn);
                    let _ = reply.send(ensure_connected(&mut conn));
                }
                Job::Disconnect => {
                    if conn.pipe.is_some() {
                        let _ = send_set_activity(&mut conn, None);
                    }
                    close_pipe(&mut conn);
                    let mut s = lock_shared();
                    s.connected = false;
                    s.user = None;
                }
                Job::Presence(activity) => {
                    if Some(i) != last_presence {
                        continue;
                    }
                    apply_presence(&mut conn, activity);
                }
            }
        }
    }
}

fn apply_presence(conn: &mut Connection, activity: Option<Value>) {
    if activity.is_none() {
        if conn.pipe.is_some() && send_set_activity(conn, None).is_err() {
            close_pipe(conn);
        }
        return;
    }
    if ensure_connected(conn).is_err() {
        return;
    }
    if send_set_activity(conn, activity.clone()).is_err() {
        // Discord restarted and replaced the pipe: reconnect once.
        close_pipe(conn);
        if ensure_connected(conn).is_ok() {
            let _ = send_set_activity(conn, activity);
        }
    }
}

fn write_frame(pipe: &mut File, opcode: u32, payload: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let mut header = [0u8; 8];
    header[..4].copy_from_slice(&opcode.to_le_bytes());
    header[4..8].copy_from_slice(&(bytes.len() as u32).to_le_bytes());
    pipe.write_all(&header).map_err(|e| e.to_string())?;
    pipe.write_all(&bytes).map_err(|e| e.to_string())?;
    pipe.flush().map_err(|e| e.to_string())?;
    Ok(())
}

fn read_frame(pipe: &mut File) -> Result<(u32, Value), String> {
    let mut header = [0u8; 8];
    pipe.read_exact(&mut header).map_err(|e| e.to_string())?;
    let opcode = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if len > 4 * 1024 * 1024 {
        return Err("Discord IPC frame too large".into());
    }
    let mut buf = vec![0u8; len];
    pipe.read_exact(&mut buf).map_err(|e| e.to_string())?;
    let val: Value = serde_json::from_slice(&buf).map_err(|e| e.to_string())?;
    Ok((opcode, val))
}

fn parse_ready_user(frame: &Value) -> DiscordUserInfo {
    if let Some(u) = frame.get("data").and_then(|d| d.get("user")) {
        let id = u
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("discord-ipc")
            .to_string();
        let username = u
            .get("username")
            .and_then(|v| v.as_str())
            .unwrap_or("discord")
            .to_string();
        let name = u
            .get("global_name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&username)
            .to_string();
        let avatar_url = u
            .get("avatar")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|av| format!("https://cdn.discordapp.com/avatars/{id}/{av}.png"));
        return DiscordUserInfo {
            id,
            name,
            username,
            avatar_url,
        };
    }
    DiscordUserInfo {
        id: "discord-ipc".into(),
        name: "Discord Desktop".into(),
        username: "discord".into(),
        avatar_url: None,
    }
}

fn open_and_handshake() -> Result<(File, DiscordUserInfo), String> {
    for i in 0..10 {
        let path = format!(r"\\.\pipe\discord-ipc-{i}");
        if let Ok(mut pipe) = OpenOptions::new().read(true).write(true).open(&path) {
            let hs = json!({
                "v": 1,
                "client_id": APPLICATION_ID
            });
            if write_frame(&mut pipe, OP_HANDSHAKE, &hs).is_ok() {
                if let Ok((_op, resp)) = read_frame(&mut pipe) {
                    let user = parse_ready_user(&resp);
                    return Ok((pipe, user));
                }
            }
        }
    }
    Err("Discord desktop app is not running. Open Discord and try again.".into())
}

fn ensure_connected(conn: &mut Connection) -> Result<(), String> {
    if conn.pipe.is_some() {
        return Ok(());
    }
    match open_and_handshake() {
        Ok((pipe, user)) => {
            conn.pipe = Some(pipe);
            let mut s = lock_shared();
            s.connected = true;
            s.user = Some(user);
            s.problem = None;
            Ok(())
        }
        Err(e) => {
            let mut s = lock_shared();
            s.connected = false;
            s.problem = Some(e.clone());
            Err(e)
        }
    }
}

fn close_pipe(conn: &mut Connection) {
    if let Some(mut pipe) = conn.pipe.take() {
        let _ = write_frame(&mut pipe, OP_CLOSE, &json!({}));
    }
    lock_shared().connected = false;
}

fn snapshot() -> DiscordState {
    let s = lock_shared();
    let connected = s.connected && s.user.is_some();
    DiscordState {
        available: true,
        connected,
        enabled: s.enabled,
        user: if connected { s.user.clone() } else { None },
        gateway: if connected && s.enabled {
            "ready".into()
        } else if s.problem.is_some() {
            "error".into()
        } else {
            "off".into()
        },
        problem: s.problem.clone(),
    }
}

fn resolve_vars(text: &str, track: &DiscordNowPlaying) -> String {
    text.replace("{song_name}", &track.title)
        .replace("{artist_name}", &track.artist)
        .replace("{album_name}", track.album.as_deref().unwrap_or(""))
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

fn build_activity(track: &DiscordNowPlaying, opts: &DiscordPresenceOptions) -> Value {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let rate = track
        .playback_rate
        .filter(|r| *r > 0.0)
        .unwrap_or(1.0);
    let watch_url = format!("https://music.youtube.com/watch?v={}", track.video_id);

    let act_type = match opts.activity_type.as_deref().unwrap_or("listening") {
        "playing" => 0,
        "watching" => 3,
        "competing" => 5,
        _ => 2,
    };

    let details = if (rate - 1.0).abs() > 0.01 {
        format!("{} [{:.2}x]", track.title, rate)
    } else {
        track.title.clone()
    };

    let mut activity = json!({
        "name": opts.activity_name.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(APP_NAME),
        "type": act_type,
        "status_display_type": if opts.use_details.unwrap_or(false) { 2 } else { 1 },
        "details": truncate_str(&details, 128),
        "details_url": watch_url,
        "state": truncate_str(&track.artist, 128),
    });

    if opts.show_elapsed.unwrap_or(true) {
        let start = now_secs - ((track.position_ms / 1000.0) / rate).round() as i64;
        let rem_ms = (track.duration_ms - track.position_ms).max(0.0);
        let end = now_secs + ((rem_ms / 1000.0) / rate).round() as i64;
        activity["timestamps"] = json!({
            "start": start,
            "end": end,
        });
    }

    if opts.show_artwork.unwrap_or(true) {
        if let Some(art) = track
            .artwork_url
            .as_deref()
            .filter(|u| u.starts_with("http"))
        {
            activity["assets"] = json!({
                "large_image": art,
                "large_text": truncate_str(track.album.as_deref().unwrap_or(APP_NAME), 128),
            });
        }
    }

    let show_buttons = opts.show_buttons.unwrap_or(true);
    let mut buttons = Vec::new();
    if show_buttons && opts.button1_visible.unwrap_or(true) {
        let label = opts
            .button1_text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_BUTTON_1);
        buttons.push(json!({
            "label": truncate_str(&resolve_vars(label, track), 32),
            "url": watch_url,
        }));
    }
    if show_buttons && opts.button2_visible.unwrap_or(true) {
        let label = opts
            .button2_text
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(DEFAULT_BUTTON_2);
        buttons.push(json!({
            "label": truncate_str(&resolve_vars(label, track), 32),
            "url": PROJECT_URL,
        }));
    }
    if !buttons.is_empty() {
        activity["buttons"] = Value::Array(buttons);
    }

    activity
}

/// Runs on the worker thread only. The response read is still blocking, but
/// only the worker waits on it; commands time out and move on.
fn send_set_activity(conn: &mut Connection, activity: Option<Value>) -> Result<(), String> {
    conn.nonce += 1;
    let frame = json!({
        "cmd": "SET_ACTIVITY",
        "args": {
            "pid": std::process::id(),
            "activity": activity,
        },
        "nonce": format!("ourtube-{}", conn.nonce),
    });

    let pipe = conn.pipe.as_mut().ok_or_else(|| "not connected".to_string())?;
    write_frame(pipe, OP_FRAME, &frame)?;
    let _ = read_frame(pipe)?;
    Ok(())
}

#[tauri::command]
pub async fn discord_state() -> DiscordState {
    let wants_connection = {
        let s = lock_shared();
        s.enabled && !s.manually_disconnected && !s.connected
    };
    if wants_connection {
        let _ = tauri::async_runtime::spawn_blocking(|| {
            submit_and_wait(|reply| Job::Connect(Some(reply)))
        })
        .await;
    }
    snapshot()
}

#[tauri::command]
pub async fn discord_connect() -> Result<DiscordState, String> {
    {
        let mut s = lock_shared();
        s.manually_disconnected = false;
        s.enabled = true;
    }
    tauri::async_runtime::spawn_blocking(|| submit_and_wait(Job::Reconnect))
        .await
        .map_err(|e| e.to_string())??;
    Ok(snapshot())
}

#[tauri::command]
pub async fn discord_disconnect() -> DiscordState {
    {
        let mut s = lock_shared();
        s.manually_disconnected = true;
        s.problem = None;
        s.connected = false;
        s.user = None;
    }
    submit(Job::Disconnect);
    snapshot()
}

#[tauri::command]
pub async fn discord_set_enabled(enabled: bool) -> DiscordState {
    let manual = {
        let mut s = lock_shared();
        s.enabled = enabled;
        s.manually_disconnected
    };
    if !enabled {
        submit(Job::Disconnect);
    } else if !manual {
        submit(Job::Connect(None));
    }
    snapshot()
}

/// Never blocks: the newest presence is handed to the worker, which coalesces
/// bursts (seeks, track skips) into one Discord frame.
#[tauri::command]
pub async fn discord_set_presence(payload: DiscordSetPresencePayload) -> DiscordState {
    let (enabled, manual) = {
        let s = lock_shared();
        (s.enabled, s.manually_disconnected)
    };
    if !enabled || manual {
        return snapshot();
    }
    let activity = match payload.track {
        Some(track) if !payload.options.incognito.unwrap_or(false) => {
            Some(build_activity(&track, &payload.options))
        }
        _ => None,
    };
    submit(Job::Presence(activity));
    snapshot()
}
