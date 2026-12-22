//! Spectral noise reduction for the demodulated audio.
//!
//! Overlapping 44 ms frames (75 % overlap). The noise level of every bin is
//! tracked with a speech-presence estimate, so it also adapts while someone
//! talks, and a Wiener gain with decision-directed smoothing avoids the
//! "musical" artefacts of plain spectral subtraction.

use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use std::sync::Arc;

pub struct Denoiser {
    /// Lowest gain: how far noise is turned down. 1 means off.
    floor: f32,
    n: usize,
    hop: usize,
    forward: Arc<dyn Fft<f32>>,
    inverse: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    input: Vec<f32>,
    output: Vec<f32>,
    level: Vec<f32>,
    pos: usize,
    count: usize,
    buf: Vec<Complex32>,
    scratch: Vec<Complex32>,
    noise: Vec<f32>,
    presence: Vec<f32>,
    /// Smoothed power and its minimum in this and the previous second.
    smooth: Vec<f32>,
    low: Vec<f32>,
    low_before: Vec<f32>,
    clean: Vec<f32>,
    frames: u32,
    filled: u32,
}

impl Denoiser {
    pub fn new(rate: f64) -> Self {
        let n = ((rate * 0.044) as usize).next_power_of_two();
        let mut planner = FftPlanner::new();
        let (forward, inverse) = (planner.plan_fft_forward(n), planner.plan_fft_inverse(n));
        let zero = Complex32::new(0.0, 0.0);
        let scratch = forward.get_inplace_scratch_len().max(inverse.get_inplace_scratch_len());
        Self {
            floor: 1.0,
            n,
            hop: n / 4,
            forward,
            inverse,
            // Square-root Hann, used before and after.
            window: (0..n).map(|k| (std::f32::consts::PI * k as f32 / n as f32).sin()).collect(),
            input: vec![0.0; n],
            output: vec![0.0; n],
            level: vec![0.0; n],
            pos: 0,
            count: 0,
            buf: vec![zero; n],
            scratch: vec![zero; scratch],
            noise: vec![0.0; n / 2 + 1],
            presence: vec![0.0; n / 2 + 1],
            smooth: vec![0.0; n / 2 + 1],
            low: vec![f32::MAX; n / 2 + 1],
            low_before: vec![f32::MAX; n / 2 + 1],
            clean: vec![0.0; n / 2 + 1],
            frames: 0,
            filled: 0,
        }
    }

    /// Reduction in dB; 0 turns it off and removes the delay.
    pub fn set(&mut self, db: f64) {
        if self.floor == 1.0 && db > 0.0 {
            for v in [&mut self.input, &mut self.output, &mut self.level, &mut self.presence, &mut self.smooth, &mut self.clean] {
                v.fill(0.0);
            }
            self.low.fill(f32::MAX);
            self.low_before.fill(f32::MAX);
            (self.frames, self.filled) = (0, 0);
        }
        self.floor = 10f64.powf(-db.max(0.0) / 20.0) as f32;
    }

    /// `level` controls the AGC later on and is delayed with the audio.
    #[inline(always)]
    pub fn process(&mut self, x: f32, level: f32) -> (f32, f32) {
        if self.floor == 1.0 {
            return (x, level);
        }
        let p = self.pos;
        let y = std::mem::take(&mut self.output[p]);
        let l = std::mem::replace(&mut self.level[p], level);
        self.input[p] = x;
        self.pos = (p + 1) & (self.n - 1);
        self.count += 1;
        if self.count >= self.hop {
            self.count = 0;
            self.frame();
        }
        (y, l)
    }

    fn frame(&mut self) {
        let (n, half) = (self.n, self.n / 2);
        for k in 0..n {
            let x = self.input[(self.pos + k) & (n - 1)];
            self.buf[k] = Complex32::new(x * self.window[k], 0.0);
        }
        self.forward.process_with_scratch(&mut self.buf, &mut self.scratch);
        self.filled = self.filled.saturating_add(1);
        if self.filled < 4 {
            // Still partly empty: such a frame says nothing about the noise.
            return;
        }
        // Learn quickly at the start, then follow slowly.
        self.frames = self.frames.saturating_add(1);
        let learning = self.frames <= 16;
        if self.frames % 96 == 0 {
            std::mem::swap(&mut self.low, &mut self.low_before);
            self.low.fill(f32::MAX);
        }
        const PRIOR: f32 = 31.6; // 15 dB, the usual assumption for speech
        for k in 0..=half {
            let p = self.buf[k].norm_sqr();
            if learning {
                let a = 1.0 / self.frames as f32;
                self.noise[k] += a * (p - self.noise[k]);
            }
            self.smooth[k] += if self.frames == 1 { p } else { 0.4 * (p - self.smooth[k]) };
            self.low[k] = self.low[k].min(self.smooth[k]);
            // The average of steady noise is at most about 20 times this minimum.
            // Without the cap, a keyed signal present at the start is taken for
            // noise. The smoothing is short enough to see gaps between dots.
            let cap = 20.0 * self.low[k].min(self.low_before[k]);
            let mut noise = self.noise[k].min(cap).max(1e-20);
            if self.smooth[k] < noise / 8.0 {
                // Far too high: a signal that has just stopped was included.
                noise *= 0.5;
            }
            let post = p / noise;
            let mut speech = 1.0 / (1.0 + (1.0 + PRIOR) * (-post * PRIOR / (1.0 + PRIOR)).exp());
            self.presence[k] = 0.95 * self.presence[k] + 0.05 * speech;
            if self.presence[k] > 0.99 {
                // Never lock up completely if the noise jumps to a new level.
                speech = speech.min(0.99);
            }
            if !learning {
                self.noise[k] = 0.9 * noise + 0.1 * (speech * noise + (1.0 - speech) * p);
            }
            let prior = 0.96 * self.clean[k] / noise + 0.04 * (post - 1.0).max(0.0);
            let wiener = prior / (1.0 + prior);
            self.clean[k] = wiener * wiener * p;
            let g = wiener.max(self.floor);
            self.buf[k] *= g;
            if k > 0 && k < half {
                self.buf[n - k] = self.buf[k].conj();
            }
        }
        self.inverse.process_with_scratch(&mut self.buf, &mut self.scratch);
        // Squared window at 75 % overlap sums to 2.
        let scale = 0.5 / n as f32;
        for k in 0..n {
            self.output[(self.pos + k) & (n - 1)] += self.buf[k].re * self.window[k] * scale;
        }
    }
}
