//! Waterfall rows and the spectrum trace.
//!
//! A row is a pyramid: N levels, then N/2 holding the maximum of each pair,
//! and so on down to one. The renderer picks the layer closest to one bin per
//! pixel, so narrow signals survive zooming out at a fixed cost per pixel.

use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use std::sync::Arc;

/// Level byte = (dBFS - LEVEL_MIN) / LEVEL_STEP.
pub const LEVEL_MIN: f32 = -160.0;
pub const LEVEL_STEP: f32 = 0.625;

/// Noise bandwidth of the Blackman-Harris window in bins.
const ENBW: f64 = 2.0044;

/// A signal in the spectrum: position of the strongest point and of the edges
/// that hold 99 % of the power, in bins.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Found {
    pub peak: f64,
    pub lo: f64,
    pub hi: f64,
    /// Power of the whole signal in dBFS.
    pub level: f64,
    /// Power of the noise in one bin, in dBFS.
    pub noise: f64,
}

pub struct Spectrum {
    n: usize,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    ring: Vec<Complex32>,
    pos: usize,
    buf: Vec<Complex32>,
    scratch: Vec<Complex32>,
    db: Vec<f32>,
    avg: Vec<f32>,
    peak: Vec<f32>,
    /// Mean power of about the last second, for measuring.
    mean: Vec<f32>,
    rows: u32,
    levels: Vec<u8>,
    columns: Vec<f32>,
    fresh: bool,
}

/// 10*log10(x), accurate to better than 0.001 dB and much cheaper than log10.
#[inline(always)]
fn db10(x: f32) -> f32 {
    let bits = x.to_bits();
    let e = ((bits >> 23) as i32 - 127) as f32;
    let m = f32::from_bits((bits & 0x7f_ffff) | 0x3f80_0000);
    let log2 = e + (((((0.04392850) * m - 0.40947462) * m + 1.61017468) * m - 3.52021465) * m + 5.06975330) * m - 2.79415290;
    log2 * 3.010_3
}

impl Spectrum {
    /// `n` must be a power of two.
    pub fn new(n: usize) -> Self {
        let fft = FftPlanner::new().plan_fft_forward(n);
        // Four-term Blackman-Harris: 92 dB sidelobes.
        let w = |k: usize| {
            let x = std::f64::consts::TAU * k as f64 / n as f64;
            0.35875 - 0.48829 * x.cos() + 0.14128 * (2.0 * x).cos() - 0.01168 * (3.0 * x).cos()
        };
        let sum: f64 = (0..n).map(w).sum();
        let zero = Complex32::new(0.0, 0.0);
        Self {
            n,
            window: (0..n).map(|k| (w(k) / sum) as f32).collect(),
            ring: vec![zero; n],
            pos: 0,
            buf: vec![zero; n],
            scratch: vec![zero; fft.get_inplace_scratch_len()],
            fft,
            db: vec![LEVEL_MIN; n],
            avg: vec![LEVEL_MIN; n],
            peak: vec![LEVEL_MIN; n],
            mean: vec![0.0; n],
            rows: 0,
            levels: vec![0; 2 * n],
            columns: vec![0.0; 2 * 8192],
            fresh: true,
        }
    }

    /// Adds interleaved I/Q.
    /// `gain` and `phase` correct the I/Q balance: Q' = gain*Q + phase*I.
    pub fn feed(&mut self, iq: &[f32], gain: f32, phase: f32) {
        for s in iq.chunks_exact(2) {
            self.ring[self.pos] = Complex32::new(s[0], gain * s[1] + phase * s[0]);
            self.pos = (self.pos + 1) & (self.n - 1);
        }
    }

    /// Computes a row from the newest N samples. `avg` is the weight of the
    /// new row in the trace; `decay` is the peak-hold fall in dB per row.
    /// `mean` is its weight in the average for `find`.
    pub fn compute(&mut self, avg: f32, decay: f32, mean: f32) {
        let n = self.n;
        for k in 0..n {
            self.buf[k] = self.ring[(self.pos + k) & (n - 1)] * self.window[k];
        }
        self.fft.process_with_scratch(&mut self.buf, &mut self.scratch);
        let a = if self.fresh { 1.0 } else { avg };
        self.rows += 1;
        let m = mean.max(1.0 / self.rows as f32);
        for k in 0..n {
            // Negative frequencies first.
            let p = self.buf[(k + n / 2) & (n - 1)].norm_sqr();
            self.mean[k] += m * (p - self.mean[k]);
            let v = db10(p + 1e-17);
            self.db[k] = v;
            self.avg[k] += a * (v - self.avg[k]);
            self.peak[k] = if self.fresh { v } else { (self.peak[k] - decay).max(self.avg[k]) };
            self.levels[k] = ((v - LEVEL_MIN) / LEVEL_STEP) as u8;
        }
        self.fresh = false;
        let (mut from, mut len) = (0, n);
        while len > 1 {
            let (src, dst) = self.levels.split_at_mut(from + len);
            for (d, s) in dst.iter_mut().zip(src[from..].chunks_exact(2)) {
                *d = s[0].max(s[1]);
            }
            from += len;
            len /= 2;
        }
    }

