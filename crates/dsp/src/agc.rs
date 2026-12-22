//! AGC with lookahead: gain falls before a strong signal reaches the output.

const LOOKAHEAD_MAX: usize = 128;

pub struct Agc {
    enabled: bool,
    manual_gain: f32,
    target: f32,
    env: f32,
    hang: u32,
    hang_len: u32,
    release: f32,
    attack: f32,
    gain: f32,
    delay: [f32; LOOKAHEAD_MAX],
    len: usize,
    pos: usize,
}

/// 60 dB, so an empty band is not lifted to full volume.
const MAX_GAIN: f32 = 1000.0;

impl Agc {
    pub fn new(rate: f64) -> Self {
        let len = ((rate * 0.004) as usize).clamp(8, LOOKAHEAD_MAX);
        Self {
            enabled: true,
            manual_gain: 100.0,
            target: 0.25,
            env: 0.0,
            hang: 0,
            hang_len: 0,
            release: 0.0,
            // Settle to about 2 % within the lookahead time.
            attack: 1.0 - (-4.0 / len as f32).exp(),
            gain: 1.0,
            delay: [0.0; LOOKAHEAD_MAX],
            len,
            pos: 0,
        }
    }

    /// `release_ms` of zero selects the manual gain.
    pub fn set(&mut self, release_ms: f64, manual_db: f64, rate: f64) {
        self.enabled = release_ms > 0.0;
        self.manual_gain = 10f64.powf(manual_db / 20.0) as f32;
        if self.enabled {
            self.release = (-1000.0 / (release_ms * rate)).exp() as f32;
            self.hang_len = (rate * release_ms / 1000.0 * 0.5) as u32;
        }
    }

    /// `level` is the signal magnitude that sets the gain.
    #[inline(always)]
    pub fn process(&mut self, x: f32, level: f32) -> f32 {
        let delayed = std::mem::replace(&mut self.delay[self.pos], x);
        self.pos = if self.pos + 1 == self.len { 0 } else { self.pos + 1 };
        let want = if self.enabled {
            if level >= self.env {
                self.env = level;
                self.hang = self.hang_len;
            } else if self.hang > 0 {
                self.hang -= 1;
            } else {
                self.env *= self.release;
            }
            (self.target / self.env.max(1e-9)).min(MAX_GAIN)
        } else {
            self.manual_gain
        };
        self.gain += self.attack * (want - self.gain);
        delayed * self.gain
    }
}
