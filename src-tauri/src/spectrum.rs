//! Live spectrum for the visualizers while the native DAC engine plays.
//!
//! The DAC engine bypasses the webview's audio graph, so the web app's
//! AnalyserNode hears nothing. This module takes the decoded samples, keeps the
//! last 2048 (mono), and about 30 times a second turns them into 32
//! log-spaced band levels (40 Hz - 16 kHz, 0.0-1.0) with the same scale the
//! web analyser uses, so visualizers look the same in both engines.

use serde::Serialize;

pub const BANDS: usize = 32;
const FFT_SIZE: usize = 2048;
const MIN_HZ: f32 = 40.0;
const MAX_HZ: f32 = 16_000.0;
/// dB range mapped to 0..1 (matches the web analyser's min/maxDecibels).
const MIN_DB: f32 = -85.0;
const MAX_DB: f32 = -20.0;
const UPDATES_PER_SEC: u32 = 30;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BandsFrame {
    pub session_id: u64,
    pub bands: Vec<f32>,
    /// Overall loudness 0..1 (RMS of the window, on the same dB scale).
    pub level: f32,
}

pub struct Analyzer {
    sample_rate: u32,
    ring: Vec<f32>,
    write: usize,
    filled: usize,
    since_emit: u32,
    window: Vec<f32>,
    re: Vec<f32>,
    im: Vec<f32>,
}

impl Analyzer {
    pub fn new(sample_rate: u32) -> Self {
        let window = (0..FFT_SIZE)
            .map(|i| {
                0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE as f32 - 1.0)).cos()
            })
            .collect();
        Self {
            sample_rate: sample_rate.max(8000),
            ring: vec![0.0; FFT_SIZE],
            write: 0,
            filled: 0,
            since_emit: 0,
            window,
            re: vec![0.0; FFT_SIZE],
            im: vec![0.0; FFT_SIZE],
        }
    }

    /// Discards history, e.g. after a seek.
    pub fn reset(&mut self) {
        self.ring.iter_mut().for_each(|s| *s = 0.0);
        self.write = 0;
        self.filled = 0;
        self.since_emit = 0;
    }

    /// Feeds interleaved samples. Returns a frame when one is due.
    pub fn push_interleaved(&mut self, samples: &[f32], channels: usize) -> Option<(Vec<f32>, f32)> {
        let channels = channels.max(1);
        let frames = samples.len() / channels;
        for f in 0..frames {
            let base = f * channels;
            let mono = samples[base..base + channels].iter().sum::<f32>() / channels as f32;
            self.ring[self.write] = mono;
            self.write = (self.write + 1) % FFT_SIZE;
        }
        self.filled = (self.filled + frames).min(FFT_SIZE);
        self.since_emit += frames as u32;
        if self.filled < FFT_SIZE || self.since_emit < self.sample_rate / UPDATES_PER_SEC {
            return None;
        }
        self.since_emit = 0;
        Some(self.compute())
    }

    fn compute(&mut self) -> (Vec<f32>, f32) {
        // Oldest sample first, windowed.
        let mut sum_sq = 0.0f32;
        for i in 0..FFT_SIZE {
            let s = self.ring[(self.write + i) % FFT_SIZE];
            sum_sq += s * s;
            self.re[i] = s * self.window[i];
            self.im[i] = 0.0;
        }
        fft(&mut self.re, &mut self.im);

        // Magnitude scaled like Web Audio's AnalyserNode (|X| / N).
        let bin_hz = self.sample_rate as f32 / FFT_SIZE as f32;
        let nyquist_bin = FFT_SIZE / 2;
        let mut bands = vec![0.0f32; BANDS];
        let ratio = (MAX_HZ / MIN_HZ).ln();
        for (b, out) in bands.iter_mut().enumerate() {
            let lo_hz = MIN_HZ * (ratio * b as f32 / BANDS as f32).exp();
            let hi_hz = MIN_HZ * (ratio * (b + 1) as f32 / BANDS as f32).exp();
            // Bins whose centre falls inside the band. Low bands are narrower
            // than one bin, so they read the spectrum at their centre
            // frequency instead (linear between the two nearest bins); this
            // keeps every band distinct rather than several sharing a bin.
            let lo = ((lo_hz / bin_hz).ceil() as usize).max(1);
            let hi = ((hi_hz / bin_hz).ceil() as usize).min(nyquist_bin);
            let mag_at = |k: usize| {
                (self.re[k] * self.re[k] + self.im[k] * self.im[k]).sqrt() / FFT_SIZE as f32
            };
            let peak = if lo < hi {
                (lo..hi).map(mag_at).fold(0.0f32, f32::max)
            } else {
                let centre = (lo_hz * hi_hz).sqrt() / bin_hz;
                let k0 = (centre.floor() as usize).clamp(1, nyquist_bin - 1);
                let frac = (centre - k0 as f32).clamp(0.0, 1.0);
                mag_at(k0) * (1.0 - frac) + mag_at(k0 + 1) * frac
            };
            *out = db_to_unit(20.0 * (peak + 1e-12).log10());
        }
        let rms = (sum_sq / FFT_SIZE as f32).sqrt();
        let level = db_to_unit(20.0 * (rms + 1e-12).log10() - 12.0);
        (bands, level)
    }
}

