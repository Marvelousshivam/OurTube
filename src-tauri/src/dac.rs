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

use symphonia::core::audio::{AudioBufferRef, SampleBuffer, SignalSpec};
use symphonia::core::codecs::{Decoder, DecoderOptions};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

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

/// Sets the DAC engine's software volume (0.0-1.0). Applied while decoding, so
/// it takes effect within one device period. At 1.0 the stream is untouched.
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
            loop {
                if !is_session_active(session_id) {
                    break;
                }
                let step = resp.read(&mut chunk);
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

/// A track opened and probed, ready to be decoded.
struct OpenTrack {
    url: String,
    reader: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    sample_rate: u32,
    channels: u16,
    bit_depth: u16,
    duration_sec: f64,
}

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
    let client = crate::proxy::http_client();
    let resp = client
        .get(url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36")
        .header("Accept", "*/*")
        // The body is read for the whole track by the progressive source.
        .timeout(Duration::from_secs(6 * 60 * 60))
        .send()
        .map_err(|e| format!("Fetch error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP error {}", resp.status()));
    }
    // Decode while downloading: Symphonia reads from the progressive
    // source, which waits only for the bytes it actually needs.
    let source = ProgressiveSource::start(resp, session_id);
    let mss = MediaSourceStream::new(Box::new(source), Default::default());
    let probed = symphonia::default::get_probe()
        .format(&Hint::new(), mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| format!("Codec probe error: {e}"))?;
    let reader = probed.format;
    let track = reader
        .default_track()
        .ok_or_else(|| "No audio track found in stream".to_string())?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    let decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(|e| format!("Decoder error: {e}"))?;
    let duration_sec = match (params.n_frames, params.time_base) {
        (Some(n), Some(tb)) => {
            let t = tb.calc_time(n);
            t.seconds as f64 + t.frac
        }
        _ => 0.0,
    };
    Ok(OpenTrack {
        url: url.to_string(),
        reader,
        decoder,
        track_id,
        sample_rate: params.sample_rate.unwrap_or(44100),
        channels: params.channels.map(|c| c.count() as u16).unwrap_or(2),
        bit_depth: params.bits_per_sample.unwrap_or(16) as u16,
        duration_sec,
    })
}

