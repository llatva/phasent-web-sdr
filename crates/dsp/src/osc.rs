//! Complex oscillator, used as frequency shifter and beat oscillator.

use std::f64::consts::TAU;

pub struct Osc {
    re: f32,
    im: f32,
    step_re: f32,
    step_im: f32,
}

impl Osc {
    pub fn new() -> Self {
        Self { re: 1.0, im: 0.0, step_re: 1.0, step_im: 0.0 }
    }

    /// Changes frequency without a phase jump.
    pub fn set_freq(&mut self, hz: f64, rate: f64) {
        let w = TAU * hz / rate;
        self.step_re = w.cos() as f32;
        self.step_im = w.sin() as f32;
    }

    /// Multiplies one sample by the oscillator and advances it.
    #[inline(always)]
    pub fn mix(&mut self, i: f32, q: f32) -> (f32, f32) {
        let out = (i * self.re - q * self.im, i * self.im + q * self.re);
        let re = self.re * self.step_re - self.im * self.step_im;
        self.im = self.re * self.step_im + self.im * self.step_re;
        self.re = re;
        out
    }

    /// Removes accumulated amplitude error. Call once per block.
    pub fn normalize(&mut self) {
        let g = 1.0 / (self.re * self.re + self.im * self.im).sqrt();
        self.re *= g;
        self.im *= g;
    }
}

impl Default for Osc {
    fn default() -> Self {
        Self::new()
    }
}
