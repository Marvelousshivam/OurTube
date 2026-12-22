//! The part of the native engine between the decoder and the sound card.
//!
//! Decoding, waiting for the network and talking to the UI all take an
//! unpredictable time, and the sound card wants its next buffer on a strict
//! deadline: missing it is heard as a click. So a decoder thread keeps up to
//! two seconds of audio ready in a [`PcmQueue`], and the render thread only
//! copies from it through a [`Renderer`]. If the queue does run dry (a slow
//! download), the sound fades out once and comes back when there is enough
//! again, instead of crackling along at the edge.
//!
//! Nothing here touches Windows, so it is tested on any platform.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Duration;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

/// How far ahead the decoder works.
const QUEUE_SEC: f64 = 2.0;
/// Ready before a song starts.
const START_SEC: f64 = 0.3;
/// Ready before sound returns after the queue ran dry.
const REFILL_SEC: f64 = 1.0;
/// Fades around volume changes, seeks and gaps.
const RAMP_SEC: f64 = 0.008;

// ---- An opened track ---------------------------------------------------------

/// A track opened and probed, ready to be decoded.
pub struct OpenTrack {
    pub url: String,
    pub reader: Box<dyn FormatReader>,
    pub decoder: Box<dyn Decoder>,
    pub track_id: u32,
    pub sample_rate: u32,
    pub channels: u16,
    pub bit_depth: u16,
    pub duration_sec: f64,
    /// Frames to throw away after a seek: readers land on the start of a block.
    skip: u64,
}

impl OpenTrack {
    pub fn open(url: &str, source: Box<dyn MediaSource>) -> Result<Self, String> {
        let mss = MediaSourceStream::new(source, Default::default());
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
        Ok(Self {
            url: url.to_string(),
            reader,
            decoder,
            track_id,
            sample_rate: params.sample_rate.unwrap_or(44100),
            channels: params.channels.map(|c| c.count() as u16).unwrap_or(2),
            bit_depth: params.bits_per_sample.unwrap_or(16) as u16,
            duration_sec,
            skip: 0,
        })
    }

    fn seek(&mut self, pos: f64) -> bool {
        let pos = pos.max(0.0);
        let secs = pos as u64;
        let to = SeekTo::Time {
            time: Time::new(secs, pos - secs as f64),
            track_id: Some(self.track_id),
        };
        let Ok(landed) = self.reader.seek(SeekMode::Accurate, to) else {
            return false;
        };
        self.decoder.reset();
        let early = landed.required_ts.saturating_sub(landed.actual_ts);
        let base = self
            .reader
            .tracks()
            .iter()
            .find(|t| t.id == self.track_id)
            .and_then(|t| t.codec_params.time_base);
        self.skip = base.map_or(0, |b| {
            let t = b.calc_time(early);
            ((t.seconds as f64 + t.frac) * self.sample_rate as f64).round() as u64
        });
        true
    }
}

// ---- Queue -------------------------------------------------------------------

/// Where, in the queue, the next song starts (gapless playback).
#[derive(Clone, Debug)]
pub struct Boundary {
    at: u64,
    pub url: String,
    pub duration_sec: f64,
    pub bit_depth: u16,
}

struct SeekRequest {
    id: u64,
    pos: f64,
    /// The next song is already queued but not heard yet, so the seek is
    /// meant for the song before it.
    in_previous: bool,
}

#[derive(Default)]
struct Inner {
    /// Interleaved samples: full-scale i32, or f32 bits when `float`.
    samples: VecDeque<i32>,
    /// Frames taken out since the last clear.
    read: u64,
    boundary: Option<Boundary>,
    eof: bool,
    error: Option<String>,
    closed: bool,
    /// Bumped when queued or in-flight audio becomes unwanted.
    epoch: u64,
    seek: Option<SeekRequest>,
    /// (request id, new position; None = the seek failed)
    seek_done: Option<(u64, Option<f64>)>,
    /// The queued next song was called off.
    next_dropped: bool,
}