fn db_to_unit(db: f32) -> f32 {
    ((db - MIN_DB) / (MAX_DB - MIN_DB)).clamp(0.0, 1.0)
}

/// In-place iterative radix-2 FFT. `re.len()` must be a power of two.
fn fft(re: &mut [f32], im: &mut [f32]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let ang = -2.0 * std::f32::consts::PI / len as f32;
        let (w_re, w_im) = (ang.cos(), ang.sin());
        for start in (0..n).step_by(len) {
            let (mut cur_re, mut cur_im) = (1.0f32, 0.0f32);
            for k in 0..len / 2 {
                let a = start + k;
                let b = a + len / 2;
                let t_re = re[b] * cur_re - im[b] * cur_im;
                let t_im = re[b] * cur_im + im[b] * cur_re;
                re[b] = re[a] - t_re;
                im[b] = im[a] - t_im;
                re[a] += t_re;
                im[a] += t_im;
                let next_re = cur_re * w_re - cur_im * w_im;
                cur_im = cur_re * w_im + cur_im * w_re;
                cur_re = next_re;
            }
        }
        len <<= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hz: f32, rate: u32, secs: f32) -> Vec<f32> {
        (0..(rate as f32 * secs) as usize)
            .map(|i| 0.5 * (2.0 * std::f32::consts::PI * hz * i as f32 / rate as f32).sin())
            .collect()
    }

    fn loudest_band(hz: f32) -> usize {
        let rate = 44_100;
        let mut a = Analyzer::new(rate);
        let mut last = None;
        for chunk in tone(hz, rate, 0.5).chunks(512) {
            if let Some(frame) = a.push_interleaved(chunk, 1) {
                last = Some(frame);
            }
        }
        let (bands, level) = last.expect("a frame after half a second");
        assert!(level > 0.5, "a half-scale tone should read loud, got {level}");
        bands
            .iter()
            .enumerate()
            .max_by(|x, y| x.1.partial_cmp(y.1).unwrap())
            .unwrap()
            .0
    }

    #[test]
    fn a_tone_lights_the_band_that_holds_its_frequency() {
        let ratio = (MAX_HZ / MIN_HZ).ln();
        for hz in [100.0f32, 1_000.0, 8_000.0] {
            let expected = ((hz / MIN_HZ).ln() / ratio * BANDS as f32).floor() as usize;
            let got = loudest_band(hz);
            assert!(
                got.abs_diff(expected) <= 1,
                "{hz} Hz: loudest band {got}, expected about {expected}"
            );
        }
    }

    #[test]
    fn silence_reads_as_zero() {
        let mut a = Analyzer::new(48_000);
        let silent = vec![0.0f32; 48_000];
        let mut frame = None;
        for chunk in silent.chunks(480) {
            if let Some(f) = a.push_interleaved(chunk, 2) {
                frame = Some(f);
            }
        }
        let (bands, level) = frame.expect("frames arrive for silence too");
        assert!(bands.iter().all(|b| *b == 0.0));
        assert_eq!(level, 0.0);
    }
}
