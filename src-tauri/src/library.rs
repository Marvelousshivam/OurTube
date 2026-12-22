//! The user's own music: scans the folders they pick, reads tags, and hands
//! songs and covers to the player by id. Nothing in those folders is changed.
//!
//! The index is kept in the app's data folder, so later starts only read tags
//! of files that are new or changed.

use lofty::config::ParseOptions;
use lofty::file::{AudioFile, FileType, TaggedFileExt};
use lofty::picture::PictureType;
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

/// What both engines (the webview and Symphonia) or at least one can play.
const EXTENSIONS: [&str; 8] = ["flac", "mp3", "m4a", "aac", "ogg", "opus", "wav", "oga"];
const COVER_FILES: [&str; 8] = [
    "cover.jpg", "folder.jpg", "front.jpg", "cover.png", "folder.png", "front.png", "cover.jpeg", "cover.webp",
];
const MAX_DEPTH: usize = 12;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Song {
    pub id: String,
    pub path: PathBuf,
    size: u64,
    modified: u64,
    /// When the file first appeared in the library (seconds).
    pub added: u64,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track: Option<u32>,
    pub disc: Option<u32>,
    pub year: Option<u32>,
    pub duration: f64,
    pub codec: String,
    pub sample_rate: Option<u32>,
    pub bit_depth: Option<u8>,
    pub bitrate: Option<u32>,
    pub has_cover: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Library {
    pub folders: Vec<PathBuf>,
    pub songs: Vec<Song>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    folders: Vec<FolderInfo>,
    songs: Vec<Song>,
}
#[derive(Serialize)]
struct FolderInfo {
    path: PathBuf,
    /// False when the folder can't be reached (an unplugged drive).
    available: bool,
}

struct State {
    library: Library,
    paths: HashMap<String, PathBuf>,
    store: Option<PathBuf>,
}

fn state() -> &'static Mutex<State> {
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(State { library: Library::default(), paths: HashMap::new(), store: None }))
}
fn lock() -> std::sync::MutexGuard<'static, State> {
    state().lock().unwrap_or_else(|e| e.into_inner())
}
/// One scan at a time; a second request waits for the first.
fn scan_lock() -> &'static Mutex<()> {
    static SCAN: OnceLock<Mutex<()>> = OnceLock::new();
    SCAN.get_or_init(|| Mutex::new(()))
}

pub fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_data_dir() else { return };
    let store = dir.join("library.json");
    let library = std::fs::read(&store)
        .ok()
        .and_then(|b| serde_json::from_slice::<Library>(&b).ok())
        .unwrap_or_default();
    let mut s = lock();
    s.store = Some(store);
    set_library(&mut s, library);
}

fn set_library(s: &mut State, library: Library) {
    s.paths = library.songs.iter().map(|x| (x.id.clone(), x.path.clone())).collect();
    s.library = library;
}

fn save(s: &State) {
    let Some(store) = &s.store else { return };
    if let Some(dir) = store.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    // Write beside it and swap, so a crash can't leave half an index.
    let temp = store.with_extension("json.tmp");
    if let Ok(json) = serde_json::to_vec(&s.library) {
        if std::fs::write(&temp, json).is_ok() {
            let _ = std::fs::rename(&temp, store);
        }
    }
}

fn snapshot() -> Snapshot {
    let library = lock().library.clone();
    Snapshot {
        folders: library
            .folders
            .into_iter()
            .map(|path| FolderInfo { available: path.is_dir(), path })
            .collect(),
        songs: library.songs,
    }
}

pub fn path_of(id: &str) -> Option<PathBuf> {
    lock().paths.get(id).cloned()
}

fn id_for(path: &Path) -> String {
    // Windows paths ignore case; keep one id however the folder was typed.
    let key = path.to_string_lossy().to_lowercase();
    hex::encode(&Sha1::digest(key.as_bytes())[..10])
}

fn extension(path: &Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

pub fn mime_of(path: &Path) -> &'static str {
    match extension(path).as_str() {
        "flac" => "audio/flac",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" => "audio/wav",
        _ => "audio/ogg",
    }
}

fn find_files(folder: &Path, depth: usize, seen: &mut HashSet<PathBuf>, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        let path = entry.path();
        // Links are skipped: they can loop, or point outside the chosen folder.
        if kind.is_symlink() || entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if kind.is_dir() {
            if depth < MAX_DEPTH {
                find_files(&path, depth + 1, seen, out);
            }
        } else if EXTENSIONS.contains(&extension(&path).as_str()) && seen.insert(path.clone()) {
            out.push(path);
        }
    }
}

