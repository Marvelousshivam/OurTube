//! Sound processing for the native engine: a 10-band equalizer.
//!
//! The settings live in one place and carry a generation number, so the
//! render thread only rebuilds its filters when something changed. While the
//! equalizer is off (or flat) the engine skips this module entirely and the
//! bit-perfect integer path stays untouched.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

/// Band centre frequencies (Hz): the classic ISO octave bands.
pub const BANDS_HZ: [f64; 10] = [31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0];
const MAX_GAIN_DB: f32 = 12.0;
/// Octave-wide peaking bands.
const PEAK_Q: f64 = 1.41;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EqSettings {
    pub enabled: bool,
    /// Gain per band in dB, -12..12.
    pub gains_db: [f32; 10],
    /// Gain applied before the bands, in dB (negative to leave headroom for boosts).
    pub preamp_db: f32,
}

impl Default for EqSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            gains_db: [0.0; 10],
            preamp_db: 0.0,
        }
    }
}

impl EqSettings {
    /// True when the equalizer actually changes the sound.
    pub fn is_active(&self) -> bool {
        self.enabled && (self.preamp_db.abs() > 0.01 || self.gains_db.iter().any(|g| g.abs() > 0.01))
    }
}

static SETTINGS: OnceLock<Mutex<EqSettings>> = OnceLock::new();
static GENERATION: AtomicU64 = AtomicU64::new(1);

fn shared() -> &'static Mutex<EqSettings> {
    SETTINGS.get_or_init(|| Mutex::new(EqSettings::default()))
}

/// Sets the equalizer for the native engine (takes effect within one packet).
#[tauri::command]
pub fn dsp_set_eq(settings: EqSettings) {
    let mut s = settings;
    for g in s.gains_db.iter_mut() {
        *g = if g.is_finite() { g.clamp(-MAX_GAIN_DB, MAX_GAIN_DB) } else { 0.0 };
    }
    s.preamp_db = if s.preamp_db.is_finite() { s.preamp_db.clamp(-24.0, 6.0) } else { 0.0 };
    if let Ok(mut cur) = shared().lock() {
        if *cur != s {
            *cur = s;
            GENERATION.fetch_add(1, Ordering::Release);
        }
    }
}

pub fn eq_settings() -> EqSettings {
    shared().lock().map(|s| s.clone()).unwrap_or_default()
}

#[derive(Clone, Copy, Debug, Default)]
struct Coeffs {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

#[derive(Clone, Copy, Debug, Default)]
struct State {
    z1: f64,
    z2: f64,
}

enum Kind {
    LowShelf,
    Peak,
    HighShelf,
}

/// RBJ audio-EQ-cookbook biquad coefficients, normalised by a0.
fn design(kind: Kind, freq: f64, gain_db: f64, sample_rate: f64) -> Coeffs {
    // Keep every band below Nyquist (16 kHz at a 32 kHz rate, for example).
    let f = freq.min(sample_rate * 0.45);
    let a = 10f64.powf(gain_db / 40.0);
    let w0 = 2.0 * std::f64::consts::PI * f / sample_rate;
    let (sin, cos) = w0.sin_cos();
    let (b0, b1, b2, a0, a1, a2) = match kind {
        Kind::Peak => {
            let alpha = sin / (2.0 * PEAK_Q);
            (1.0 + alpha * a, -2.0 * cos, 1.0 - alpha * a, 1.0 + alpha / a, -2.0 * cos, 1.0 - alpha / a)
        }
        Kind::LowShelf => {
            // Shelf slope S = 1.
            let alpha = sin / 2.0 * 2f64.sqrt();
            let sq = 2.0 * a.sqrt() * alpha;
            (
                a * ((a + 1.0) - (a - 1.0) * cos + sq),
                2.0 * a * ((a - 1.0) - (a + 1.0) * cos),
                a * ((a + 1.0) - (a - 1.0) * cos - sq),
                (a + 1.0) + (a - 1.0) * cos + sq,
                -2.0 * ((a - 1.0) + (a + 1.0) * cos),
                (a + 1.0) + (a - 1.0) * cos - sq,
            )
        }
        Kind::HighShelf => {
            let alpha = sin / 2.0 * 2f64.sqrt();
            let sq = 2.0 * a.sqrt() * alpha;
            (
                a * ((a + 1.0) + (a - 1.0) * cos + sq),
                -2.0 * a * ((a - 1.0) + (a + 1.0) * cos),
                a * ((a + 1.0) + (a - 1.0) * cos - sq),
                (a + 1.0) - (a - 1.0) * cos + sq,
                2.0 * ((a - 1.0) - (a + 1.0) * cos),
                (a + 1.0) - (a - 1.0) * cos - sq,
            )
        }
    };
    Coeffs {
        b0: b0 / a0,
        b1: b1 / a0,
        b2: b2 / a0,
        a1: a1 / a0,
        a2: a2 / a0,
    }
}

/// The equalizer as the render thread runs it.
pub struct Equalizer {
    generation: u64,
    sample_rate: f64,
    channels: usize,
    active: bool,
    preamp: f64,
    /// Bands that aren't flat (flat bands are skipped).
    coeffs: Vec<Coeffs>,
    /// One state per band per channel.
    states: Vec<State>,
}

impl Equalizer {
    pub fn new(sample_rate: u32, channels: usize) -> Self {
        let mut eq = Self {
            generation: 0,
            sample_rate: sample_rate.max(8000) as f64,
            channels: channels.max(1),
            active: false,
            preamp: 1.0,
            coeffs: Vec::new(),
            states: Vec::new(),
        };
        eq.refresh();
        eq
    }

