//! Corrections on the raw stream: DC removal and I/Q gain/phase balance.

pub struct FrontEnd {
    dc_i: f32,
    dc_q: f32,
    dc_a: f32,
    gain: f32,
    phase: f32,
    auto: bool,
    block: u32,
    n: u32,
    ii: f64,
    qq: f64,
    iq: f64,
    clipped: bool,
}

impl FrontEnd {
    pub fn new(rate: f64) -> Self {
        Self {
            dc_i: 0.0,
            dc_q: 0.0,
            dc_a: (std::f64::consts::TAU * 15.0 / rate) as f32,
            gain: 1.0,
            phase: 0.0,
            auto: true,
            block: (rate / 2.0) as u32,
            n: 0,
            ii: 0.0,
            qq: 0.0,
            iq: 0.0,
            clipped: false,
        }
    }

    /// Automatic correction, or a fixed one: `gain_db` more Q, and Q moved by
    /// `phase_deg` against I.
    pub fn set_balance(&mut self, auto: bool, gain_db: f64, phase_deg: f64) {
        self.auto = auto;
        if !auto {
            let p = phase_deg.to_radians();
            self.gain = (10f64.powf(gain_db / 20.0) / p.cos()) as f32;
            self.phase = -p.tan() as f32;
        }
    }

    /// The correction in use, as the factors in Q' = gain*Q + phase*I.
    pub fn balance(&self) -> (f32, f32) {
        (self.gain, self.phase)
    }

    #[inline(always)]
    pub fn process(&mut self, i: f32, q: f32) -> (f32, f32) {
        self.dc_i += self.dc_a * (i - self.dc_i);
        self.dc_q += self.dc_a * (q - self.dc_q);
        let clip = i.abs().max(q.abs()) > 0.999;
        let (i, q) = (i - self.dc_i, q - self.dc_q);
        if self.auto {
            self.clipped |= clip;
            self.ii += (i * i) as f64;
            self.qq += (q * q) as f64;
            self.iq += (i * q) as f64;
            self.n += 1;
            if self.n == self.block {
                self.estimate();
            }
        }
        (i, self.gain * q + self.phase * i)
    }

    /// Blind estimate: received signals are circular, so I and Q should have
    /// equal power and no correlation. For Q measured as g(Q cos p + I sin p)
    /// this gives the correction Q' = gain*Q + phase*I below.
    fn estimate(&mut self) {
        // Below about 2 LSB rms (16-bit) quantisation dominates.
        let floor = 4e-9 * self.block as f64;
        if !self.clipped && self.ii > floor && self.qq > floor {
            let s = self.iq / self.ii;
            let c2 = self.qq / self.ii - s * s;
            if c2 > 0.25 && c2 < 4.0 && s.abs() < 0.5 {
                let gain = 1.0 / c2.sqrt();
                self.gain += 0.15 * (gain as f32 - self.gain);
                self.phase += 0.15 * ((-s * gain) as f32 - self.phase);
            }
        }
        (self.n, self.ii, self.qq, self.iq, self.clipped) = (0, 0.0, 0.0, 0.0, false);
    }
}
