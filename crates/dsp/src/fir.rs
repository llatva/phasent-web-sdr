//! Kaiser-window FIR design and complex-input, real-tap filters.

use std::f64::consts::PI;

fn bessel_i0(x: f64) -> f64 {
    let (mut sum, mut term, mut k) = (1.0, 1.0, 1.0);
    while term > sum * 1e-12 {
        term *= (x / (2.0 * k)).powi(2);
        sum += term;
        k += 1.0;
    }
    sum
}

/// Kaiser window at position `t` in -1..=1.
pub fn kaiser(t: f64, beta: f64) -> f64 {
    bessel_i0(beta * (1.0 - t * t).max(0.0).sqrt()) / bessel_i0(beta)
}

pub fn sinc(x: f64) -> f64 {
    if x.abs() < 1e-9 { 1.0 } else { (PI * x).sin() / (PI * x) }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Window {
    Kaiser,
    Rectangular,
    Hann,
    Hamming,
    Blackman,
    BlackmanHarris,
}

impl Window {
    pub const ALL: [Window; 6] =
        [Window::Kaiser, Window::Rectangular, Window::Hann, Window::Hamming, Window::Blackman, Window::BlackmanHarris];

    pub fn from_u32(v: u32) -> Self {
        Self::ALL[v.min(5) as usize]
    }

    /// Value at position `t` in -1..=1. `beta` shapes the Kaiser window only.
    pub fn at(self, t: f64, beta: f64) -> f64 {
        let sum = |a: &[f64]| a.iter().enumerate().map(|(k, a)| a * (PI * t * k as f64).cos()).sum();
        match self {
            Window::Kaiser => kaiser(t, beta),
            Window::Rectangular => 1.0,
            Window::Hann => sum(&[0.5, 0.5]),
            Window::Hamming => sum(&[0.54, 0.46]),
            Window::Blackman => sum(&[0.42, 0.5, 0.08]),
            Window::BlackmanHarris => sum(&[0.35875, 0.48829, 0.14128, 0.01168]),
        }
    }

    /// Transition width times filter length, both relative to the sample rate.
    fn width(self, stop_db: f64) -> f64 {
        match self {
            Window::Kaiser => (stop_db - 7.95) / 14.36,
            Window::Rectangular => 0.92,
            Window::Hann => 3.1,
            Window::Hamming => 3.3,
            Window::Blackman => 5.5,
            Window::BlackmanHarris => 7.4,
        }
    }
}

/// Kaiser's formula for the shape that reaches a stopband attenuation.
pub fn kaiser_beta(stop_db: f64) -> f64 {
    if stop_db > 50.0 {
        0.1102 * (stop_db - 8.7)
    } else if stop_db > 21.0 {
        0.5842 * (stop_db - 21.0).powf(0.4) + 0.07886 * (stop_db - 21.0)
    } else {
        0.0
    }
}

/// What the user can choose about the channel filter, besides its edges.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct FilterSpec {
    pub window: Window,
    /// Stopband attenuation, for the Kaiser window only: the others have a fixed one.
    pub stop_db: f64,
    /// From passband to stopband in Hz; 0 chooses a length that suits the width.
    pub transition: f64,
}

impl Default for FilterSpec {
    fn default() -> Self {
        Self { window: Window::Kaiser, stop_db: 80.0, transition: 0.0 }
    }
}

impl FilterSpec {
    fn taps(&self, half_width: f64, rate: f64) -> usize {
        if self.transition <= 0.0 {
            // Narrow filters get steeper skirts at the price of more delay.
            return if half_width < 300.0 { 1023 } else { 511 };
        }
        let n = (self.window.width(self.stop_db) * rate / self.transition).ceil() as usize;
        n.clamp(15, MAX_CHANNEL_TAPS) | 1
    }

    /// `half_width` is the -6 dB edge in Hz.
    pub fn design(&self, taps: &mut Vec<f32>, half_width: f64, rate: f64) {
        let beta = kaiser_beta(self.stop_db);
        windowed_lowpass(taps, self.taps(half_width, rate), half_width / rate, |t| self.window.at(t, beta));
    }
}