fn clean(s: Option<impl AsRef<str>>) -> Option<String> {
    s.map(|v| v.as_ref().trim().trim_matches('\0').to_string()).filter(|v| !v.is_empty())
}

/// "03 - Artist - Title" or "Artist - Title" for files without tags.
fn from_file_name(path: &Path) -> (Option<String>, String) {
    let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let rest = stem.trim_start_matches(|c: char| c.is_ascii_digit());
    // "03 Tidal", "12. Tidal" and "12 - Tidal" start with a track number;
    // "99 Problems" and "7th Heaven" don't.
    let punctuated = rest.trim_start().starts_with(['.', '-', '_', ')']);
    let numbered = rest.len() < stem.len() && (punctuated || (stem.starts_with('0') && rest.starts_with(' ')));
    let name = if numbered { rest.trim_start_matches(['.', ' ', '-', '_', ')']) } else { stem.as_str() };
    let name = if name.is_empty() { stem.as_str() } else { name };
    match name.split_once(" - ") {
        Some((a, t)) if !a.trim().is_empty() && !t.trim().is_empty() => (Some(a.trim().into()), t.trim().into()),
        _ => (None, name.trim().into()),
    }
}

fn folder_cover(path: &Path) -> Option<PathBuf> {
    let dir = path.parent()?;
    COVER_FILES.iter().map(|n| dir.join(n)).find(|p| p.is_file())
}

/// Reads one file's tags. None when it isn't playable audio.
fn read_song(path: &Path, size: u64, modified: u64, added: u64) -> Option<Song> {
    let options = ParseOptions::new().read_cover_art(true);
    let file = Probe::open(path).ok()?.options(options).guess_file_type().ok()?.read().ok()?;
    let props = file.properties();
    let duration = props.duration().as_secs_f64();
    let codec = match file.file_type() {
        FileType::Flac => "FLAC",
        FileType::Mpeg => "MP3",
        FileType::Mp4 => {
            // Apple Lossless has a bit depth here and AAC doesn't; neither the
            // webview nor our decoder set plays it.
            if props.bit_depth().is_some_and(|b| b > 0) {
                return None;
            }
            "AAC"
        }
        FileType::Aac => "AAC",
        FileType::Vorbis => "Vorbis",
        FileType::Opus => "Opus",
        FileType::Wav => "WAV",
        _ => return None,
    };
    if duration <= 0.0 {
        return None;
    }
    let tag = file.primary_tag().or_else(|| file.first_tag());
    let (name_artist, name_title) = from_file_name(path);
    let text = |key: ItemKey| tag.and_then(|t| clean(t.get_string(&key)));
    let album_artist = text(ItemKey::AlbumArtist);
    Some(Song {
        id: id_for(path),
        path: path.to_path_buf(),
        size,
        modified,
        added,
        title: tag.and_then(|t| clean(t.title())).unwrap_or(name_title),
        artist: tag
            .and_then(|t| clean(t.artist()))
            .or_else(|| album_artist.clone())
            .or(name_artist)
            .unwrap_or_else(|| "Unknown artist".into()),
        album: tag.and_then(|t| clean(t.album())),
        album_artist,
        track: tag.and_then(|t| t.track()),
        disc: tag.and_then(|t| t.disk()),
        year: tag.and_then(|t| t.year()).filter(|y| *y > 0),
        duration,
        codec: codec.into(),
        sample_rate: props.sample_rate(),
        bit_depth: props.bit_depth(),
        bitrate: props.audio_bitrate(),
        has_cover: tag.is_some_and(|t| t.picture_count() > 0) || folder_cover(path).is_some(),
    })
}