    /// Picks up new settings if they changed. Cheap when they didn't.
    pub fn refresh(&mut self) {
        let generation = GENERATION.load(Ordering::Acquire);
        if generation == self.generation {
            return;
        }
        self.generation = generation;
        self.apply(&eq_settings());
    }

    fn apply(&mut self, s: &EqSettings) {
        self.active = s.is_active();
        self.preamp = 10f64.powf(s.preamp_db as f64 / 20.0);
        let old = std::mem::take(&mut self.coeffs);
        self.coeffs = BANDS_HZ
            .iter()
            .zip(s.gains_db.iter())
            .enumerate()
            .filter(|(_, (_, g))| g.abs() > 0.01)
            .map(|(i, (&f, &g))| {
                let kind = match i {
                    0 => Kind::LowShelf,
                    9 => Kind::HighShelf,
                    _ => Kind::Peak,
                };
                design(kind, f, g as f64, self.sample_rate)
            })
            .collect();
        // Keep filter memory when only gains moved, so a slider drag doesn't click.
        if old.len() != self.coeffs.len() {
            self.states = vec![State::default(); self.coeffs.len() * self.channels];
        }
    }

    /// Whether processing changes the sound (otherwise callers can skip it).
    pub fn is_active(&self) -> bool {
        self.active
    }

    /// Clears filter memory (after a seek).
    pub fn reset(&mut self) {
        for s in self.states.iter_mut() {
            *s = State::default();
        }
    }

    /// Processes interleaved samples in place. Output is limited to -1..1.
    pub fn process(&mut self, samples: &mut [f32]) {
        if !self.active {
            return;
        }
        let ch = self.channels;
        let bands = self.coeffs.len();
        for (i, sample) in samples.iter_mut().enumerate() {
            let c = i % ch;
            let mut x = *sample as f64 * self.preamp;
            for b in 0..bands {
                let k = self.coeffs[b];
                let st = &mut self.states[b * ch + c];
                // Transposed direct form II.
                let y = k.b0 * x + st.z1;
                st.z1 = k.b1 * x - k.a1 * y + st.z2;
                st.z2 = k.b2 * x - k.a2 * y;
                x = y;
            }
            *sample = soft_limit(x) as f32;
        }
    }

    #[cfg(test)]
    fn with(settings: &EqSettings, sample_rate: u32, channels: usize) -> Self {
        let mut eq = Self::new(sample_rate, channels);
        eq.apply(settings);
        eq
    }
}

/// Transparent below 0.9, then a smooth knee that never exceeds 1.0.
fn soft_limit(x: f64) -> f64 {
    let a = x.abs();
    if a <= 0.9 {
        x
    } else {
        let over = (a - 0.9) / 0.1;
        x.signum() * (0.9 + 0.1 * over.tanh())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone_gain(eq: &mut Equalizer, freq: f64, rate: u32) -> f64 {
        let n = rate as usize; // one second
        let amp = 0.1;
        let mut buf: Vec<f32> = (0..n)
            .map(|i| (amp * (2.0 * std::f64::consts::PI * freq * i as f64 / rate as f64).sin()) as f32)
            .collect();
        eq.process(&mut buf);
        // Ignore the first 0.2 s while the filters settle.
        let peak = buf[n / 5..].iter().fold(0f32, |m, &v| m.max(v.abs())) as f64;
        20.0 * (peak / amp).log10()
    }

    #[test]
    fn a_boosted_band_lifts_its_frequency_and_leaves_others() {
        let mut gains = [0.0; 10];
        gains[5] = 6.0; // 1 kHz
        let s = EqSettings { enabled: true, gains_db: gains, preamp_db: 0.0 };
        let mut eq = Equalizer::with(&s, 48000, 1);
        let at_1k = tone_gain(&mut eq, 1000.0, 48000);
        eq.reset();
        let at_100 = tone_gain(&mut eq, 100.0, 48000);
        assert!((at_1k - 6.0).abs() < 0.3, "1 kHz gain {at_1k}");
        assert!(at_100.abs() < 0.5, "100 Hz gain {at_100}");
    }

    #[test]
    fn shelves_move_the_ends() {
        let mut gains = [0.0; 10];
        gains[0] = -6.0;
        gains[9] = 6.0;
        let s = EqSettings { enabled: true, gains_db: gains, preamp_db: 0.0 };
        let mut eq = Equalizer::with(&s, 44100, 1);
        let low = tone_gain(&mut eq, 20.0, 44100);
        eq.reset();
        let high = tone_gain(&mut eq, 18000.0, 44100);
        assert!(low < -4.5, "20 Hz {low}");
        assert!(high > 4.5, "18 kHz {high}");
    }

    #[test]
    fn off_or_flat_is_bit_for_bit() {
        let samples: Vec<f32> = (0..1000).map(|i| ((i as f32) * 0.37).sin() * 0.8).collect();
        for s in [
            EqSettings::default(),
            EqSettings { enabled: true, gains_db: [0.0; 10], preamp_db: 0.0 },
        ] {
            let mut eq = Equalizer::with(&s, 44100, 2);
            let mut buf = samples.clone();
            eq.process(&mut buf);
            assert_eq!(buf, samples);
            assert!(!eq.is_active());
        }
    }

    #[test]
    fn output_never_clips() {
        let s = EqSettings { enabled: true, gains_db: [12.0; 10], preamp_db: 6.0 };
        let mut eq = Equalizer::with(&s, 44100, 2);
        let mut buf: Vec<f32> = (0..44100).map(|i| ((i as f32) * 0.05).sin()).collect();
        eq.process(&mut buf);
        assert!(buf.iter().all(|v| v.abs() <= 1.0));
    }
}