/// Low-pass with unity DC gain. `cutoff` is the -6 dB point in cycles/sample.
pub fn lowpass(taps: &mut Vec<f32>, n: usize, cutoff: f64, beta: f64) {
    windowed_lowpass(taps, n, cutoff, |t| kaiser(t, beta));
}

fn windowed_lowpass(taps: &mut Vec<f32>, n: usize, cutoff: f64, window: impl Fn(f64) -> f64) {
    let mid = (n - 1) as f64 / 2.0;
    let h = |k: usize| {
        let t = k as f64 - mid;
        sinc(2.0 * cutoff * t) * window(t / mid.max(1.0))
    };
    let sum: f64 = (0..n).map(h).sum();
    taps.clear();
    taps.extend((0..n).map(|k| (h(k) / sum) as f32));
}

/// Gain in dB at `f` cycles/sample.
pub fn response_db(taps: &[f32], f: f64) -> f64 {
    let (mut re, mut im) = (0.0, 0.0);
    for (k, &t) in taps.iter().enumerate() {
        let (s, c) = (2.0 * PI * f * k as f64).sin_cos();
        re += t as f64 * c;
        im += t as f64 * s;
    }
    10.0 * (re * re + im * im + 1e-20).log10()
}

/// Stopband of at least 80 dB.
pub const BETA_80DB: f64 = 7.86;

/// Dot product of real taps with separate I and Q histories. Explicit lanes
/// let the compiler vectorise without relaxed floating-point rules.
#[inline]
fn dot2(taps: &[f32], i: &[f32], q: &[f32]) -> (f32, f32) {
    let (mut si, mut sq) = ([0.0f32; 4], [0.0f32; 4]);
    let n = taps.len();
    let (i, q) = (&i[..n], &q[..n]);
    let (tc, ic, qc) = (taps.chunks_exact(4), i.chunks_exact(4), q.chunks_exact(4));
    let (mut ri, mut rq) = (0.0, 0.0);
    for ((t, a), b) in tc.remainder().iter().zip(ic.remainder()).zip(qc.remainder()) {
        ri += t * a;
        rq += t * b;
    }
    for ((t, a), b) in tc.zip(ic).zip(qc) {
        for l in 0..4 {
            si[l] += t[l] * a[l];
            sq[l] += t[l] * b[l];
        }
    }
    (ri + si.iter().sum::<f32>(), rq + sq.iter().sum::<f32>())
}

/// Sample history stored twice so that any window is one contiguous slice.
struct History {
    i: Vec<f32>,
    q: Vec<f32>,
    len: usize,
    pos: usize,
}

impl History {
    fn new(len: usize) -> Self {
        Self { i: vec![0.0; 2 * len], q: vec![0.0; 2 * len], len, pos: 0 }
    }

    #[inline(always)]
    fn push(&mut self, i: f32, q: f32) {
        self.i[self.pos] = i;
        self.i[self.pos + self.len] = i;
        self.q[self.pos] = q;
        self.q[self.pos + self.len] = q;
        self.pos = if self.pos + 1 == self.len { 0 } else { self.pos + 1 };
    }

    /// The newest `n` samples.
    #[inline(always)]
    fn newest(&self, n: usize) -> (&[f32], &[f32]) {
        let end = self.pos + self.len;
        (&self.i[end - n..end], &self.q[end - n..end])
    }
}

/// Anti-alias filter and decimator. Flat and alias-free (80 dB) within
/// +-0.34 of the output rate.
pub struct Decimator {
    factor: usize,
    phase: usize,
    taps: Vec<f32>,
    hist: History,
}

impl Decimator {
    pub fn new(factor: usize) -> Self {
        let n = 16 * factor + 1;
        let mut taps = Vec::new();
        lowpass(&mut taps, n, 0.5 / factor as f64, BETA_80DB);
        Self { factor, phase: 0, taps, hist: History::new(n) }
    }

    #[inline(always)]
    pub fn push(&mut self, i: f32, q: f32) -> Option<(f32, f32)> {
        self.hist.push(i, q);
        self.phase += 1;
        if self.phase < self.factor {
            return None;
        }
        self.phase = 0;
        let (hi, hq) = self.hist.newest(self.taps.len());
        Some(dot2(&self.taps, hi, hq))
    }
}