pub struct PcmQueue {
    inner: Mutex<Inner>,
    changed: Condvar,
    pub channels: usize,
    pub sample_rate: u32,
    /// The device takes float samples.
    float: bool,
}

impl PcmQueue {
    pub fn new(sample_rate: u32, channels: u16, float: bool) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner::default()),
            changed: Condvar::new(),
            channels: (channels as usize).max(1),
            sample_rate: sample_rate.max(1),
            float,
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn samples_for(&self, sec: f64) -> usize {
        (sec * self.sample_rate as f64) as usize * self.channels
    }

    /// Ends the decoder thread.
    pub fn close(&self) {
        self.lock().closed = true;
        self.changed.notify_all();
    }

    /// The queue was edited: forget the next song even if it is already
    /// queued up behind the current one.
    pub fn drop_next(&self) {
        let mut q = self.lock();
        if let Some(b) = q.boundary.take() {
            let keep = b.at.saturating_sub(q.read) as usize * self.channels;
            q.samples.truncate(keep);
            q.epoch += 1;
            q.eof = true;
            q.error = None;
            q.next_dropped = true;
        }
        drop(q);
        self.changed.notify_all();
    }
}

/// Fills `q` from `track` until the queue is closed. `next` hands over the
/// following song once it is open, if the device can play it as it is.
pub fn decode_into(
    q: &PcmQueue,
    mut track: OpenTrack,
    next: impl Fn(&OpenTrack) -> Option<OpenTrack>,
    alive: impl Fn() -> bool,
) {
    let cap = q.samples_for(QUEUE_SEC);
    // The song still being heard while the next one is already being decoded.
    let mut previous: Option<OpenTrack> = None;
    // A song put back by a seek into the one before it.
    let mut put_back: Option<OpenTrack> = None;
    let mut ibuf: Option<SampleBuffer<i32>> = None;
    let mut fbuf: Option<SampleBuffer<f32>> = None;

    loop {
        let mut seek = None;
        let epoch;
        {
            let mut g = q.lock();
            loop {
                if g.closed || !alive() {
                    return;
                }
                if std::mem::take(&mut g.next_dropped) {
                    if let Some(p) = previous.take() {
                        track = p;
                    }
                    put_back = None;
                }
                if g.boundary.is_none() {
                    previous = None;
                }
                if g.seek.is_some() {
                    seek = g.seek.take();
                    break;
                }
                if !g.eof && g.samples.len() < cap {
                    break;
                }
                // At the end of the song: carry straight on into the next one.
                if g.eof && g.error.is_none() && previous.is_none() {
                    let following = put_back.take().or_else(|| next(&track));
                    if let Some(n) = following {
                        g.boundary = Some(Boundary {
                            at: g.read + (g.samples.len() / q.channels) as u64,
                            url: n.url.clone(),
                            duration_sec: n.duration_sec,
                            bit_depth: n.bit_depth,
                        });
                        g.eof = false;
                        previous = Some(std::mem::replace(&mut track, n));
                        continue;
                    }
                }
                g = q
                    .changed
                    .wait_timeout(g, Duration::from_millis(50))
                    .map(|(g, _)| g)
                    .unwrap_or_else(|p| p.into_inner().0);
            }
            epoch = g.epoch;
        }

        if let Some(req) = seek {
            if req.in_previous {
                if let Some(p) = previous.take() {
                    let mut n = std::mem::replace(&mut track, p);
                    if n.seek(0.0) {
                        put_back = Some(n);
                    }
                }
            }
            let ok = track.seek(req.pos);
            let mut g = q.lock();
            if ok {
                g.samples.clear();
                g.read = 0;
                g.boundary = None;
                g.eof = false;
                g.error = None;
            } else if let Some(b) = g.boundary.take() {
                // Still on the old song's tail; the next one is joined on again.
                let keep = b.at.saturating_sub(g.read) as usize * q.channels;
                g.samples.truncate(keep);
                g.eof = true;
            }
            g.seek_done = Some((req.id, ok.then_some(req.pos)));
            continue;
        }

        let packet = match track.reader.next_packet() {
            Ok(p) => p,
            Err(e) => {
                let mut g = q.lock();
                if g.epoch == epoch {
                    // Running out of bytes is the normal end; any other I/O
                    // error is a download that broke off mid-song.
                    if let SymphoniaError::IoError(io) = &e {
                        if io.kind() != std::io::ErrorKind::UnexpectedEof {
                            g.error = Some(format!("Stream interrupted: {io}"));
                        }
                    }
                    g.eof = true;
                }
                continue;
            }
        };
        if packet.track_id() != track.track_id {
            continue;
        }
        // A damaged packet is skipped; the reader is already past it.
        let Ok(audio) = track.decoder.decode(&packet) else { continue };
        let spec = *audio.spec();
        if spec.channels.count() != q.channels || audio.frames() == 0 {
            continue;
        }
        let need = audio.capacity() * q.channels;
        let skip = track.skip.min(audio.frames() as u64);
        track.skip -= skip;
        let skip = skip as usize * q.channels;
        if q.float {
            if fbuf.as_ref().map_or(true, |b| b.capacity() < need) {
                fbuf = Some(SampleBuffer::new(audio.capacity() as u64, spec));
            }
            let b = fbuf.as_mut().unwrap();
            b.copy_interleaved_ref(audio);
            let mut g = q.lock();
            if g.epoch == epoch {
                g.samples.extend(b.samples()[skip..].iter().map(|s| s.to_bits() as i32));
            }
        } else {
            if ibuf.as_ref().map_or(true, |b| b.capacity() < need) {
                ibuf = Some(SampleBuffer::new(audio.capacity() as u64, spec));
            }
            let b = ibuf.as_mut().unwrap();
            b.copy_interleaved_ref(audio);
            let mut g = q.lock();
            if g.epoch == epoch {
                g.samples.extend(b.samples()[skip..].iter());
            }
        }
    }
}