/// Brings the index in line with the folders on disk.
fn scan(folders: &[PathBuf], known: Vec<Song>, mut progress: impl FnMut(usize, usize)) -> Vec<Song> {
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut offline: Vec<&PathBuf> = Vec::new();
    for folder in folders {
        if folder.is_dir() {
            find_files(folder, 0, &mut seen, &mut files);
        } else {
            offline.push(folder);
        }
    }
    let mut old: HashMap<PathBuf, Song> = known.into_iter().map(|s| (s.path.clone(), s)).collect();
    let now = std::time::SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let total = files.len();
    let mut songs = Vec::with_capacity(total);
    for (i, path) in files.into_iter().enumerate() {
        progress(i, total);
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_secs());
        let before = old.remove(&path);
        let added = before.as_ref().map_or(now, |s| s.added);
        match before {
            Some(s) if s.size == meta.len() && s.modified == modified => songs.push(s),
            _ => {
                // A damaged file must not stop the scan.
                let read = std::panic::catch_unwind(|| read_song(&path, meta.len(), modified, added));
                songs.extend(read.ok().flatten());
            }
        }
    }
    // Songs on a drive that isn't connected stay listed until it is back.
    songs.extend(old.into_values().filter(|s| offline.iter().any(|f| s.path.starts_with(f))));
    progress(total, total);
    songs
}