const MAX_CHANNEL_TAPS: usize = 2047;
const FADE: u32 = 256;

/// Channel low-pass whose response can change while running. The old and new
/// filters are cross-faded so that dragging an edge does not click.
pub struct ChannelFilter {
    taps: Vec<f32>,
    old: Vec<f32>,
    fade: u32,
    hist: History,
}

impl ChannelFilter {
    pub fn new() -> Self {
        Self {
            taps: vec![1.0],
            old: Vec::with_capacity(MAX_CHANNEL_TAPS),
            fade: 0,
            hist: History::new(MAX_CHANNEL_TAPS),
        }
    }

    /// `half_width` is the -6 dB edge in Hz.
    pub fn set(&mut self, half_width: f64, rate: f64, spec: &FilterSpec) {
        std::mem::swap(&mut self.taps, &mut self.old);
        spec.design(&mut self.taps, half_width, rate);
        self.fade = FADE;
    }

    #[inline(always)]
    pub fn process(&mut self, i: f32, q: f32) -> (f32, f32) {
        self.hist.push(i, q);
        let (hi, hq) = self.hist.newest(self.taps.len());
        let new = dot2(&self.taps, hi, hq);
        if self.fade == 0 {
            return new;
        }
        self.fade -= 1;
        let (hi, hq) = self.hist.newest(self.old.len());
        let old = dot2(&self.old, hi, hq);
        let a = self.fade as f32 / FADE as f32;
        (new.0 + a * (old.0 - new.0), new.1 + a * (old.1 - new.1))
    }
}

impl Default for ChannelFilter {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn channel_filter_edges() {
        let rate = 11718.75;
        let mut taps = Vec::new();
        lowpass(&mut taps, 511, 1200.0 / rate, BETA_80DB);
        assert!(response_db(&taps, 1100.0 / rate).abs() < 0.1);
        assert!((response_db(&taps, 1200.0 / rate) + 6.0).abs() < 0.2);
        for f in (1280..5800).step_by(7) {
            assert!(response_db(&taps, f as f64 / rate) < -75.0, "{f} Hz");
        }
    }

    /// The chosen transition width is kept, and outside it each window
    /// attenuates at least as much as the app tells the user.
    #[test]
    fn windows_keep_their_specification() {
        let rate = 11718.75;
        let mut taps = Vec::new();
        for (window, stop_db, promised) in [
            (Window::Kaiser, 40.0, 39.0),
            (Window::Kaiser, 60.0, 59.0),
            (Window::Kaiser, 100.0, 98.0),
            (Window::Rectangular, 0.0, 20.0),
            (Window::Hann, 0.0, 43.0),
            (Window::Hamming, 0.0, 51.0),
            (Window::Blackman, 0.0, 73.0),
            (Window::BlackmanHarris, 0.0, 100.0),
        ] {
            for transition in [100.0, 400.0] {
                let spec = FilterSpec { window, stop_db, transition };
                spec.design(&mut taps, 1200.0, rate);
                let worst = (0..4600)
                    .map(|k| 1200.0 + 0.5 * transition * 1.1 + k as f64)
                    .filter(|f| *f < rate / 2.0)
                    .map(|f| response_db(&taps, f / rate))
                    .fold(-999.0, f64::max);
                assert!(worst < -promised, "{window:?} {transition} Hz: {worst:.1} dB with {} taps", taps.len());
                let passband = response_db(&taps, (1200.0 - 0.55 * transition) / rate);
                assert!(passband.abs() < 1.0, "{window:?}: {passband:.2} dB in the passband");
            }
        }
    }

    #[test]
    fn decimator_is_flat_and_alias_free() {
        for factor in [2, 4, 8] {
            let d = Decimator::new(factor);
            let edge = 0.34 / factor as f64;
            assert!(response_db(&d.taps, edge).abs() < 0.2);
            let mut f = 1.0 / factor as f64 - edge;
            while f < 0.5 {
                assert!(response_db(&d.taps, f) < -75.0, "factor {factor}, {f}");
                f += 0.001;
            }
        }
    }
}
