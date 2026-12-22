//! Fractional upsampler to the sound card's rate. The ratio can be trimmed
//! while running to follow the difference between the two clocks.

use crate::fir::{kaiser, sinc};

const TAPS: usize = 24;
const PHASES: usize = 128;

pub struct Resampler {
    table: Vec<f32>,
    hist: [f32; 2 * TAPS],
    pos: usize,
    frac: f64,
    step: f64,
    nominal: f64,
}

impl Resampler {
    pub fn new(in_rate: f64, out_rate: f64) -> Self {
        let cutoff = 0.5 * (out_rate / in_rate).min(1.0) * 0.9;
        let half = TAPS as f64 / 2.0;
        let mut table = Vec::with_capacity((PHASES + 1) * TAPS);
        for p in 0..=PHASES {
            let row = (0..TAPS).map(|k| {
                // Distance from the output instant to input sample k.
                let t = k as f64 - (half - 1.0) - p as f64 / PHASES as f64;
                2.0 * cutoff * sinc(2.0 * cutoff * t) * kaiser((t / half).clamp(-1.0, 1.0), 7.0)
            });
            let row: Vec<f64> = row.collect();
            let sum: f64 = row.iter().sum();
            table.extend(row.iter().map(|v| (v / sum) as f32));
        }
        let nominal = in_rate / out_rate;
        Self { table, hist: [0.0; 2 * TAPS], pos: 0, frac: 0.0, step: nominal, nominal }
    }

    /// `trim` above 1 produces slightly more output.
    pub fn set_trim(&mut self, trim: f64) {
        self.step = self.nominal / trim.clamp(0.98, 1.02);
    }

    /// Adds one input sample; writes whatever outputs fall before the next.
    #[inline(always)]
    pub fn push(&mut self, x: f32, out: &mut [f32], n: &mut usize) {
        self.hist[self.pos] = x;
        self.hist[self.pos + TAPS] = x;
        self.pos = if self.pos + 1 == TAPS { 0 } else { self.pos + 1 };
        let h = &self.hist[self.pos..self.pos + TAPS];
        while self.frac < 1.0 {
            let p = self.frac * PHASES as f64;
            let row = p as usize;
            let a = (p - row as f64) as f32;
            let t0 = &self.table[row * TAPS..(row + 1) * TAPS];
            let t1 = &self.table[(row + 1) * TAPS..(row + 2) * TAPS];
            let mut y = 0.0;
            for k in 0..TAPS {
                y += h[k] * (t0[k] + a * (t1[k] - t0[k]));
            }
            if *n < out.len() {
                out[*n] = y;
                *n += 1;
            }
            self.frac += self.step;
        }
        self.frac -= 1.0;
    }
}
