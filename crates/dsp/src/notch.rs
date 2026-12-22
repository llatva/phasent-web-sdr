//! Automatic notch: an adaptive filter predicts whatever is still coherent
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
