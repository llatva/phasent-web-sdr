//! Notches against whistles.
//!
//! The automatic one: an adaptive filter predicts whatever is still coherent
//! some milliseconds later (whistles, carriers) and subtracts it. Speech and
//! noise change too fast to be predicted.

const TAPS: usize = 64;

pub struct Notch {
    enabled: bool,
    wr: [f32; TAPS],
    wi: [f32; TAPS],
    xr: Vec<f32>,
    xi: Vec<f32>,
    len: usize,
    pos: usize,
    power: f32,
    mu: f32,
    leak: f32,
}

impl Notch {
    pub fn new(rate: f64) -> Self {
        let len = (rate * 0.008) as usize + TAPS;
        Self {
            enabled: false,
            wr: [0.0; TAPS],
            wi: [0.0; TAPS],
            xr: vec![0.0; 2 * len],
            xi: vec![0.0; 2 * len],
            len,
            pos: 0,
            power: 0.0,
            mu: (15.0 / rate) as f32,
            leak: (1.0 - 0.1 / rate) as f32,
        }
    }

    pub fn set(&mut self, on: bool) {
        if on && !self.enabled {
            self.wr = [0.0; TAPS];
            self.wi = [0.0; TAPS];
        }
        self.enabled = on;
    }

    #[inline(always)]
    pub fn process(&mut self, i: f32, q: f32) -> (f32, f32) {
        if !self.enabled {
            return (i, q);
        }
        // Mirrored history; the oldest TAPS samples form the filter input.
        let h = self.pos;
        let (xr, xi) = (&self.xr[h..h + TAPS], &self.xi[h..h + TAPS]);
        let (mut yr, mut yi) = ([0.0f32; 4], [0.0f32; 4]);
        for k in (0..TAPS).step_by(4) {
            for l in 0..4 {
                let (a, b, c, d) = (self.wr[k + l], self.wi[k + l], xr[k + l], xi[k + l]);
                yr[l] += a * c - b * d;
                yi[l] += a * d + b * c;
            }
        }
        let (er, ei) = (i - yr.iter().sum::<f32>(), q - yi.iter().sum::<f32>());
        self.power += 0.01 * (i * i + q * q - self.power);
        let g = self.mu / (self.power * TAPS as f32 + 1e-12);
        let (gr, gi) = (g * er, g * ei);
        for k in 0..TAPS {
            // w += g * e * conj(x)
            self.wr[k] = self.wr[k] * self.leak + gr * xr[k] + gi * xi[k];
            self.wi[k] = self.wi[k] * self.leak + gi * xr[k] - gr * xi[k];
        }
        for at in [self.pos, self.pos + self.len] {
            self.xr[at] = i;
            self.xi[at] = q;
        }
        self.pos = if self.pos + 1 == self.len { 0 } else { self.pos + 1 };
        (er, ei)
    }
}

/// A notch at a frequency chosen by hand: a zero on the frequency and a pole
/// next to it, twice, so that a slightly wrong frequency is still suppressed.
pub struct ManualNotch {
    zero: (f32, f32),
    pole: (f32, f32),
    gain: f32,
    state: [(f32, f32); 3],
}

impl ManualNotch {
    pub fn new() -> Self {
        Self { zero: (1.0, 0.0), pole: (0.0, 0.0), gain: 1.0, state: [(0.0, 0.0); 3] }
    }

    /// `hz` from the middle of the passband; `width` between the points 3 dB down.
    pub fn set(&mut self, hz: f64, width: f64, rate: f64) {
        let (s, c) = (std::f64::consts::TAU * hz / rate).sin_cos();
        // Each of the two stages is 1.5 dB down at the edges.
        let r = (-0.642 * std::f64::consts::PI * width / rate).exp();
        self.zero = (c as f32, s as f32);
        self.pole = ((r * c) as f32, (r * s) as f32);
        self.gain = (0.5 * (1.0 + r)) as f32;
    }

    #[inline(always)]
    pub fn process(&mut self, i: f32, q: f32) -> (f32, f32) {
        let mul = |a: (f32, f32), b: (f32, f32)| (a.0 * b.0 - a.1 * b.1, a.0 * b.1 + a.1 * b.0);
        let mut x = (i, q);
        for k in 0..2 {
            // y = g (x - zero x') + pole y'; the output of one stage feeds the next.
            let (z, p) = (mul(self.zero, self.state[k]), mul(self.pole, self.state[k + 1]));
            let y = (self.gain * (x.0 - z.0) + p.0, self.gain * (x.1 - z.1) + p.1);
            self.state[k] = x;
            x = y;
        }
        self.state[2] = x;
        x
    }
}

impl Default for ManualNotch {
    fn default() -> Self {
        Self::new()
    }
}