/// Converts processed float samples to the device format.
fn push_float_samples(
    out: &mut Vec<u8>,
    samples: &[f32],
    gain: f32,
    is_float: bool,
    store_bits: u16,
    valid_bits: u16,
) {
    for &raw in samples {
        let x = (raw * gain).clamp(-1.0, 1.0);
        if is_float {
            out.extend_from_slice(&x.to_ne_bytes());
        } else if store_bits == 16 {
            out.extend_from_slice(&((x * 32767.0).round() as i16).to_ne_bytes());
        } else if store_bits == 32 {
            let v = (x as f64 * 2147483647.0).round() as i32;
            let v = if valid_bits == 24 { (v >> 8) << 8 } else { v };
            out.extend_from_slice(&v.to_ne_bytes());
        } else if store_bits == 24 {
            let v = (x as f64 * 8388607.0).round() as i32;
            out.extend_from_slice(&[v as u8, (v >> 8) as u8, (v >> 16) as u8]);
        }
    }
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
    let mut format_reader = opened.reader;
    let mut decoder = opened.decoder;
    let mut track_id = opened.track_id;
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

    let (active_format, stream_mode) = if actual_exclusive && selected_format.is_some() {
        let fmt = selected_format.unwrap();
        let (_def_p, min_p) = audio_client.get_device_period().unwrap_or((100000, 30000));
        let desired_period = audio_client
            .calculate_aligned_period_near(3 * min_p / 2, Some(128), &fmt)
            .unwrap_or(min_p);
        state.mode = "WASAPI Exclusive (Bit-Perfect)".into();
        (fmt, StreamMode::EventsExclusive { period_hns: desired_period })
    } else {
        // Fallback to shared mode using autoconvert so source sample rate/channels match natively
        let shared_fmt = WaveFormat::new(
            32,
            32,
            SampleType::Float,
            sample_rate as usize,
            channels as usize,
            None,
        );
        let (def_period, _) = audio_client.get_device_period().unwrap_or((100000, 30000));
        state.mode = "WASAPI Shared".into();
        (
            shared_fmt,
            StreamMode::EventsShared {
                autoconvert: true,
                buffer_duration_hns: def_period,
            },
        )
    };

    let active_format = match audio_client.initialize_client(
        &active_format,
        Direction::Render,
        stream_mode,
        None,
    ) {
        Ok(_) => active_format,
        Err(orig_err) => {
            if actual_exclusive {
                // Device may be busy or rejecting exclusive lock; retry cleanly in WASAPI Shared mode
                let fallback_client = match device.get_iaudioclient() {
                    Ok(c) => c,
                    Err(e) => {
                        state.error = Some(format!("WASAPI Init error: {orig_err} / {e}"));
                        state.playing = false;
                        state.stopped = true;
                        emit_state(&app, &state);
                        return;
                    }
                };
                audio_client = fallback_client;
                let shared_fmt = WaveFormat::new(
                    32,
                    32,
                    SampleType::Float,
                    sample_rate as usize,
                    channels as usize,
                    None,
                );
                let (def_period, _) = audio_client.get_device_period().unwrap_or((100000, 30000));
                if let Err(shared_err) = audio_client.initialize_client(
                    &shared_fmt,
                    Direction::Render,
                    StreamMode::EventsShared {
                        autoconvert: true,
                        buffer_duration_hns: def_period,
                    },
                    None,
                ) {
                    state.error = Some(format!("WASAPI Init error: {orig_err} / {shared_err}"));
                    state.playing = false;
                    state.stopped = true;
                    emit_state(&app, &state);
                    return;
                }
                state.mode = "WASAPI Shared".into();
                shared_fmt
            } else {
                state.error = Some(format!("WASAPI Init error: {orig_err}"));
                state.playing = false;
                state.stopped = true;
                emit_state(&app, &state);
                return;
            }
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

    // Drain any commands received while downloading/initializing BEFORE starting the hardware clock
    let mut current_frame: u64 = 0;
    if state.position_sec > 0.0 {
        let secs = state.position_sec as u64;
        let frac = state.position_sec - secs as f64;
        let seek_to = SeekTo::Time {
            time: Time::new(secs, frac),
            track_id: Some(track_id),
        };
        if format_reader.seek(SeekMode::Accurate, seek_to).is_ok() {
            decoder.reset();
            current_frame = (state.position_sec * sample_rate as f64).round() as u64;
        }
    }

    while let Ok(cmd) = rx.try_recv() {
        match cmd {
            DacCommand::Pause => {
                is_paused = true;
            }
            DacCommand::Resume => {
                is_paused = false;
            }
            DacCommand::Seek(pos) => {
                let p = pos.max(0.0);
                let secs = p as u64;
                let frac = p - secs as f64;
                let seek_to = SeekTo::Time {
                    time: Time::new(secs, frac),
                    track_id: Some(track_id),
                };
                if format_reader.seek(SeekMode::Accurate, seek_to).is_ok() {
                    decoder.reset();
                    current_frame = (p * sample_rate as f64).round() as u64;
                    state.position_sec = p;
                }
            }
            DacCommand::Stop => {
                return;
            }
        }
    }

    state.paused = is_paused;
    state.playing = !is_paused;

    if !is_paused {
        if let Err(e) = audio_client.start_stream() {
            state.error = Some(format!("WASAPI Start error: {e}"));
            state.playing = false;
            state.stopped = true;
            emit_state(&app, &state);
            return;
        }
    }

    emit_state(&app, &state);

    // 4. Playback and render loop
    let store_bits = active_format.get_bitspersample();
    let valid_bits = active_format.get_validbitspersample();
    let is_float = matches!(active_format.get_subformat(), Ok(SampleType::Float));
    let frame_bytes = (active_format.get_blockalign() as usize).max(1);

    let mut pcm_buffer: Vec<u8> = Vec::with_capacity(65536);
    let mut last_emit = Instant::now();
    // Live spectrum for the visualizers (the webview can't hear this engine).
    let mut analyzer = crate::spectrum::Analyzer::new(sample_rate);
    let mut missed_events: u32 = 0;
    let mut eq = crate::dsp::Equalizer::new(sample_rate, channels as usize);
    state.dsp = eq.is_active();
    // Gapless: where (in frames written) the next track starts, once it has
    // been chained on, plus what to report when playback reaches it.
    let mut boundary: Option<(u64, String, f64, u16)> = None;
    let mut current_bits = bit_depth;

    while is_session_active(session_id) {
        // Handle incoming commands
        while let Ok(cmd) = rx.try_recv() {
            match cmd {
                DacCommand::Pause => {
                    if !is_paused {
                        is_paused = true;
                        let _ = audio_client.stop_stream();
                    }
                    state.paused = true;
                    state.playing = false;
                    emit_state(&app, &state);
                }
                DacCommand::Resume => {
                    if is_paused {
                        is_paused = false;
                        let _ = audio_client.start_stream();
                    }
                    state.paused = false;
                    state.playing = true;
                    emit_state(&app, &state);
                }
                DacCommand::Seek(pos) => {
                    // A seek right at the join lands in the next track: report it first.
                    if let Some((_, next_url, next_dur, next_bits)) = boundary.take() {
                        state.duration_sec = next_dur;
                        state.bit_depth = next_bits;
                        let _ = app.emit(
                            "dac-advanced",
                            Advanced { session_id, url: next_url, duration_sec: next_dur },
                        );
                    }
                    let p = pos.max(0.0);
                    let secs = p as u64;
                    let frac = p - secs as f64;
                    let seek_to = SeekTo::Time {
                        time: Time::new(secs, frac),
                        track_id: Some(track_id),
                    };
                    if format_reader.seek(SeekMode::Accurate, seek_to).is_ok() {
                        decoder.reset();
                        pcm_buffer.clear();
                        analyzer.reset();
                        eq.reset();
                        if !is_paused {
                            let _ = audio_client.stop_stream();
                        }
                        let _ = audio_client.reset_stream();
                        if !is_paused {
                            let _ = audio_client.start_stream();
                        }
                        current_frame = (p * sample_rate as f64).round() as u64;
                        state.position_sec = p;
                        emit_state(&app, &state);
                    }
                }
                DacCommand::Stop => {
                    let _ = audio_client.stop_stream();
                    state.playing = false;
                    state.stopped = true;
                    return;
                }
            }
        }

        if !is_session_active(session_id) {
            break;
        }

        if is_paused {
            missed_events = 0;
            std::thread::sleep(Duration::from_millis(35));
            continue;
        }

        // Wait on the buffer event. A running stream signals every period
        // (a few ms); 2 s of silence means the device went away.
        if h_event.wait_for_event(100).is_err() {
            missed_events += 1;
            if missed_events >= 20 {
                fail_device(&app, &mut state, "Audio device stopped responding");
                return;
            }
            continue;
        }
        missed_events = 0;

        let available_space = match audio_client.get_available_space_in_frames() {
            Ok(s) => s as usize,
            Err(e) => {
                // AUDCLNT_E_DEVICE_INVALIDATED and friends: unplugged headphones,
                // default device changed, driver reset.
                fail_device(&app, &mut state, &format!("Audio device lost: {e}"));
                return;
            }
        };

        if available_space == 0 {
            continue;
        }

        let needed_bytes = available_space * frame_bytes;

        // Decode more frames if pcm_buffer has fewer than needed
        while pcm_buffer.len() < needed_bytes {
            match format_reader.next_packet() {
                Ok(packet) => {
                    if packet.track_id() != track_id {
                        continue;
                    }
                    match decoder.decode(&packet) {
                        Ok(audio_buf) => {
                            let spec = *audio_buf.spec();
                            let duration = audio_buf.capacity() as u64;

                            {
                                let mut mono_src = SampleBuffer::<f32>::new(duration, spec);
                                mono_src.copy_interleaved_ref(audio_buf.clone());
                                if let Some((bands, level)) = analyzer
                                    .push_interleaved(mono_src.samples(), spec.channels.count())
                                {
                                    if is_session_active(session_id) {
                                        let _ = app.emit(
                                            "dac-bands",
                                            crate::spectrum::BandsFrame {
                                                session_id,
                                                bands,
                                                level,
                                            },
                                        );
                                    }
                                }
                            }
                            // Read once per packet; 1.0 skips scaling entirely.
                            let gain = volume();
                            let scaled = gain < 0.9999;
                            eq.refresh();
                            state.dsp = eq.is_active();

                            if eq.is_active() {
                                // Equalizer on: process in float, then convert.
                                let mut sbuf = SampleBuffer::<f32>::new(duration, spec);
                                sbuf.copy_interleaved_ref(audio_buf);
                                eq.process(sbuf.samples_mut());
                                push_float_samples(
                                    &mut pcm_buffer,
                                    sbuf.samples(),
                                    gain,
                                    is_float,
                                    store_bits,
                                    valid_bits,
                                );
                            } else if is_float {
                                let mut sbuf = SampleBuffer::<f32>::new(duration, spec);
                                sbuf.copy_interleaved_ref(audio_buf);
                                if scaled {
                                    for &x in sbuf.samples() {
                                        pcm_buffer.extend_from_slice(&(x * gain).to_ne_bytes());
                                    }
                                } else {
                                    let bytes: &[u8] = bytemuck::cast_slice(sbuf.samples());
                                    pcm_buffer.extend_from_slice(bytes);
                                }
                            } else if store_bits == 16 {
                                let mut sbuf = SampleBuffer::<i16>::new(duration, spec);
                                sbuf.copy_interleaved_ref(audio_buf);
                                if scaled {
                                    for &x in sbuf.samples() {
                                        let v = (x as f32 * gain).round() as i16;
                                        pcm_buffer.extend_from_slice(&v.to_ne_bytes());
                                    }
                                } else {
                                    let bytes: &[u8] = bytemuck::cast_slice(sbuf.samples());
                                    pcm_buffer.extend_from_slice(bytes);
                                }
                            } else if store_bits == 32 {
                                let mut sbuf = SampleBuffer::<i32>::new(duration, spec);
                                sbuf.copy_interleaved_ref(audio_buf);
                                for &x in sbuf.samples() {
                                    let x = if scaled {
                                        (x as f64 * gain as f64).round() as i32
                                    } else {
                                        x
                                    };
                                    // 24 valid bits sit MSB-aligned in the 32-bit container.
                                    let v = if valid_bits == 24 { (x >> 8) << 8 } else { x };
                                    pcm_buffer.extend_from_slice(&v.to_ne_bytes());
                                }
                            } else if store_bits == 24 {
                                // 24-bit packed: 3 bytes per sample
                                let mut sbuf = SampleBuffer::<i32>::new(duration, spec);
                                sbuf.copy_interleaved_ref(audio_buf);
                                for &x in sbuf.samples() {
                                    let x = if scaled {
                                        (x as f64 * gain as f64).round() as i32
                                    } else {
                                        x
                                    };
                                    let val = x >> 8;
                                    pcm_buffer.extend_from_slice(&[
                                        val as u8,
                                        (val >> 8) as u8,
                                        (val >> 16) as u8,
                                    ]);
                                }
                            }
                        }
                        Err(SymphoniaError::DecodeError(_)) => continue,
                        Err(_) => break,
                    }
                }
                Err(_) => {
                    // This track's stream finished. Carry straight on into the
                    // queued next track if it was opened in time and the
                    // device can play it as it is (same rate and channels).
                    if boundary.is_none() {
                        if let Some(next) = take_next_track(session_id) {
                            // Exclusive (bit-perfect) output also needs the same bit
                            // depth, or the next track would be cut down to fit.
                            let fits = next.sample_rate == sample_rate
                                && next.channels == channels
                                && (!actual_exclusive || next.bit_depth == current_bits);
                            if fits {
                                current_bits = next.bit_depth;
                                let start = current_frame + (pcm_buffer.len() / frame_bytes) as u64;
                                boundary = Some((start, next.url, next.duration_sec, next.bit_depth));
                                format_reader = next.reader;
                                decoder = next.decoder;
                                track_id = next.track_id;
                                continue;
                            }
                        }
                    }
                    break;
                }
            }
        }

        if pcm_buffer.is_empty() {
            // Allow hardware buffer tail (~60ms) to finish before signaling track completion
            std::thread::sleep(Duration::from_millis(60));
            if is_session_active(session_id) && !is_paused {
                state.playing = false;
                state.ended = true;
                state.position_sec = state.duration_sec;
                emit_state(&app, &state);
            }
            break;
        }

        let write_bytes = needed_bytes.min(pcm_buffer.len());
        // Align to whole frames
        let write_frames = write_bytes / frame_bytes;
        let actual_write_bytes = write_frames * frame_bytes;

        if actual_write_bytes > 0 {
            let chunk = &pcm_buffer[..actual_write_bytes];
            if let Err(e) = render_client.write_to_device(chunk, None) {
                fail_device(&app, &mut state, &format!("Audio device lost: {e}"));
                return;
            }
            pcm_buffer.drain(..actual_write_bytes);
            current_frame += write_frames as u64;
            // The next track's first frame has gone to the device: it's now
            // the current track (positions count from its start).
            if let Some((start, _, _, _)) = &boundary {
                if current_frame >= *start {
                    let (start, next_url, next_dur, next_bits) = boundary.take().unwrap();
                    current_frame -= start;
                    state.duration_sec = next_dur;
                    state.bit_depth = next_bits;
                    let _ = app.emit(
                        "dac-advanced",
                        Advanced { session_id, url: next_url, duration_sec: next_dur },
                    );
                    state.position_sec = (current_frame as f64) / (sample_rate as f64);
                    emit_state(&app, &state);
                    last_emit = Instant::now();
                }
            }
            state.position_sec = (current_frame as f64) / (sample_rate as f64);
        }

        if last_emit.elapsed() >= Duration::from_millis(250) {
            emit_state(&app, &state);
            last_emit = Instant::now();
        }
    }

    let _ = audio_client.stop_stream();
    state.playing = false;
    state.stopped = true;
    emit_state(&app, &state);
}
