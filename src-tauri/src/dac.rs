//! Native DAC Bit-Perfect audio engine using WASAPI Exclusive Mode + Symphonia.
//!
//! Provides bit-perfect, unresampled audio playback directly to Windows hardware
//! DAC endpoints (USB DACs, internal DACs, PCIe sound cards).
//! Bypasses Windows Audio Engine mixer and resampler, locking the DAC to the
//! track's exact native sample rate (44.1 - 192 kHz) and bit depth (16 / 24 / 32-bit).

#![allow(unused_imports)]

use serde::Serialize;
use std::io::{Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

use symphonia::core::io::MediaSource;

use crate::pcm::{self, OpenTrack, OutFormat, PcmQueue, Renderer, SeekResult};

use wasapi::{
    AudioClient, Direction, SampleType, StreamMode, WaveFormat,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DacDeviceInfo {
    pub device_name: String,
    pub shared_sample_rate: u32,
    pub shared_bits: u16,
    pub exclusive_supported: bool,
    pub supported_rates: Vec<u32>,
    pub supported_bit_depths: Vec<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DacState {
    pub session_id: u64,
    pub playing: bool,
    pub paused: bool,
    pub stopped: bool,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub sample_rate: u32,
    pub bit_depth: u16,
    pub channels: u16,
    pub mode: String,
    pub device_name: String,
    /// The equalizer is changing the sound (so it isn't bit-perfect).
    pub dsp: bool,
    pub ended: bool,
    pub error: Option<String>,
}

impl Default for DacState {
    fn default() -> Self {
        Self {
            session_id: 0,
            playing: false,
            paused: false,
            stopped: true,
            position_sec: 0.0,
            duration_sec: 0.0,
            sample_rate: 44100,
            bit_depth: 16,
            channels: 2,
            mode: "Standard Shared Mixer".into(),
            device_name: "Default Audio Device".into(),
            dsp: false,
            ended: false,
            error: None,
        }
    }
}

enum DacCommand {
    Pause,
    Resume,
    Seek(f64),
    /// The queued next track is no longer wanted.
    DropNext,
    Stop,
}

static COMMAND_TX: OnceLock<Mutex<Option<Sender<DacCommand>>>> = OnceLock::new();
static CURRENT_STATE: OnceLock<Mutex<DacState>> = OnceLock::new();
static SESSION_COUNTER: AtomicU64 = AtomicU64::new(0);
static ACTIVE_SESSION: AtomicU64 = AtomicU64::new(0);

fn is_session_active(session_id: u64) -> bool {
    session_id != 0 && ACTIVE_SESSION.load(Ordering::SeqCst) == session_id
}

// ---- Volume ------------------------------------------------------------------

/// Linear gain 0.0-1.0 as f32 bits. 1.0 leaves samples untouched (bit-perfect).
static VOLUME_BITS: AtomicU32 = AtomicU32::new(0x3F80_0000); // 1.0f32

fn volume() -> f32 {
    f32::from_bits(VOLUME_BITS.load(Ordering::Relaxed))
}

/// Sets the DAC engine's software volume (0.0-1.0). Applied just before the
/// device, so it takes effect within one device buffer. At 1.0 the stream is untouched.
#[tauri::command]
pub fn dac_set_volume(volume: f64) {
    let v = if volume.is_finite() { volume.clamp(0.0, 1.0) } else { 1.0 } as f32;
    VOLUME_BITS.store(v.to_bits(), Ordering::Relaxed);
}

// ---- Progressive download source ----------------------------------------------

/// Bytes downloaded so far, shared between the downloader thread and the decoder.
struct Progress {
    data: Vec<u8>,
    total: Option<u64>,
    done: bool,
    error: Option<String>,
}

struct SharedDownload {
    state: Mutex<Progress>,
    ready: Condvar,
}

const MAX_RECONNECTS: u32 = 5;

fn stream_request(url: &str) -> reqwest::blocking::RequestBuilder {
    crate::proxy::http_client()
        .get(url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")
        .header("Accept", "*/*")
        // The body is read for the whole track by the progressive source.
        .timeout(Duration::from_secs(6 * 60 * 60))
}

/// The rest of a file from byte `from`. None unless the server really
/// continues there (a full reply would repeat the start of the song).
fn resume_download(url: &str, from: usize) -> Option<reqwest::blocking::Response> {
    let resp = stream_request(url)
        .header("Range", format!("bytes={from}-"))
        .send()
        .ok()?;
    let continues = resp.status().as_u16() == 206
        && resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with(&format!("bytes {from}-")));
    continues.then_some(resp)
}

/// Lets Symphonia start decoding as soon as the first bytes arrive instead of
/// after the whole file is in memory. Reads past what has been downloaded wait
/// for the downloader; the session check keeps a stopped track from waiting.
struct ProgressiveSource {
    shared: Arc<SharedDownload>,
    pos: u64,
    session_id: u64,
}

impl ProgressiveSource {
    fn start(
        mut resp: reqwest::blocking::Response,
        url: String,
        session_id: u64,
    ) -> Self {
        let total = resp.content_length();
        let shared = Arc::new(SharedDownload {
            state: Mutex::new(Progress {
                data: Vec::with_capacity(
                    total
                        .and_then(|l| usize::try_from(l).ok())
                        .unwrap_or(4 * 1024 * 1024)
                        .min(256 * 1024 * 1024),
                ),
                total,
                done: false,
                error: None,
            }),
            ready: Condvar::new(),
        });
        let writer = Arc::clone(&shared);
        std::thread::spawn(move || {
            let mut chunk = vec![0u8; 128 * 1024];
            let mut retries = 0;
            loop {
                if !is_session_active(session_id) {
                    break;
                }
                let step = resp.read(&mut chunk);
                match &step {
                    Ok(n) if *n > 0 => retries = 0,
                    // The connection dropped mid-song: pick up where it left off.
                    Err(_) if retries < MAX_RECONNECTS => {
                        retries += 1;
                        std::thread::sleep(Duration::from_millis(400 * retries as u64));
                        let have = writer.state.lock().unwrap_or_else(|p| p.into_inner()).data.len();
                        if let Some(again) = resume_download(&url, have) {
                            resp = again;
                        }
                        continue;
                    }
                    _ => {}
                }
                let mut st = writer.state.lock().unwrap_or_else(|p| p.into_inner());
                match step {
                    Ok(0) => {
                        st.done = true;
                        if st.total.is_none() {
                            st.total = Some(st.data.len() as u64);
                        }
                    }
                    Ok(n) => st.data.extend_from_slice(&chunk[..n]),
                    Err(e) => {
                        st.done = true;
                        st.error = Some(e.to_string());
                    }
                }
                let finished = st.done;
                drop(st);
                writer.ready.notify_all();
                if finished {
                    break;
                }
            }
            let mut st = writer.state.lock().unwrap_or_else(|p| p.into_inner());
            st.done = true;
            drop(st);
            writer.ready.notify_all();
        });
        Self {
            shared,
            pos: 0,
            session_id,
        }
    }

    /// Must not be `ErrorKind::Interrupted`: readers (std `read_exact`,
    /// Symphonia's stream) retry Interrupted forever, which kept a stopped
    /// track's thread spinning and holding the exclusive audio device, so the
    /// next track could not open it.
    fn cancelled() -> std::io::Error {
        std::io::Error::new(std::io::ErrorKind::ConnectionAborted, "DAC session stopped")
    }
}

impl Read for ProgressiveSource {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut st = self.shared.state.lock().unwrap_or_else(|p| p.into_inner());
        loop {
            let have = st.data.len() as u64;
            if self.pos < have {
                let start = self.pos as usize;
                let n = buf.len().min(st.data.len() - start);
                buf[..n].copy_from_slice(&st.data[start..start + n]);
                self.pos += n as u64;
                return Ok(n);
            }
            if st.done {
                return match &st.error {
                    Some(e) => Err(std::io::Error::new(std::io::ErrorKind::Other, e.clone())),
                    None => Ok(0),
                };
            }
            if !is_session_active(self.session_id) {
                return Err(Self::cancelled());
            }
            st = self
                .shared
                .ready
                .wait_timeout(st, Duration::from_millis(100))
                .map(|(g, _)| g)
                .unwrap_or_else(|p| p.into_inner().0);
        }
    }
}

impl Seek for ProgressiveSource {
    fn seek(&mut self, from: SeekFrom) -> std::io::Result<u64> {
        let target = match from {
            SeekFrom::Start(p) => p as i128,
            SeekFrom::Current(d) => self.pos as i128 + d as i128,
            SeekFrom::End(d) => {
                // Without a Content-Length the end is only known once the
                // download has finished (e.g. MP4 with its index at the end).
                let mut st = self.shared.state.lock().unwrap_or_else(|p| p.into_inner());
                while st.total.is_none() && !st.done {
                    if !is_session_active(self.session_id) {
                        return Err(Self::cancelled());
                    }
                    st = self
                        .shared
                        .ready
                        .wait_timeout(st, Duration::from_millis(100))
                        .map(|(g, _)| g)
                        .unwrap_or_else(|p| p.into_inner().0);
                }
                let end = st.total.unwrap_or(st.data.len() as u64);
                end as i128 + d as i128
            }
        };
        if target < 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "seek before start",
            ));
        }
        self.pos = target as u64;
        Ok(self.pos)
    }
}