fn rescan(app: &AppHandle) {
    let _one = scan_lock().lock().unwrap_or_else(|e| e.into_inner());
    let library = lock().library.clone();
    let mut last = Instant::now() - Duration::from_secs(1);
    let songs = scan(&library.folders, library.songs, |done, total| {
        if done == total || last.elapsed() > Duration::from_millis(120) {
            last = Instant::now();
            let _ = app.emit("library-progress", (done, total));
        }
    });
    let mut s = lock();
    // Folders may have changed meanwhile; keep only songs still covered.
    let folders = s.library.folders.clone();
    let songs = songs.into_iter().filter(|x| folders.iter().any(|f| x.path.starts_with(f))).collect();
    set_library(&mut s, Library { folders, songs });
    save(&s);
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn library_get() -> Result<Snapshot, String> {
    blocking(snapshot).await
}

#[tauri::command]
pub async fn library_rescan(app: AppHandle) -> Result<Snapshot, String> {
    blocking(move || {
        rescan(&app);
        snapshot()
    })
    .await
}

fn pick_folder() -> Option<PathBuf> {
    #[cfg(windows)]
    return rfd::FileDialog::new().set_title("Choose a music folder").pick_folder();
    #[cfg(not(windows))]
    None
}

/// Opens the folder picker. None when the user cancels.
#[tauri::command]
pub async fn library_add_folder(app: AppHandle) -> Result<Option<Snapshot>, String> {
    blocking(move || {
        let picked = pick_folder()?;
        {
            let mut s = lock();
            let folders = &mut s.library.folders;
            if !folders.iter().any(|f| picked.starts_with(f)) {
                // The new folder replaces any it contains.
                folders.retain(|f| !f.starts_with(&picked));
                folders.push(picked);
            }
        }
        rescan(&app);
        Some(snapshot())
    })
    .await
}

/// Takes a folder out of the library. The files themselves are not touched.
#[tauri::command]
pub async fn library_remove_folder(path: PathBuf) -> Result<Snapshot, String> {
    blocking(move || {
        {
            let mut s = lock();
            let mut library = s.library.clone();
            library.folders.retain(|f| *f != path);
            let folders = library.folders.clone();
            library.songs.retain(|x| folders.iter().any(|f| x.path.starts_with(f)));
            set_library(&mut s, library);
            save(&s);
        }
        snapshot()
    })
    .await
}

// ---- Covers ------------------------------------------------------------------

/// A song's cover: the one inside the file, else an image beside it.
pub fn cover(id: &str) -> Option<(String, Vec<u8>)> {
    let path = path_of(id)?;
    let embedded = Probe::open(&path).ok().and_then(|p| p.guess_file_type().ok()).and_then(|p| p.read().ok()).and_then(|f| {
        let tag = f.primary_tag().filter(|t| t.picture_count() > 0).or_else(|| f.tags().iter().find(|t| t.picture_count() > 0))?;
        let picture = tag.get_picture_type(PictureType::CoverFront).or_else(|| tag.pictures().first())?;
        let mime = picture.mime_type().map_or("image/jpeg".to_string(), |m| m.to_string());
        Some((mime, picture.data().to_vec()))
    });
    embedded.or_else(|| {
        let file = folder_cover(&path)?;
        let mime = match extension(&file).as_str() {
            "png" => "image/png",
            "webp" => "image/webp",
            _ => "image/jpeg",
        };
        Some((mime.to_string(), std::fs::read(file).ok()?))
    })
}

/// Answers `ourart://localhost/<id>` (http://ourart.localhost/<id> on Windows).
pub fn art_response(path: &str) -> tauri::http::Response<Vec<u8>> {
    let builder = tauri::http::Response::builder().header("Access-Control-Allow-Origin", "*");
    let response = match cover(path.trim_matches('/')) {
        Some((mime, bytes)) => builder
            .header("Content-Type", mime)
            .header("Cache-Control", "max-age=86400")
            .body(bytes),
        None => builder.status(404).body(Vec::new()),
    };
    response.unwrap_or_default()
}

/// Windows fetches the media flyout's cover itself and can't use our webview
/// address, so point it at the stream server instead.
pub fn art_url_for_windows(url: &str) -> String {
    match url.strip_prefix("http://ourart.localhost/") {
        Some(id) => format!("http://127.0.0.1:{}/art?id={id}", crate::stream::stream_port()),
        None => url.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_without_tags() {
        let name = |s: &str| from_file_name(Path::new(s));
        assert_eq!(name("a/03 - Kaia - Tidal.mp3"), (Some("Kaia".into()), "Tidal".into()));
        assert_eq!(name("a/12. Tidal.flac"), (None, "Tidal".into()));
        assert_eq!(name("a/99 Problems.mp3"), (None, "99 Problems".into()));
        assert_eq!(name("a/04 Tidal.mp3"), (None, "Tidal".into()));
        assert_eq!(name("a/1999.mp3"), (None, "1999".into()));
        assert_eq!(name("a/7th Heaven.mp3"), (None, "7th Heaven".into()));
    }

    #[test]
    fn scans_reads_and_keeps_real_files() {
        let Ok(dir) = std::env::var("OURTUBE_TEST_MUSIC") else { return };
        let _alone = scan_lock().lock();
        let folders = vec![PathBuf::from(&dir)];
        let first = scan(&folders, vec![], |_, _| {});
        for s in &first {
            println!("{:?} | {} | {} | {:?} | {} {:?} {:?} {:.1}s cover={}", s.path.file_name().unwrap(), s.title, s.artist, s.album, s.codec, s.sample_rate, s.bit_depth, s.duration, s.has_cover);
        }
        assert!(first.len() >= 5);
        // Unchanged files are reused, including when they were added.
        let mut aged = first.clone();
        aged.iter_mut().for_each(|s| s.added = 5);
        assert!(scan(&folders, aged, |_, _| {}).iter().all(|s| s.added == 5));
        // An unplugged drive keeps its songs.
        let gone = vec![PathBuf::from("/nowhere")];
        let mut moved = first.clone();
        moved.iter_mut().for_each(|s| s.path = Path::new("/nowhere").join(s.path.file_name().unwrap()));
        assert_eq!(scan(&gone, moved, |_, _| {}).len(), first.len());
        // Removed folders' songs go.
        assert!(scan(&[], first.clone(), |_, _| {}).is_empty());
        set_library(&mut lock(), Library { folders, songs: first.clone() });
        for s in first.iter().filter(|s| s.has_cover) {
            assert!(cover(&s.id).is_some_and(|(m, b)| m.starts_with("image/") && b.len() > 100), "{}", s.title);
        }
    }

    #[test]
    fn serves_ranges_of_a_library_file() {
        let _alone = scan_lock().lock();
        let path = std::env::temp_dir().join("ourtube-range-test.mp3");
        std::fs::write(&path, (0..=255u8).collect::<Vec<_>>()).unwrap();
        let id = "rangetest".to_string();
        lock().paths.insert(id.clone(), path);
        crate::stream::start();
        let base = format!("http://127.0.0.1:{}/file?id=", crate::stream::stream_port());
        let client = reqwest::blocking::Client::builder().no_proxy().build().unwrap();
        let r = client.get(format!("{base}{id}")).header("Range", "bytes=10-19").send().unwrap();
        assert_eq!((r.status().as_u16(), r.headers()["content-range"].to_str().unwrap().to_string()), (206, "bytes 10-19/256".into()));
        assert_eq!(r.bytes().unwrap().to_vec(), (10..=19u8).collect::<Vec<_>>());
        assert_eq!(client.get(format!("{base}{id}")).send().unwrap().bytes().unwrap().len(), 256);
        assert_eq!(client.get(format!("{base}{id}")).header("Range", "bytes=900-").send().unwrap().status().as_u16(), 416);
        assert_eq!(client.get(format!("{base}../../etc/passwd")).send().unwrap().status().as_u16(), 404);
    }
}