// ---- Renderer ----------------------------------------------------------------

/// How the device wants its samples.
#[derive(Clone, Copy, Debug)]
pub struct OutFormat {
    pub float: bool,
    pub store_bits: u16,
    pub valid_bits: u16,
}

/// What one call to [`Renderer::render`] did.
#[derive(Default)]
pub struct Step {
    /// Frames of music written (the rest of the buffer is silence).
    pub frames: usize,
    /// Playback reached the next song: it, and how many of its frames were written.
    pub advanced: Option<(Boundary, u64)>,
    /// Everything has been played.
    pub drained: bool,
    /// The stream broke off and what was left of it has been played.
    pub error: Option<String>,
}

pub enum SeekResult {
    Done(f64),
    Failed,
}

pub struct Renderer {
    q: Arc<PcmQueue>,
    format: OutFormat,
    eq: crate::dsp::Equalizer,
    /// Current gain; moves towards the wanted volume in small steps.
    gain: f32,
    waiting: bool,
    refilling: bool,
    seeking: Option<u64>,
    seek_id: u64,
    scratch: Vec<i32>,
    fscratch: Vec<f32>,
    /// Times the queue ran dry mid-song.
    pub underruns: u32,
}

impl Renderer {
    pub fn new(q: Arc<PcmQueue>, format: OutFormat, volume: f32) -> Self {
        let eq = crate::dsp::Equalizer::new(q.sample_rate, q.channels);
        Self {
            q,
            format,
            eq,
            gain: volume,
            waiting: true,
            refilling: false,
            seeking: None,
            seek_id: 0,
            scratch: Vec::new(),
            fscratch: Vec::new(),
            underruns: 0,
        }
    }

    pub fn dsp_active(&self) -> bool {
        self.eq.is_active()
    }

    pub fn is_seeking(&self) -> bool {
        self.seeking.is_some()
    }