impl MediaSource for ProgressiveSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        self.shared
            .state
            .lock()
            .map(|st| st.total)
            .unwrap_or(None)
    }
}

fn command_tx() -> &'static Mutex<Option<Sender<DacCommand>>> {
    COMMAND_TX.get_or_init(|| Mutex::new(None))
}

fn current_state() -> &'static Mutex<DacState> {
    CURRENT_STATE.get_or_init(|| Mutex::new(DacState::default()))
}

#[tauri::command]
pub fn dac_probe_device() -> Result<DacDeviceInfo, String> {
    let _ = wasapi::initialize_mta();
    let enumerator = wasapi::DeviceEnumerator::new().map_err(|e| e.to_string())?;
    let device = enumerator
        .get_default_device(Direction::Render)
        .map_err(|e| e.to_string())?;
    let device_name = device
        .get_friendlyname()
        .unwrap_or_else(|_| "Default Audio Device".to_string());

    let (shared_sample_rate, shared_bits) = match device.get_device_format() {
        Ok(fmt) => (fmt.get_samplespersec(), fmt.get_validbitspersample()),
        Err(_) => (48000, 24),
    };

    let client = device.get_iaudioclient().map_err(|e| e.to_string())?;

    let test_rates = [44100u32, 48000, 88200, 96000, 176400, 192000];
    let mut supported_rates = Vec::new();
    let mut supported_bit_depths = Vec::new();

    for &rate in &test_rates {
        // Try candidate formats at this rate
        let c24 = WaveFormat::new(32, 24, SampleType::Int, rate as usize, 2, None);
        let c16 = WaveFormat::new(16, 16, SampleType::Int, rate as usize, 2, None);
        if client.is_supported_exclusive_with_quirks(&c24).is_ok()
            || client.is_supported_exclusive_with_quirks(&c16).is_ok()
        {
            supported_rates.push(rate);
        }
    }

    // Check bit depths at standard 48 kHz
    let f16 = WaveFormat::new(16, 16, SampleType::Int, 48000, 2, None);
    if client.is_supported_exclusive_with_quirks(&f16).is_ok() {
        supported_bit_depths.push(16);
    }
    let f24_32 = WaveFormat::new(32, 24, SampleType::Int, 48000, 2, None);
    let f24_packed = WaveFormat::new(24, 24, SampleType::Int, 48000, 2, None);
    if client.is_supported_exclusive_with_quirks(&f24_32).is_ok()
        || client.is_supported_exclusive_with_quirks(&f24_packed).is_ok()
    {
        supported_bit_depths.push(24);
    }
    let f32 = WaveFormat::new(32, 32, SampleType::Int, 48000, 2, None);
    if client.is_supported_exclusive_with_quirks(&f32).is_ok() {
        supported_bit_depths.push(32);
    }

    let exclusive_supported = !supported_rates.is_empty();

    Ok(DacDeviceInfo {
        device_name,
        shared_sample_rate,
        shared_bits,
        exclusive_supported,
        supported_rates,
        supported_bit_depths,
    })
}

