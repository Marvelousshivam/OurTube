//! HTTP for scrobbling (Last.fm and ListenBrainz) from the desktop app.
//!
//! The webview's own fetch is subject to CORS; this sends the request from
//! Rust instead. Only the two scrobbling APIs are reachable, only GET and
//! POST, and only the headers the scrobblers need.

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;

const ALLOWED: [(&str, &str); 2] = [
    ("ws.audioscrobbler.com", "/2.0/"),
    ("api.listenbrainz.org", "/1/"),
];
const ALLOWED_HEADERS: [&str; 2] = ["authorization", "content-type"];
const USER_AGENT: &str = concat!("OurTube/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrobbleRequest {
    pub url: String,
    pub method: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ScrobbleResponse {
    pub status: u16,
    pub body: String,
}

fn allowed_url(raw: &str) -> Option<url::Url> {
    let url = url::Url::parse(raw).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?;
    ALLOWED
        .iter()
        .any(|(h, prefix)| *h == host && url.path().starts_with(prefix))
        .then_some(url)
}

fn client() -> &'static reqwest::blocking::Client {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .expect("scrobble http client")
    })
}

#[tauri::command]
pub async fn scrobble_http(request: ScrobbleRequest) -> Result<ScrobbleResponse, String> {
    tauri::async_runtime::spawn_blocking(move || send(request))
        .await
        .map_err(|e| e.to_string())?
}

fn send(request: ScrobbleRequest) -> Result<ScrobbleResponse, String> {
    let url = allowed_url(&request.url).ok_or_else(|| format!("Disallowed scrobble URL: {}", request.url))?;
    let mut req = match request.method.to_ascii_uppercase().as_str() {
        "GET" => client().get(url),
        "POST" => client().post(url),
        other => return Err(format!("Unsupported method {other}")),
    };
    req = req.header("User-Agent", USER_AGENT);
    for (k, v) in request.headers {
        let lower = k.trim().to_ascii_lowercase();
        if ALLOWED_HEADERS.contains(&lower.as_str()) {
            req = req.header(lower, v);
        }
    }
    if let Some(body) = request.body {
        req = req.body(body);
    }
    let res = req.send().map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let body = res.text().unwrap_or_default();
    Ok(ScrobbleResponse { status, body })
}

#[cfg(test)]
mod tests {
    use super::allowed_url;

    #[test]
    fn only_scrobble_apis_are_allowed() {
        assert!(allowed_url("https://ws.audioscrobbler.com/2.0/").is_some());
        assert!(allowed_url("https://api.listenbrainz.org/1/submit-listens").is_some());
        assert!(allowed_url("http://ws.audioscrobbler.com/2.0/").is_none());
        assert!(allowed_url("https://api.listenbrainz.org/admin").is_none());
        assert!(allowed_url("https://example.com/2.0/").is_none());
        assert!(allowed_url("https://ws.audioscrobbler.com.evil.com/2.0/").is_none());
    }
}