    /// Asks the decoder to jump. Silence plays until [`Self::poll_seek`]
    /// reports that it has.
    pub fn seek(&mut self, pos: f64) {
        self.seek_id += 1;
        self.seeking = Some(self.seek_id);
        let mut g = self.q.lock();
        // A newer seek replaces one still waiting, but not what it was aimed at.
        let in_previous =
            g.boundary.is_some() || g.seek.as_ref().is_some_and(|s| s.in_previous);
        g.seek = Some(SeekRequest { id: self.seek_id, pos: pos.max(0.0), in_previous });
        g.epoch += 1;
        drop(g);
        self.q.changed.notify_all();
    }

    pub fn poll_seek(&mut self) -> Option<SeekResult> {
        let id = self.seeking?;
        let mut g = self.q.lock();
        match g.seek_done.take() {
            Some((done, result)) if done == id => {
                drop(g);
                self.seeking = None;
                Some(match result {
                    Some(pos) => {
                        self.eq.reset();
                        self.gain = 0.0;
                        self.waiting = true;
                        self.refilling = false;
                        SeekResult::Done(pos)
                    }
                    None => SeekResult::Failed,
                })
            }
            _ => None,
        }
    }

    /// Writes exactly `frames` frames to `out`, padding with silence.
    pub fn render(&mut self, frames: usize, volume: f32, out: &mut Vec<u8>) -> Step {
        out.clear();
        let mut step = Step::default();
        let ch = self.q.channels;
        self.scratch.clear();
        let mut ran_dry = false;

        if self.seeking.is_none() {
            let q = Arc::clone(&self.q);
            let mut g = q.lock();
            if self.waiting {
                let want = q.samples_for(if self.refilling { REFILL_SEC } else { START_SEC });
                if g.eof || g.samples.len() >= want {
                    self.waiting = false;
                }
            }
            if !self.waiting {
                let n = (frames * ch).min(g.samples.len());
                self.scratch.extend(g.samples.drain(..n));
                step.frames = n / ch;
                g.read += step.frames as u64;
                if g.boundary.as_ref().is_some_and(|b| g.read >= b.at) {
                    let b = g.boundary.take().unwrap();
                    let into = g.read - b.at;
                    step.advanced = Some((b, into));
                }
                if step.frames < frames {
                    if g.eof {
                        step.drained = step.frames == 0;
                        if step.drained {
                            step.error = g.error.take();
                        }
                    } else {
                        ran_dry = true;
                    }
                }
            }
            drop(g);
            q.changed.notify_all();
        }

        if ran_dry {
            self.waiting = true;
            self.refilling = true;
            self.underruns += 1;
        }
        self.convert(volume, if ran_dry { step.frames } else { 0 }, out);
        if ran_dry {
            self.gain = 0.0;
        }
        let frame_bytes = ch * (self.format.store_bits as usize / 8);
        out.resize(frames * frame_bytes, 0);
        step
    }

    /// The samples of the last render, before equalizer and volume (for the visualizers).
    pub fn last_samples(&self) -> Vec<f32> {
        if self.format.float {
            self.scratch.iter().map(|&s| f32::from_bits(s as u32)).collect()
        } else {
            self.scratch.iter().map(|&s| s as f32 / 2147483648.0).collect()
        }
    }