#[tauri::command]
pub fn dac_state() -> DacState {
    current_state()
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn dac_pause() -> Result<(), String> {
    if let Ok(guard) = command_tx().lock() {
        if let Some(tx) = guard.as_ref() {
            let _ = tx.send(DacCommand::Pause);
            if let Ok(mut state) = current_state().lock() {
                state.paused = true;
                state.playing = false;
            }
            return Ok(());
        }
    }
    Err("DAC playback not active".into())
}

#[tauri::command]
pub fn dac_resume() -> Result<(), String> {
    if let Ok(guard) = command_tx().lock() {
        if let Some(tx) = guard.as_ref() {
            let _ = tx.send(DacCommand::Resume);
            if let Ok(mut state) = current_state().lock() {
                state.paused = false;
                state.playing = true;
            }
            return Ok(());
        }
    }
    Err("DAC playback not active".into())
}

#[tauri::command]
pub fn dac_seek(position_sec: f64) -> Result<(), String> {
    if let Ok(guard) = command_tx().lock() {
        if let Some(tx) = guard.as_ref() {
            let _ = tx.send(DacCommand::Seek(position_sec));
            return Ok(());
        }
    }
    Err("DAC playback not active".into())
}

// ---- Output device -----------------------------------------------------------

/// The endpoint chosen in the app (None = follow the Windows default).
static OUTPUT_DEVICE: Mutex<Option<String>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// Active playback devices. Runs on its own thread: COM is set up there as
/// multithreaded, which the app's main (UI) thread can't be.
#[tauri::command]
pub fn audio_output_devices() -> Result<Vec<OutputDevice>, String> {
    std::thread::spawn(|| -> Result<Vec<OutputDevice>, String> {
        let _ = wasapi::initialize_mta();
        let result = (|| {
            let enumerator = wasapi::DeviceEnumerator::new().map_err(|e| e.to_string())?;
            let default_id = enumerator
                .get_default_device(Direction::Render)
                .ok()
                .and_then(|d| d.get_id().ok());
            let collection = enumerator
                .get_device_collection(Direction::Render)
                .map_err(|e| e.to_string())?;
            let count = collection.get_nbr_devices().map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for i in 0..count {
                let Ok(device) = collection.get_device_at_index(i) else { continue };
                let Ok(id) = device.get_id() else { continue };
                let name = device.get_friendlyname().unwrap_or_else(|_| "Audio device".into());
                out.push(OutputDevice {
                    is_default: default_id.as_deref() == Some(id.as_str()),
                    id,
                    name,
                });
            }
            Ok(out)
        })();
        wasapi::deinitialize();
        result
    })
    .join()
    .map_err(|_| "device listing failed".to_string())?
}

/// Picks the device the native engine plays to (None = the Windows default).
/// Takes effect from the next track (or the next dac_play).
#[tauri::command]
pub fn dac_set_output_device(device_id: Option<String>) {
    if let Ok(mut g) = OUTPUT_DEVICE.lock() {
        *g = device_id.filter(|id| !id.is_empty());
    }
}

// ---- Gapless: the next track, opened ahead of time ---------------------------

/// (session, url, opened track once ready)
static NEXT_TRACK: Mutex<Option<(u64, String, Option<OpenTrack>)>> = Mutex::new(None);

/// Opens `url` in the background so the engine can carry straight on into it
/// when the current track ends (gapless). Only used when the next track has
/// the same sample rate and channel count; otherwise the web side starts it
/// normally.
#[tauri::command]
pub fn dac_queue_next(url: String) -> Result<(), String> {
    let session_id = ACTIVE_SESSION.load(Ordering::SeqCst);
    if session_id == 0 {
        return Err("nothing playing".into());
    }
    if let Ok(mut g) = NEXT_TRACK.lock() {
        if matches!(&*g, Some((s, u, _)) if *s == session_id && *u == url) {
            return Ok(());
        }
        *g = Some((session_id, url.clone(), None));
    }
    std::thread::spawn(move || {
        let opened = open_track(&url, session_id);
        if let Ok(mut g) = NEXT_TRACK.lock() {
            match (&mut *g, opened) {
                (Some((s, u, slot)), Ok(track)) if *s == session_id && *u == url => *slot = Some(track),
                (Some((s, u, _)), Err(_)) if *s == session_id && *u == url => *g = None,
                _ => {}
            }
        }
    });
    Ok(())
}

/// Forgets the queued next track (the queue changed).
#[tauri::command]
pub fn dac_clear_next() {
    if let Ok(mut g) = NEXT_TRACK.lock() {
        *g = None;
    }
    if let Ok(guard) = command_tx().lock() {
        if let Some(tx) = guard.as_ref() {
            let _ = tx.send(DacCommand::DropNext);
        }
    }
}

fn take_next_track(session_id: u64) -> Option<OpenTrack> {
    let mut g = NEXT_TRACK.lock().ok()?;
    match &mut *g {
        Some((s, _, slot)) if *s == session_id && slot.is_some() => {
            let track = slot.take();
            *g = None;
            track
        }
        _ => None,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Advanced {
    session_id: u64,
    url: String,
    duration_sec: f64,
}

/// Fetches, probes and opens a decoder for `url`. The download keeps going in
/// the background for as long as `session_id` is active.
fn open_track(url: &str, session_id: u64) -> Result<OpenTrack, String> {
    let resp = stream_request(url).send().map_err(|e| format!("Fetch error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP error {}", resp.status()));
    }
    // Decode while downloading: Symphonia reads from the progressive
    // source, which waits only for the bytes it actually needs.
    let source = ProgressiveSource::start(resp, url.to_string(), session_id);
    OpenTrack::open(url, Box::new(source))
}

#[tauri::command]
pub fn dac_stop() -> Result<(), String> {
    ACTIVE_SESSION.store(0, Ordering::SeqCst);
    dac_clear_next();
    if let Ok(mut guard) = command_tx().lock() {
        if let Some(tx) = guard.take() {
            let _ = tx.send(DacCommand::Stop);
        }
    }
    if let Ok(mut state) = current_state().lock() {
        state.playing = false;
        state.paused = false;
        state.stopped = true;
    }
    Ok(())
}

#[tauri::command]
pub fn dac_play(
    app: tauri::AppHandle,
    url: String,
    exclusive: bool,
    start_paused: Option<bool>,
) -> Result<u64, String> {
    // Invalidate any previous session immediately before spawning
    let _ = dac_stop();

    let session_id = SESSION_COUNTER.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = channel::<DacCommand>();
    if let Ok(mut guard) = command_tx().lock() {
        *guard = Some(tx);
    }

    ACTIVE_SESSION.store(session_id, Ordering::SeqCst);
    let initial_paused = start_paused.unwrap_or(false);

    std::thread::spawn(move || {
        run_dac_playback(app, session_id, url, exclusive, initial_paused, rx);
    });

    Ok(session_id)
}

fn emit_state(app: &tauri::AppHandle, state: &DacState) {
    if !is_session_active(state.session_id) && !state.stopped && state.error.is_none() {
        return;
    }
    if let Ok(mut cur) = current_state().lock() {
        *cur = state.clone();
    }
    let _ = app.emit("dac-state", state);
}

/// Shared-mode buffer: 100 ms, in 100 ns units.
const SHARED_BUFFER_HNS: i64 = 1_000_000;
/// How long a finished song keeps the device, so "repeat one" can rewind it.
const AFTER_END: Duration = Duration::from_secs(3);

/// Serialises device ownership between DAC sessions (see run_dac_playback).
static DEVICE_GATE: Mutex<()> = Mutex::new(());

/// Waits up to 3 s for the previous session to release the device.
/// - `None`: this session was stopped while waiting; give up.
/// - `Some(Some(guard))`: the device is ours.
/// - `Some(None)`: the old session is stuck; try to open the device anyway
///   rather than never playing.
fn acquire_device_gate(
    session_id: u64,
) -> Option<Option<std::sync::MutexGuard<'static, ()>>> {
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match DEVICE_GATE.try_lock() {
            Ok(guard) => return Some(Some(guard)),
            Err(std::sync::TryLockError::Poisoned(p)) => return Some(Some(p.into_inner())),
            Err(std::sync::TryLockError::WouldBlock) => {}
        }
        if !is_session_active(session_id) {
            return None;
        }
        if Instant::now() >= deadline {
            return Some(None);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Reports a lost or unresponsive output device. The web side treats `error`
/// as "fall back to the standard <audio> element at the current position".
fn fail_device(app: &tauri::AppHandle, state: &mut DacState, message: &str) {
    state.error = Some(message.to_string());
    state.playing = false;
    state.stopped = true;
    emit_state(app, state);
}

fn run_dac_playback(
    app: tauri::AppHandle,
    session_id: u64,
    url: String,
    exclusive: bool,
    initial_paused: bool,
    rx: Receiver<DacCommand>,
) {
    let mut is_paused = initial_paused;
    let mut state = DacState {
        session_id,
        playing: !is_paused,
        paused: is_paused,
        stopped: false,
        position_sec: 0.0,
        duration_sec: 0.0,
        // 0 = not known yet: the format is reported once the stream has been
        // probed and the device opened, so the UI never shows a guessed
        // "16-bit / 44.1 kHz bit-perfect" badge for a stream that then fails.
        sample_rate: 0,
        bit_depth: 0,
        channels: 2,
        mode: "Opening".into(),
        device_name: "Default Audio Device".into(),
        dsp: false,
        ended: false,
        error: None,
    };
    emit_state(&app, &state);

    if !is_session_active(session_id) {
        return;
    }

    // Initialize COM with RAII guard so every return path cleans up safely
    struct ComGuard;
    impl Drop for ComGuard {
        fn drop(&mut self) {
            wasapi::deinitialize();
        }
    }
    let _ = wasapi::initialize_mta();
    let _com_guard = ComGuard;

    // 1. Open the stream and probe it (bytes keep arriving in the background).
    let opened = match open_track(&url, session_id) {
        Ok(t) => t,
        Err(e) => {
            if is_session_active(session_id) {
                state.error = Some(e);
                state.playing = false;
                state.stopped = true;
                emit_state(&app, &state);
            }
            return;
        }
    };
    if !is_session_active(session_id) {
        return;
    }
    let sample_rate = opened.sample_rate;
    let channels = opened.channels;
    let bit_depth = opened.bit_depth;
    let duration_sec = opened.duration_sec;

    state.sample_rate = sample_rate;
    state.channels = channels;
    state.bit_depth = bit_depth;
    state.duration_sec = duration_sec;

    // 3. Setup WASAPI Endpoint
    // Wait for the previous track's thread to let go of the device first:
    // in exclusive mode a device can only be open once, and opening it while
    // the old session is still winding down fails for both exclusive and
    // shared mode. The guard lives until this function returns, after the
    // audio client below has been dropped.
    let Some(_device_guard) = acquire_device_gate(session_id) else {
        return;
    };
    let enumerator = match wasapi::DeviceEnumerator::new() {
        Ok(e) => e,
        Err(e) => {
            state.error = Some(format!("WASAPI Enumerator error: {e}"));
            state.playing = false;
            state.stopped = true;
            emit_state(&app, &state);
            return;
        }
    };

    // The device picked in the app, else (or if it's gone) the Windows default.
    let wanted = OUTPUT_DEVICE.lock().ok().and_then(|g| g.clone());
    let chosen = wanted.as_deref().and_then(|id| enumerator.get_device(id).ok());
    let device = match chosen.map(Ok).unwrap_or_else(|| enumerator.get_default_device(Direction::Render)) {
        Ok(d) => d,
        Err(e) => {
            state.error = Some(format!("WASAPI Device error: {e}"));
            state.playing = false;
            state.stopped = true;
            emit_state(&app, &state);
            return;
        }
    };

    state.device_name = device
        .get_friendlyname()
        .unwrap_or_else(|_| "Default Audio Device".to_string());

    let mut audio_client = match device.get_iaudioclient() {
        Ok(c) => c,
        Err(e) => {
            state.error = Some(format!("AudioClient activate error: {e}"));
            state.playing = false;
            state.stopped = true;
            emit_state(&app, &state);
            return;
        }
    };

    // Format negotiation:
    // If exclusive mode requested, negotiate exact hardware rate + bit depth
    let mut actual_exclusive = false;
    let mut selected_format: Option<WaveFormat> = None;

    if exclusive {
        let candidates = if bit_depth >= 24 {
            vec![
                WaveFormat::new(32, 24, SampleType::Int, sample_rate as usize, channels as usize, None),
                WaveFormat::new(24, 24, SampleType::Int, sample_rate as usize, channels as usize, None),
                WaveFormat::new(32, 32, SampleType::Int, sample_rate as usize, channels as usize, None),
                WaveFormat::new(16, 16, SampleType::Int, sample_rate as usize, channels as usize, None),
            ]
        } else {
            vec![
                WaveFormat::new(16, 16, SampleType::Int, sample_rate as usize, channels as usize, None),
                WaveFormat::new(32, 24, SampleType::Int, sample_rate as usize, channels as usize, None),
                WaveFormat::new(32, 32, SampleType::Int, sample_rate as usize, channels as usize, None),
            ]
        };

        for candidate in candidates {
            if let Ok(accepted) = audio_client.is_supported_exclusive_with_quirks(&candidate) {
                selected_format = Some(accepted);
                actual_exclusive = true;
                break;
            }
        }
    }

    // Exclusive mode, with the roomiest buffer the driver takes. The engine used
    // to ask for about 4.5 ms, which any busy moment on the PC could miss (heard
    // as crackling); nobody notices 30 ms in a music player.
    let mut opened_format: Option<WaveFormat> = None;
    let mut init_error = String::new();
    if let (true, Some(fmt)) = (actual_exclusive, selected_format) {
        let (_, min_p) = audio_client.get_device_period().unwrap_or((100000, 30000));
        for wanted in [300_000i64, 200_000, 100_000, 3 * min_p / 2] {
            // A client that failed to initialize can't be used again.
            let Ok(mut client) = device.get_iaudioclient() else { break };
            let period = client
                .calculate_aligned_period_near(wanted.max(min_p), Some(128), &fmt)
                .unwrap_or(min_p);
            match client.initialize_client(
                &fmt,
                Direction::Render,
                StreamMode::EventsExclusive { period_hns: period },
                None,
            ) {
                Ok(_) => {
                    audio_client = client;
                    opened_format = Some(fmt.clone());
                    state.mode = "WASAPI Exclusive (Bit-Perfect)".into();
                    break;
                }
                Err(e) => init_error = e.to_string(),
            }
        }
        actual_exclusive = opened_format.is_some();
    }

    // Shared mode: Windows mixes and converts. Also the fallback when the
    // device is busy or turns exclusive mode down.
    let active_format = match opened_format {
        Some(f) => f,
        None => {
            let shared_fmt = WaveFormat::new(
                32,
                32,
                SampleType::Float,
                sample_rate as usize,
                channels as usize,
                None,
            );
            let result = device.get_iaudioclient().and_then(|mut client| {
                client.initialize_client(
                    &shared_fmt,
                    Direction::Render,
                    StreamMode::EventsShared {
                        autoconvert: true,
                        buffer_duration_hns: SHARED_BUFFER_HNS,
                    },
                    None,
                )?;
                Ok(client)
            });
            match result {
                Ok(client) => audio_client = client,
                Err(e) => {
                    state.error = Some(format!("WASAPI Init error: {init_error} / {e}"));
                    state.playing = false;
                    state.stopped = true;
                    emit_state(&app, &state);
                    return;
                }
            }
            state.mode = "WASAPI Shared".into();
            shared_fmt
        }
    };

    let h_event = match audio_client.set_get_eventhandle() {
        Ok(h) => h,
        Err(e) => {
            state.error = Some(format!("WASAPI Event error: {e}"));
            state.playing = false;
            state.stopped = true;
            emit_state(&app, &state);
            return;
        }
    };

    let render_client = match audio_client.get_audiorenderclient() {
        Ok(rc) => rc,
        Err(e) => {
            state.error = Some(format!("WASAPI RenderClient error: {e}"));
            state.playing = false;
            state.stopped = true;
            emit_state(&app, &state);
            return;
        }
    };

    if !is_session_active(session_id) {
        return;
    }

    let buffer_frames = match audio_client.get_buffer_size() {
        Ok(n) if n > 0 => n as usize,
        _ => {
            fail_device(&app, &mut state, "Audio device gave no buffer");
            return;
        }
    };

    crate::logfile::note(&format!(
        "[OurTube DAC] {} on {}: {}-bit {} Hz source, {} bits to the device, buffer {} ms",
        state.mode,
        state.device_name,
        bit_depth,
        sample_rate,
        active_format.get_validbitspersample(),
        buffer_frames * 1000 / sample_rate.max(1) as usize,
    ));

    // 4. Decoder thread: keeps the queue full. It also joins the next track on
    // (gapless) when the device can play it as it is.
    let out_format = OutFormat {
        float: matches!(active_format.get_subformat(), Ok(SampleType::Float)),
        store_bits: active_format.get_bitspersample(),
        valid_bits: active_format.get_validbitspersample(),
    };
    let queue = PcmQueue::new(sample_rate, channels, out_format.float);
    /// Ends the decoder thread however this function returns.
    struct CloseOnDrop(Arc<PcmQueue>);
    impl Drop for CloseOnDrop {
        fn drop(&mut self) {
            self.0.close();
        }
    }
    let _close_queue = CloseOnDrop(Arc::clone(&queue));
    {
        let queue = Arc::clone(&queue);
        std::thread::spawn(move || {
            let next = |cur: &OpenTrack| {
                take_next_track(session_id).filter(|n| {
                    // Exclusive (bit-perfect) output also needs the same bit
                    // depth, or the next track would be cut down to fit.
                    n.sample_rate == cur.sample_rate
                        && n.channels == cur.channels
                        && (!actual_exclusive || n.bit_depth == cur.bit_depth)
                })
            };
            pcm::decode_into(&queue, opened, next, || is_session_active(session_id));
        });
    }

    // 5. Reporter thread: visualizer maths and messages to the UI, away from
    // the render loop below, which must never wait for either.
    let (report, reports) = channel::<Report>();
    {
        let app = app.clone();
        std::thread::spawn(move || report_loop(app, session_id, sample_rate, channels, reports));
    }

    // 6. Render loop: copies finished samples to the device, nothing else.
    let _priority = audio_priority::raise();
    let frame_bytes = (active_format.get_blockalign() as usize).max(1);
    let mut renderer = Renderer::new(Arc::clone(&queue), out_format, volume());
    let mut out: Vec<u8> = Vec::with_capacity(buffer_frames * frame_bytes);
    let mut running = false;
    // Set while the device buffer holds nothing (just opened or reset).
    let mut empty_device = true;
    let mut current_frame: u64 = 0;
    let mut missed_events: u32 = 0;
    let mut silent_frames: usize = 0;
    let mut ended_at: Option<Instant> = None;
    let mut last_emit = Instant::now();
    state.dsp = renderer.dsp_active();
    let _ = report.send(Report::State(state.clone()));

    let failed = |state: &mut DacState, message: String| {
        crate::logfile::note(&format!("[OurTube DAC] stopped: {message}"));
        state.error = Some(message);
        state.playing = false;
        state.stopped = true;
        let _ = report.send(Report::State(state.clone()));
    };

    while is_session_active(session_id) {
        while let Ok(cmd) = rx.try_recv() {
            match cmd {
                DacCommand::Pause => {
                    is_paused = true;
                    state.paused = true;
                    state.playing = false;
                    let _ = report.send(Report::State(state.clone()));
                }
                DacCommand::Resume => {
                    is_paused = false;
                    state.paused = false;
                    state.playing = true;
                    let _ = report.send(Report::State(state.clone()));
                }
                DacCommand::Seek(pos) => {
                    let pos = pos.max(0.0);
                    renderer.seek(pos);
                    ended_at = None;
                    silent_frames = 0;
                    state.ended = false;
                    state.playing = !is_paused;
                    state.position_sec = pos;
                    let _ = report.send(Report::State(state.clone()));
                }
                DacCommand::DropNext => queue.drop_next(),
                DacCommand::Stop => {
                    let _ = audio_client.stop_stream();
                    return;
                }
            }
        }

        match renderer.poll_seek() {
            Some(SeekResult::Done(pos)) => {
                // Throw away what the device still holds from the old place.
                if running {
                    let _ = audio_client.stop_stream();
                    running = false;
                }
                let _ = audio_client.reset_stream();
                empty_device = true;
                current_frame = (pos * sample_rate as f64).round() as u64;
            }
            Some(SeekResult::Failed) => {
                state.position_sec = current_frame as f64 / sample_rate as f64;
                let _ = report.send(Report::State(state.clone()));
            }
            None => {}
        }

        if is_paused || ended_at.is_some() {
            if running {
                let _ = audio_client.stop_stream();
                running = false;
            }
            if ended_at.is_some_and(|t| t.elapsed() > AFTER_END) {
                break;
            }
            missed_events = 0;
            std::thread::sleep(Duration::from_millis(15));
            continue;
        }

        if running {
            // A running stream signals every period; 2 s of silence means the
            // device went away.
            if h_event.wait_for_event(100).is_err() {
                missed_events += 1;
                if missed_events >= 20 {
                    failed(&mut state, "Audio device stopped responding".into());
                    return;
                }
                continue;
            }
            missed_events = 0;
        } else if !empty_device {
            // Resuming: the device still holds its last buffer.
            if let Err(e) = audio_client.start_stream() {
                failed(&mut state, format!("WASAPI Start error: {e}"));
                return;
            }
            running = true;
            continue;
        }

        let space = match audio_client.get_available_space_in_frames() {
            Ok(s) => s as usize,
            Err(e) => {
                // AUDCLNT_E_DEVICE_INVALIDATED and friends: unplugged headphones,
                // default device changed, driver reset.
                failed(&mut state, format!("Audio device lost: {e}"));
                return;
            }
        };

        // Always hand over a full buffer: exclusive mode plays whatever is in
        // the part that wasn't written.
        if space > 0 {
            let step = renderer.render(space, volume(), &mut out);
            if let Err(e) = render_client.write_to_device(&out, None) {
                failed(&mut state, format!("Audio device lost: {e}"));
                return;
            }
            current_frame += step.frames as u64;
            state.dsp = renderer.dsp_active();
            if step.frames > 0 {
                let _ = report.send(Report::Samples(renderer.last_samples()));
            }
            if let Some((next, into)) = step.advanced {
                current_frame = into;
                state.duration_sec = next.duration_sec;
                state.bit_depth = next.bit_depth;
                state.position_sec = 0.0;
                let _ = report.send(Report::Advanced(Advanced {
                    session_id,
                    url: next.url,
                    duration_sec: next.duration_sec,
                }));
                let _ = report.send(Report::State(state.clone()));
                last_emit = Instant::now();
            }
            if step.drained {
                if let Some(e) = step.error {
                    failed(&mut state, e);
                    return;
                }
                // Let the device play what it still holds, then report the end.
                silent_frames += space;
                if silent_frames >= buffer_frames * if actual_exclusive { 2 } else { 1 } {
                    state.playing = false;
                    state.ended = true;
                    state.position_sec = state.duration_sec;
                    let _ = report.send(Report::State(state.clone()));
                    ended_at = Some(Instant::now());
                    continue;
                }
            }
        }

        if !running {
            if let Err(e) = audio_client.start_stream() {
                failed(&mut state, format!("WASAPI Start error: {e}"));
                return;
            }
            running = true;
            empty_device = false;
        }

        if last_emit.elapsed() >= Duration::from_millis(250) {
            if !renderer.is_seeking() {
                // What is heard now left here one device buffer ago.
                let heard = current_frame.saturating_sub(buffer_frames as u64);
                state.position_sec = heard as f64 / sample_rate as f64;
            }
            let _ = report.send(Report::State(state.clone()));
            last_emit = Instant::now();
        }
    }

    let _ = audio_client.stop_stream();
    if renderer.underruns > 0 {
        crate::logfile::note(&format!("[OurTube DAC] the stream ran dry {} time(s)", renderer.underruns));
    }
    // Still the active session: the queue ended here. Nothing more to say, the
    // `ended` report has gone out.
}

enum Report {
    State(DacState),
    Samples(Vec<f32>),
    Advanced(Advanced),
}

fn report_loop(
    app: tauri::AppHandle,
    session_id: u64,
    sample_rate: u32,
    channels: u16,
    reports: Receiver<Report>,
) {
    // Live spectrum for the visualizers (the webview can't hear this engine).
    let mut analyzer = crate::spectrum::Analyzer::new(sample_rate);
    while let Ok(r) = reports.recv() {
        match r {
            Report::State(state) => emit_state(&app, &state),
            Report::Advanced(a) => {
                if is_session_active(session_id) {
                    let _ = app.emit("dac-advanced", a);
                }
            }
            Report::Samples(samples) => {
                if let Some((bands, level)) = analyzer.push_interleaved(&samples, channels as usize) {
                    if is_session_active(session_id) {
                        let _ = app.emit(
                            "dac-bands",
                            crate::spectrum::BandsFrame { session_id, bands, level },
                        );
                    }
                }
            }
        }
    }
}

/// Asks Windows to run this thread ahead of ordinary work ("Pro Audio" class),
/// so a busy PC doesn't cut into the sound. Undone when the guard is dropped.
mod audio_priority {
    #[cfg(windows)]
    mod imp {
        use std::ffi::c_void;

        #[link(name = "avrt")]
        extern "system" {
            fn AvSetMmThreadCharacteristicsW(task: *const u16, index: *mut u32) -> *mut c_void;
            fn AvRevertMmThreadCharacteristics(handle: *mut c_void) -> i32;
        }

        pub struct Guard(*mut c_void);

        impl Drop for Guard {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe { AvRevertMmThreadCharacteristics(self.0) };
                }
            }
        }

        pub fn raise() -> Guard {
            let task: Vec<u16> = "Pro Audio\0".encode_utf16().collect();
            let mut index = 0u32;
            Guard(unsafe { AvSetMmThreadCharacteristicsW(task.as_ptr(), &mut index) })
        }
    }

    #[cfg(not(windows))]
    mod imp {
        pub struct Guard;
        pub fn raise() -> Guard {
            Guard
        }
    }

    pub use imp::raise;
}