    pub fn reset_trace(&mut self) {
        self.fresh = true;
        self.reset_mean();
    }

    /// Starts the average for `find` again, for example after retuning.
    pub fn reset_mean(&mut self) {
        self.rows = 0;
    }

    /// Finds the signal nearest to `at` and measures it. Everything is in bins
    /// from the lower edge of the band; bin k is centred on k.
    ///
    /// Looks up to `reach` away. `gap` is the widest silence inside one signal,
    /// such as that between the tones of RTTY. `far` limits how much of the
    /// band is examined.
    pub fn find(&self, at: f64, reach: f64, gap: f64, far: f64) -> Option<Found> {
        let last = self.n as f64 - 1.0;
        let clamp = |v: f64| v.clamp(0.0, last) as usize;
        let (a, b) = (clamp((at - far).floor()), clamp((at + far).ceil()));
        if self.rows == 0 || b - a < 16 {
            return None;
        }
        // Noise: the mean of everything that does not stand out from the median.
        let mut all = self.mean[a..=b].to_vec();
        let half = all.len() / 2;
        let limit = 6.0 * *all.select_nth_unstable_by(half, f32::total_cmp).1;
        let (sum, count) = all.iter().filter(|p| **p <= limit).fold((0.0, 0), |(s, c), p| (s + *p as f64, c + 1));
        let noise = (sum / count as f64).max(1e-17);

        // Of everything clearly above the noise, the strongest, but distance counts:
        // a click on a weak signal should not end up on a strong neighbour.
        let score = |k: usize| {
            let far = (k as f64 - at) / reach.max(1.0);
            10.0 * (self.mean[k] as f64 / noise).log10() - 40.0 * far * far
        };
        let best = (clamp((at - reach).ceil())..=clamp((at + reach).floor())).filter(|k| self.mean[*k] as f64 > 10.0 * noise).max_by(|x, y| score(*x).total_cmp(&score(*y)))?;
        // Up the slope, in case the top is just beyond the reach.
        let mut top = best;
        while top + 1 < self.n && self.mean[top + 1] > self.mean[top] { top += 1 }
        while top > 0 && self.mean[top - 1] > self.mean[top] { top -= 1 }
        // The window's main lobe is close to a parabola in dB.
        let db = |k: usize| 10.0 * (self.mean[k] as f64 + 1e-30).log10();
        let peak = if top == 0 || top + 1 == self.n { top as f64 } else {
            let (l, c, r) = (db(top - 1), db(top), db(top + 1));
            top as f64 + (0.5 * (l - r) / (l - 2.0 * c + r)).clamp(-0.5, 0.5)
        };

        let edge = |up: bool| {
            let (mut k, mut end, mut quiet) = (top, top, 0.0);
            while quiet <= gap && if up { k < b } else { k > a } {
                k = if up { k + 1 } else { k - 1 };
                if self.mean[k] as f64 > 5.0 * noise { (end, quiet) = (k, 0.0) } else { quiet += 1.0 }
            }
            end
        };
        let (from, to) = (edge(false), edge(true));
        let part = |k: usize| (self.mean[k] as f64 - noise).max(0.0);
        let total: f64 = (from..=to).map(part).sum();
        // 99 % of the power, without the skirts of the window.
        let within = |bins: &mut dyn Iterator<Item = usize>| {
            let mut sum = 0.0;
            for k in bins {
                let p = part(k);
                if sum + p > 0.005 * total {
                    return (k as f64, (0.005 * total - sum) / p);
                }
                sum += p;
            }
            (top as f64, 0.5)
        };
        let (lo, x) = within(&mut (from..=to));
        let (hi, y) = within(&mut (from..=to).rev());
        // Power sums count the window's noise bandwidth of two bins.
        Some(Found { peak, lo: lo - 0.5 + x, hi: hi + 0.5 - y, level: 10.0 * (total / ENBW).log10(), noise: 10.0 * (noise / ENBW).log10() })
    }

    pub fn levels(&self) -> &[u8] {
        &self.levels
    }

    /// Noise floor estimate: the 30th percentile of the last row, in dBFS.
    pub fn floor(&self) -> f32 {
        let mut hist = [0u32; 256];
        for &l in &self.levels[..self.n] {
            hist[l as usize] += 1;
        }
        let mut left = (self.n as u32 * 3) / 10;
        for (l, &c) in hist.iter().enumerate() {
            if c > left {
                return LEVEL_MIN + LEVEL_STEP * l as f32;
            }
            left -= c;
        }
        0.0
    }