    /// Equalizer, volume and device format. At full volume with the equalizer
    /// off, integer samples go through untouched. `fade_out`: number of frames
    /// at the end of the buffer that a gap follows.
    fn convert(&mut self, volume: f32, fade_out: usize, out: &mut Vec<u8>) {
        self.eq.refresh();
        let ch = self.q.channels;
        let f = self.format;
        let frames = self.scratch.len() / ch;
        if frames == 0 {
            return;
        }
        let steady = self.gain == volume && fade_out == 0;
        let eq_on = self.eq.is_active();

        if !eq_on && steady && volume >= 0.9999 {
            for &s in &self.scratch {
                push(out, s, f);
            }
            return;
        }

        let ramp = (RAMP_SEC * self.q.sample_rate as f64).max(1.0) as f32;
        let fade = fade_out.min(ramp as usize);
        let mut gain = self.gain;
        let mut next_gain = |i: usize| -> f32 {
            let step = 1.0 / ramp;
            if (gain - volume).abs() <= step {
                gain = volume;
            } else {
                gain += step * (volume - gain).signum();
            }
            let left = frames - i;
            if fade > 0 && left <= fade {
                gain * (left - 1) as f32 / fade as f32
            } else {
                gain
            }
        };

        if eq_on || f.float {
            self.fscratch.clear();
            if f.float {
                self.fscratch.extend(self.scratch.iter().map(|&s| f32::from_bits(s as u32)));
            } else {
                self.fscratch.extend(self.scratch.iter().map(|&s| s as f32 / 2147483648.0));
            }
            if eq_on {
                self.eq.process(&mut self.fscratch);
            }
            for (i, frame) in self.fscratch.chunks_exact(ch).enumerate() {
                let g = next_gain(i);
                for &x in frame {
                    let y = (x * g).clamp(-1.0, 1.0);
                    if f.float {
                        out.extend_from_slice(&y.to_ne_bytes());
                    } else {
                        push_scaled(out, y as f64 * 2147483648.0, f);
                    }
                }
            }
        } else {
            for (i, frame) in self.scratch.chunks_exact(ch).enumerate() {
                let g = next_gain(i) as f64;
                for &x in frame {
                    push_scaled(out, x as f64 * g, f);
                }
            }
        }
        self.gain = gain;
    }
}

/// One full-scale i32 sample (or f32 bits) in the device's format, bit for bit.
fn push(out: &mut Vec<u8>, s: i32, f: OutFormat) {
    match f.store_bits {
        16 => out.extend_from_slice(&((s >> 16) as i16).to_ne_bytes()),
        24 => {
            let v = s >> 8;
            out.extend_from_slice(&[v as u8, (v >> 8) as u8, (v >> 16) as u8]);
        }
        // 24 valid bits sit at the top of the 32-bit container.
        _ if !f.float && f.valid_bits == 24 => {
            out.extend_from_slice(&((s >> 8) << 8).to_ne_bytes())
        }
        _ => out.extend_from_slice(&s.to_ne_bytes()),
    }
}

