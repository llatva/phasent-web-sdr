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
    pub fn compute(&mut self, avg: f32, decay: f32) {
        let n = self.n;
        for k in 0..n {
            self.buf[k] = self.ring[(self.pos + k) & (n - 1)] * self.window[k];
        }
        self.fft.process_with_scratch(&mut self.buf, &mut self.scratch);
        let a = if self.fresh { 1.0 } else { avg };
        for k in 0..n {
            // Negative frequencies first.
            let v = db10(self.buf[(k + n / 2) & (n - 1)].norm_sqr() + 1e-17);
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
        s.compute(1.0, 0.0);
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
}
