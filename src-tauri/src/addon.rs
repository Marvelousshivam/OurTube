//! Lossless extension / addon proxy.
//!
//! Provides non-CORS network requests to user-configured lossless music
//! extensions (such as ReZenOnance or any Universal Addon Manifest protocol provider).
//! Attaches the persistent device lease token (`X-Zombie-Tracker` and `__rz_tracker` cookie)
//! so personal gateway instances maintain a single device lease.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddonFetchPayload {
    pub url: String,
    pub zombie_tracker: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AddonFetchResponse {
    pub status: u16,
    pub ok: bool,
    pub data: serde_json::Value,
    pub headers: HashMap<String, String>,
}

#[tauri::command]
pub async fn addon_fetch(payload: AddonFetchPayload) -> Result<AddonFetchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || do_addon_fetch(payload))
        .await
        .map_err(|e| e.to_string())?
}

fn do_addon_fetch(payload: AddonFetchPayload) -> Result<AddonFetchResponse, String> {
    let parsed = url::Url::parse(&payload.url).map_err(|e| e.to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("addon_fetch: http/https only".into());
    }

    let client = crate::proxy::http_client();
    let mut req = client
        .get(parsed.as_str())
        .header("Accept", "application/json")
        .header("User-Agent", "BitChord-Addon/1.0 OurTube-Desktop/1.0")
        // Addons on serverless hosts can cold-start, and some resolve the
        // stream link through a debrid/CDN hop before answering.
        .timeout(Duration::from_secs(15));

    if let Some(tracker) = payload.zombie_tracker.as_deref().filter(|s| !s.is_empty()) {
        req = req
            .header("X-Zombie-Tracker", tracker)
            .header("Cookie", format!("__rz_tracker={tracker}"));
    }

    let res = req.send().map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let ok = (200..300).contains(&status);

    let mut headers = HashMap::new();
    for (k, v) in res.headers() {
        if let Ok(val) = v.to_str() {
            headers.insert(k.as_str().to_ascii_lowercase(), val.to_string());
        }
    }

    let text = res.text().map_err(|e| e.to_string())?;
    let data = serde_json::from_str(&text).unwrap_or(serde_json::Value::String(text));

    Ok(AddonFetchResponse {
        status,
        ok,
        data,
        headers,
    })
}

// ---- Stream link check ---------------------------------------------------------

/// Result of fetching the first bytes of a lossless stream link.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamProbe {
    /// The link answered with audio we can decode.
    pub ok: bool,
    /// Final HTTP status after redirects (0 = no answer).
    pub status: u16,
    /// Container found from the first bytes: flac, mp4, ogg, wav, mp3, or unknown.
    pub kind: String,
    /// Why the link was rejected, for logs and messages.
    pub reason: Option<String>,
}

/// Recognises the audio containers the player can decode from their first bytes.
fn sniff_audio(head: &[u8]) -> &'static str {
    if head.starts_with(b"fLaC") {
        "flac"
    } else if head.len() >= 8 && &head[4..8] == b"ftyp" {
        "mp4"
    } else if head.starts_with(b"OggS") {
        "ogg"
    } else if head.starts_with(b"RIFF") {
        "wav"
    } else if head.starts_with(b"ID3") || (head.len() >= 2 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0) {
        "mp3"
    } else {
        "unknown"
    }
}

/// Fetches the first 64 bytes of a stream link (following redirects) to see
/// whether it really serves audio. Addon links can be dead (expired, or the
/// file not ready on the host: HTTP 422 and friends) or point at an HTML or
/// JSON error page; finding that out here lets the player try the next match
/// or YouTube straight away, instead of showing "lossless" and then failing.
#[tauri::command]
pub async fn addon_probe_stream(url: String) -> StreamProbe {
    tauri::async_runtime::spawn_blocking(move || do_probe(&url))
        .await
        .unwrap_or(StreamProbe {
            ok: false,
            status: 0,
            kind: "unknown".into(),
            reason: Some("probe task failed".into()),
        })
}

fn do_probe(raw: &str) -> StreamProbe {
    let fail = |status: u16, reason: String| StreamProbe {
        ok: false,
        status,
        kind: "unknown".into(),
        reason: Some(reason),
    };
    let parsed = match url::Url::parse(raw) {
        Ok(u) if u.scheme() == "https" || u.scheme() == "http" => u,
        _ => return fail(0, "not an http(s) link".into()),
    };
    let res = crate::proxy::http_client()
        .get(parsed.as_str())
        .header("Range", "bytes=0-63")
        .header("Accept", "*/*")
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        )
        .timeout(Duration::from_secs(10))
        .send();
    let mut res = match res {
        Ok(r) => r,
        Err(e) => return fail(0, e.to_string()),
    };
    let status = res.status().as_u16();
    if !(200..300).contains(&status) {
        return fail(status, format!("HTTP {status}"));
    }
    // Read just the head; a server that ignores Range would otherwise send it all.
    let mut head = [0u8; 64];
    let mut got = 0;
    while got < head.len() {
        match std::io::Read::read(&mut res, &mut head[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(e) => return fail(status, e.to_string()),
        }
    }
    let kind = sniff_audio(&head[..got]);
    if kind == "unknown" {
        let preview: String = String::from_utf8_lossy(&head[..got.min(40)])
            .chars()
            .filter(|c| !c.is_control())
            .collect();
        return StreamProbe {
            ok: false,
            status,
            kind: kind.into(),
            reason: Some(format!("not audio (starts with \"{preview}\")")),
        };
    }
    StreamProbe {
        ok: true,
        status,
        kind: kind.into(),
        reason: None,
    }
}