/// As [`push`], for a changed sample: rounded to the bits the device keeps.
fn push_scaled(out: &mut Vec<u8>, x: f64, f: OutFormat) {
    let bits = f.valid_bits.min(f.store_bits).clamp(16, 32) as i32;
    let unit = 2f64.powi(32 - bits);
    let v = ((x / unit).round() * unit).clamp(-2147483648.0, 2147483648.0 - unit);
    push(out, v as i32, f);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    const RATE: u32 = 48000;
    const F16: OutFormat = OutFormat { float: false, store_bits: 16, valid_bits: 16 };

    fn wav(samples: &[i16]) -> Vec<u8> {
        let len = samples.len() as u32 * 2;
        let mut w = Vec::new();
        w.extend(b"RIFF");
        w.extend((36 + len).to_le_bytes());
        w.extend(b"WAVEfmt ");
        w.extend(16u32.to_le_bytes());
        w.extend(1u16.to_le_bytes());
        w.extend(2u16.to_le_bytes());
        w.extend(RATE.to_le_bytes());
        w.extend((RATE * 4).to_le_bytes());
        w.extend(4u16.to_le_bytes());
        w.extend(16u16.to_le_bytes());
        w.extend(b"data");
        w.extend(len.to_le_bytes());
        for s in samples {
            w.extend(s.to_le_bytes());
        }
        w
    }

    /// Stereo; each frame's value tells which song and where.
    fn song(base: i16, sec: f64) -> Vec<i16> {
        (0..(sec * RATE as f64) as usize)
            .flat_map(|i| {
                let v = base + (i % 997) as i16;
                [v, -v]
            })
            .collect()
    }

    fn open(name: &str, samples: &[i16]) -> OpenTrack {
        OpenTrack::open(name, Box::new(Cursor::new(wav(samples)))).unwrap()
    }

    fn start(track: OpenTrack, next: Option<OpenTrack>) -> Arc<PcmQueue> {
        let q = PcmQueue::new(RATE, 2, false);
        let slot = Mutex::new(next);
        let q2 = Arc::clone(&q);
        std::thread::spawn(move || {
            decode_into(&q2, track, |_| slot.lock().unwrap().take(), || true)
        });
        q
    }

    fn settle() {
        std::thread::sleep(Duration::from_millis(200));
    }

    fn i16s(bytes: &[u8]) -> Vec<i16> {
        bytes.chunks_exact(2).map(|b| i16::from_ne_bytes([b[0], b[1]])).collect()
    }

    /// Plays to the end and returns the music only (no padding).
    fn play_out(r: &mut Renderer) -> (Vec<i16>, Vec<(String, usize)>) {
        let (mut all, mut joins, mut out) = (Vec::new(), Vec::new(), Vec::new());
        for _ in 0..100_000 {
            let s = r.render(480, 1.0, &mut out);
            assert_eq!(out.len(), 480 * 4, "the device buffer must always be filled");
            all.extend_from_slice(&i16s(&out)[..s.frames * 2]);
            if let Some((b, into)) = s.advanced {
                joins.push((b.url, all.len() / 2 - into as usize));
            }
            if s.drained {
                return (all, joins);
            }
            if s.frames == 0 {
                std::thread::sleep(Duration::from_millis(2));
            }
            std::thread::sleep(Duration::from_micros(300));
        }
        panic!("never finished");
    }

    #[test]
    fn plays_bit_for_bit() {
        let s = song(1000, 5.0);
        let q = start(open("a", &s), None);
        let mut r = Renderer::new(q, F16, 1.0);
        let (heard, _) = play_out(&mut r);
        assert!(heard == s);
        assert_eq!(r.underruns, 0);
    }

    #[test]
    fn wider_formats_keep_every_bit() {
        for (f, bytes) in [
            (OutFormat { float: false, store_bits: 24, valid_bits: 24 }, vec![0x56, 0x34, 0x12]),
            (OutFormat { float: false, store_bits: 32, valid_bits: 24 }, vec![0x00, 0x56, 0x34, 0x12]),
            (OutFormat { float: false, store_bits: 32, valid_bits: 32 }, vec![0x78, 0x56, 0x34, 0x12]),
        ] {
            let mut out = Vec::new();
            push(&mut out, 0x12345678, f);
            assert_eq!(out, bytes, "{f:?}");
        }
        // Loudest samples stay in range after scaling.
        for bits in [16, 24, 32] {
            let f = OutFormat { float: false, store_bits: bits, valid_bits: bits };
            let mut out = Vec::new();
            push_scaled(&mut out, 2147483648.0, f);
            assert_eq!(out.last(), Some(&0x7f), "{bits}");
        }
    }

    #[test]
    fn joins_the_next_song_without_a_gap() {
        let (a, b) = (song(1000, 3.0), song(9000, 3.0));
        let q = start(open("a", &a), Some(open("b", &b)));
        let mut r = Renderer::new(q, F16, 1.0);
        let (heard, joins) = play_out(&mut r);
        assert!(heard == [a.clone(), b].concat());
        assert_eq!(joins, vec![("b".to_string(), a.len() / 2)]);
    }

    #[test]
    fn a_dry_queue_fades_once_and_refills() {
        // Fed by hand: no decoder thread.
        let q = PcmQueue::new(RATE, 2, false);
        let feed = |sec: f64| {
            let n = q.samples_for(sec);
            q.lock().samples.extend(std::iter::repeat(20000i32 << 16).take(n));
        };
        let mut r = Renderer::new(Arc::clone(&q), F16, 1.0);
        let mut out = Vec::new();
        feed(0.305);
        let mut heard = Vec::new();
        for _ in 0..40 {
            r.render(480, 1.0, &mut out);
            heard.extend(i16s(&out));
        }
        assert_eq!(r.underruns, 1);
        // A trickle must not restart the sound (that is what crackles).
        for _ in 0..20 {
            feed(0.01);
            let s = r.render(480, 1.0, &mut out);
            assert_eq!(s.frames, 0);
            heard.extend(i16s(&out));
        }
        feed(1.0);
        for _ in 0..20 {
            r.render(480, 1.0, &mut out);
            heard.extend(i16s(&out));
        }
        assert_eq!(r.underruns, 1);
        assert_eq!(*heard.last().unwrap(), 20000);
        // No jump anywhere after the first sample is bigger than a fade step.
        let left: Vec<i32> = heard.iter().step_by(2).map(|&v| v as i32).collect();
        let worst = left.windows(2).map(|w| (w[1] - w[0]).abs()).max().unwrap();
        assert!(worst < 150, "jump of {worst}");
    }

    #[test]
    fn volume_changes_glide() {
        let q = PcmQueue::new(RATE, 2, false);
        q.lock().samples.extend(std::iter::repeat(20000i32 << 16).take(q.samples_for(1.0)));
        let mut r = Renderer::new(q, F16, 1.0);
        let (mut out, mut heard) = (Vec::new(), Vec::new());
        for v in [1.0, 0.2, 0.2, 0.2, 0.9, 0.9, 0.9] {
            r.render(480, v, &mut out);
            heard.extend(i16s(&out).into_iter().step_by(2).map(i32::from));
        }
        assert_eq!(*heard.last().unwrap(), 18000);
        assert!(heard.windows(2).all(|w| (w[1] - w[0]).abs() < 150));
    }

    #[test]
    fn seeking_lands_where_asked() {
        let s = song(1000, 5.0);
        let q = start(open("a", &s), None);
        let mut r = Renderer::new(q, F16, 1.0);
        let mut out = Vec::new();
        settle();
        r.render(480, 1.0, &mut out);
        r.seek(1.0);
        r.seek(2.7); // dragging: only the last one counts
        settle();
        while !matches!(r.poll_seek(), Some(SeekResult::Done(p)) if p == 2.7) {
            settle();
        }
        let (heard, _) = play_out(&mut r);
        let from = 129_600 * 2;
        assert_eq!(heard.len(), s.len() - from);
        // Past the short fade-in the samples are exact again.
        assert!(heard[2000..] == s[from + 2000..]);
    }

    #[test]
    fn a_seek_just_before_the_join_stays_in_the_current_song() {
        let (a, b) = (song(1000, 1.5), song(9000, 3.0));
        let q = start(open("a", &a), Some(open("b", &b)));
        settle(); // the queue now already holds the start of "b"
        assert!(q.lock().boundary.is_some());
        let mut r = Renderer::new(Arc::clone(&q), F16, 1.0);
        r.seek(0.5);
        settle();
        assert!(matches!(r.poll_seek(), Some(SeekResult::Done(_))));
        let (heard, joins) = play_out(&mut r);
        assert_eq!(joins, vec![("b".to_string(), RATE as usize)]);
        assert_eq!(heard.len(), RATE as usize * 2 + b.len());
        assert!(heard[RATE as usize * 2..] == b[..]);
    }

    #[test]
    fn a_called_off_next_song_is_not_played() {
        let (a, b) = (song(1000, 1.5), song(9000, 3.0));
        let q = start(open("a", &a), Some(open("b", &b)));
        settle();
        q.drop_next();
        settle();
        let mut r = Renderer::new(q, F16, 1.0);
        let (heard, joins) = play_out(&mut r);
        assert!(heard == a);
        assert!(joins.is_empty());
    }

    #[test]
    fn a_finished_song_can_be_replayed() {
        let s = song(1000, 1.0);
        let q = start(open("a", &s), None);
        let mut r = Renderer::new(q, F16, 1.0);
        play_out(&mut r);
        r.seek(0.0);
        settle();
        assert!(matches!(r.poll_seek(), Some(SeekResult::Done(_))));
        assert_eq!(play_out(&mut r).0.len(), s.len());
    }
}