    /// Trace reduced to `width` pixels between two positions given as
    /// fractions of the band: average and peak pairs, in dBFS.
    pub fn columns(&mut self, start: f64, end: f64, width: usize) -> &[f32] {
        let width = width.min(self.columns.len() / 2);
        let per_px = (end - start) * self.n as f64 / width as f64;
        let last = self.n - 1;
        for x in 0..width {
            let b0 = start * self.n as f64 + x as f64 * per_px;
            let (mut a, mut p);
            if per_px < 1.0 {
                let c = (b0 + per_px / 2.0).max(0.0);
                let k = (c as usize).min(last);
                let k1 = (k + 1).min(last);
                let t = c.fract() as f32;
                a = self.avg[k] + t * (self.avg[k1] - self.avg[k]);
                p = self.peak[k] + t * (self.peak[k1] - self.peak[k]);
            } else {
                let k0 = (b0.max(0.0) as usize).min(last);
                let k1 = ((b0 + per_px).max(0.0) as usize).clamp(k0 + 1, last + 1);
                (a, p) = (LEVEL_MIN, LEVEL_MIN);
                for k in k0..k1 {
                    a = a.max(self.avg[k]);
                    p = p.max(self.peak[k]);
                }
            }
            self.columns[2 * x] = a;
            self.columns[2 * x + 1] = p;
        }
        &self.columns[..2 * width]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(n: usize, bin: f64, amp: f64) -> Vec<f32> {
        (0..n)
            .flat_map(|k| {
                let p = std::f64::consts::TAU * bin * k as f64 / n as f64;
                [(amp * p.cos()) as f32, (amp * p.sin()) as f32]
            })
            .collect()
    }

    #[test]
    fn db_approximation() {
        let mut x = 1e-16f32;
        while x < 10.0 {
            assert!((db10(x) - 10.0 * x.log10()).abs() < 0.002, "{x}: {}", db10(x));
            x *= 1.013;
        }
    }

    #[test]
    fn tone_has_right_place_and_level() {
        let n = 4096;
        let mut s = Spectrum::new(n);
        s.feed(&tone(n, 300.0, 0.1), 1.0, 0.0);
        s.compute(1.0, 0.0, 1.0);
        let k = n / 2 + 300; // positive frequencies are on the right
        assert!((s.db[k] + 20.0).abs() < 0.05, "{}", s.db[k]);
        assert!(s.db.iter().enumerate().all(|(j, &v)| j.abs_diff(k) < 5 || v < -105.0));
        // Every pyramid layer keeps the peak.
        let (mut from, mut len) = (0, n);
        while len >= 1 {
            assert_eq!(s.levels[from + k * len / n], s.levels[k]);
            from += len;
            len /= 2;
        }
        assert!(s.columns(0.0, 1.0, 100).chunks(2).any(|c| (c[0] + 20.0).abs() < 0.1));
    }

    #[test]
    fn finds_and_measures_signals() {
        let n = 8192;
        let mut s = Spectrum::new(n);
        let mut seed = 5u32;
        let mut noise = || (0..12).map(|_| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 8) as f32 / (1 << 24) as f32
        }).sum::<f32>() - 6.0;
        // Bins from the centre and amplitudes: a tone, a weaker one near it,
        // and two tones 15 bins apart that belong together.
        let tones = [(300.3, 0.01), (330.0, 0.002), (-1000.0, 0.003), (-985.0, 0.003)];
        for row in 0..20 {
            let from = row * n / 4;
            let block: Vec<f32> = (from..from + n / 4).flat_map(|k| {
                let (mut i, mut q) = (1e-3 * noise(), 1e-3 * noise());
                for (bin, a) in tones {
                    let p = std::f64::consts::TAU * bin * k as f64 / n as f64;
                    i += (a * p.cos()) as f32;
                    q += (a * p.sin()) as f32;
                }
                [i, q]
            }).collect();
            s.feed(&block, 1.0, 0.0);
            // The first row needs a full window.
            if row >= 3 {
                s.compute(0.3, 0.0, 0.05);
            }
        }
        let c = n as f64 / 2.0;
        let one = s.find(c + 310.0, 20.0, 4.0, 800.0).unwrap();
        assert!((one.peak - c - 300.3).abs() < 0.05, "{one:?}");
        assert!((one.level + 40.0).abs() < 0.3 && one.hi - one.lo < 5.0, "{one:?}");
        // Noise of variance 2e-6, shared by all bins.
        assert!((one.noise - 10.0 * (2e-6 / n as f64).log10()).abs() < 0.7, "{one:?}");
        // The nearer one wins although it is weaker.
        let near = s.find(c + 329.0, 35.0, 4.0, 800.0).unwrap();
        assert!((near.peak - c - 330.0).abs() < 0.2, "{near:?}");
        // Together or apart, depending on the gap.
        let pair = s.find(c - 990.0, 20.0, 16.0, 800.0).unwrap();
        assert!(((pair.lo + pair.hi) / 2.0 - c + 992.5).abs() < 1.0 && (pair.level + 47.4).abs() < 0.5, "{pair:?}");
        let single = s.find(c - 990.0, 20.0, 3.0, 800.0).unwrap();
        assert!(single.hi - single.lo < 6.0 && (single.peak - c + 985.0).abs() < 0.2, "{single:?}");
        assert_eq!(s.find(c + 2000.0, 50.0, 4.0, 800.0), None);
        // At the edge of the band nothing is out of range.
        s.find(0.0, 50.0, 4.0, 800.0);
        s.find(n as f64 + 5.0, 50.0, 4.0, 800.0);
    }
}
