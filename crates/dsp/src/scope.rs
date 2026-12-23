//! Prepares the filtered signal for the constellation, phasor and eye views:
//! constant level, symbol timing, and optionally carrier recovery.
//!
//! The input is the channel filter's output, so the middle of the passband is
//! at 0 Hz.

use std::f64::consts::TAU;

/// Values per sample in `Scope::take`: I, Q, position within the symbol
/// (0 is the best instant to read it), frequency in Hz, and then I and Q of a
/// symbol, or NaN when no symbol was read at this sample.
pub const ROW: usize = 6;
const MAX_ROWS: usize = 4096;

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct ScopeSpec {
    /// Symbols per second.
    pub baud: f64,
    /// Phase states that the carrier recovery expects: 2, 4 or 8. 0 turns it off.
    pub order: u32,
    /// Take the timing from frequency changes instead of the envelope.
    pub fsk: bool,
}

pub struct Scope {
    spec: ScopeSpec,
    rate: f64,
    /// Symbols per sample.
    step: f64,
    n: f64,
    power: f64,
    prev: (f32, f32),
    prev_hz: f64,
    clock: f64,
    mean: f64,
    line: (f64, f64),
    prev_phase: f64,
    since: f64,
    /// A symbol instant this many samples before the previous sample.
    pending: Option<f64>,
    hist: [(f32, f32); 4],
    phase: f64,
    freq: f64,
    lock: f64,
    out: Vec<f32>,
}

impl Scope {
    pub fn new(spec: ScopeSpec, rate: f64) -> Self {
        let step = spec.baud.clamp(1.0, rate / 4.0) / rate;
        Self {
            spec,
            rate,
            step,
            n: 0.0,
            power: 0.0,
            prev: (0.0, 0.0),
            prev_hz: 0.0,
            clock: 0.0,
            mean: 0.0,
            line: (0.0, 0.0),
            prev_phase: 0.0,
            since: 0.0,
            pending: None,
            hist: [(0.0, 0.0); 4],
            phase: 0.0,
            freq: 0.0,
            lock: 0.0,
            out: Vec::new(),
        }
    }

    pub fn spec(&self) -> ScopeSpec {
        self.spec
    }

    /// Carrier found by the recovery loop, in Hz from the middle of the passband.
    pub fn carrier_hz(&self) -> f64 {
        self.freq * self.rate / TAU
    }

    /// Near 1 when the symbols sit at the expected phases, near 0 for noise.
    pub fn lock(&self) -> f64 {
        self.lock
    }

    /// Moves the collected rows to `to` and returns their number.
    pub fn take(&mut self, to: &mut [f32]) -> usize {
        let n = self.out.len().min(to.len() / ROW * ROW);
        to[..n].copy_from_slice(&self.out[..n]);
        self.out.clear();
        n / ROW
    }

    pub fn push(&mut self, i: f32, q: f32) {
        // Averages start as plain means, so that they settle at once.
        self.n += 1.0;
        let level_a = (1.0 / (0.2 * self.rate)).max(1.0 / self.n);
        let p = (i * i + q * q) as f64;
        self.power += level_a * (p - self.power);
        let g = (1.0 / (self.power + 1e-20).sqrt()) as f32;
        let x = (i * g, q * g);

        let (pi, pq) = std::mem::replace(&mut self.prev, x);
        let turn = (x.1 * pi - x.0 * pq).atan2(x.0 * pi + x.1 * pq) as f64;
        let hz = turn * self.rate / TAU;

        // The envelope, or the change of frequency, repeats with the symbols.
        // The phase of its spectral line at the symbol rate gives the timing.
        let m = if self.spec.fsk { (hz - self.prev_hz).abs() } else { (x.0 * x.0 + x.1 * x.1) as f64 };
        self.prev_hz = hz;
        let line_a = (self.step / 50.0).max(1.0 / self.n);
        self.mean += line_a * (m - self.mean);
        self.clock = (self.clock + self.step).fract();
        let (s, c) = (TAU * self.clock).sin_cos();
        let v = m - self.mean;
        self.line.0 += line_a * (v * c - self.line.0);
        self.line.1 += line_a * (v * s - self.line.1);
        // Envelope peaks are the middle of a symbol; frequency changes its edge.
        let peak = self.line.1.atan2(self.line.0) / TAU + if self.spec.fsk { 0.5 } else { 0.0 };
        let phase = (self.clock - peak).rem_euclid(1.0);

        let (s, c) = (self.phase as f32).sin_cos();
        let y = (x.0 * c + x.1 * s, x.1 * c - x.0 * s);
        self.hist.rotate_left(1);
        self.hist[3] = y;

        // One sample late, so that there are two samples on each side.
        let symbol = self.pending.take().map(|back| self.interpolate(1.0 - back));
        if let Some(z) = symbol {
            self.steer(z);
        }
        self.since += self.step;
        if self.prev_phase - phase > 0.5 && self.since > 0.5 {
            self.pending = Some((phase / self.step).clamp(0.0, 1.0));
            self.since = 0.0;
        }
        self.prev_phase = phase;
        self.phase = (self.phase + self.freq).rem_euclid(TAU);

        if self.out.len() < ROW * MAX_ROWS {
            let z = symbol.unwrap_or((f32::NAN, f32::NAN));
            self.out.extend([y.0, y.1, phase as f32, hz as f32, z.0, z.1]);
        }
    }

    /// Cubic interpolation between the two middle samples of the history.
    fn interpolate(&self, t: f64) -> (f32, f32) {
        let t = t as f32;
        let f = |a: f32, b: f32, c: f32, d: f32| {
            b + 0.5 * t * (c - a + t * (2.0 * a - 5.0 * b + 4.0 * c - d + t * (3.0 * (b - c) + d - a)))
        };
        let [a, b, c, d] = self.hist;
        (f(a.0, b.0, c.0, d.0), f(a.1, b.1, c.1, d.1))
    }

    /// Phase-locked loop, once per symbol. Raising a PSK symbol to the power
    /// of its number of states removes the data and leaves the phase error.
    fn steer(&mut self, z: (f32, f32)) {
        if self.spec.order < 2 {
            return;
        }
        let order = self.spec.order as f64;
        // Four states sit on the diagonals, two and eight start on the I axis.
        let rest = if self.spec.order == 4 { TAU / 2.0 } else { 0.0 };
        let turned = (z.1 as f64).atan2(z.0 as f64) * order - rest;
        let (s, c) = turned.sin_cos();
        // A weak symbol has an uncertain phase.
        let w = (z.0.hypot(z.1) as f64).min(1.0);
        let error = s.atan2(c) / order * w;
        self.phase += 0.15 * error;
        let limit = TAU * self.step / 4.0;
        self.freq = (self.freq + 0.01 * error * self.step).clamp(-limit, limit);
        self.lock += 0.03 * (c - self.lock);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 11718.75;

    /// Phase-shift keying with raised-cosine transitions, like PSK31.
    fn psk(order: u32, baud: f64, offset: f64, late: f64, secs: f64) -> Vec<(f32, f32)> {
        let mut seed = 1u32;
        let turn0 = if order == 4 { 0.125 } else { 0.0 };
        let states: Vec<f64> = (0..(baud * secs) as usize + 3)
            .map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                TAU * ((seed >> 16) % order) as f64 / order as f64 + TAU * turn0
            })
            .collect();
        (0..(RATE * secs) as usize)
            .map(|k| {
                let t = k as f64 / RATE * baud + late;
                let (n, w) = (t as usize, (0.25 * TAU * t.fract()).cos().powi(2));
                let i = w * states[n].cos() + (1.0 - w) * states[n + 1].cos();
                let q = w * states[n].sin() + (1.0 - w) * states[n + 1].sin();
                let (s, c) = (TAU * offset * k as f64 / RATE + 1.0).sin_cos();
                ((0.01 * (i * c - q * s)) as f32, (0.01 * (q * c + i * s)) as f32)
            })
            .collect()
    }

    fn symbols(scope: &mut Scope, x: &[(f32, f32)]) -> Vec<(f32, f32)> {
        let mut out = Vec::new();
        let mut buf = vec![0.0; ROW * MAX_ROWS];
        for part in x.chunks(500) {
            part.iter().for_each(|&(i, q)| scope.push(i, q));
            let n = scope.take(&mut buf);
            assert_eq!(n, part.len());
            out.extend(buf[..n * ROW].chunks(ROW).filter(|r| !r[4].is_nan()).map(|r| (r[4], r[5])));
        }
        out
    }

    #[test]
    fn finds_symbols_and_carrier() {
        for (order, baud, offset) in [(2, 31.25, 1.0), (2, 250.0, -9.0), (4, 500.0, 8.0), (4, 1200.0, -15.0), (8, 500.0, 2.0)] {
            for late in [0.0, 0.3, 0.7] {
                let secs = 600.0 / baud;
                let mut scope = Scope::new(ScopeSpec { baud, order, fsk: false }, RATE);
                let s = symbols(&mut scope, &psk(order, baud, offset, late, secs));
                assert!((s.len() as i64 - 600).abs() < 5, "{} symbols", s.len());
                assert!((scope.carrier_hz() - offset).abs() < 0.02 * baud, "{order} {baud}: {} Hz", scope.carrier_hz());
                assert!(scope.lock() > 0.95, "{order} {baud} {late}: lock {}", scope.lock());
                // Every late symbol is at one of the expected points.
                let turn0 = if order == 4 { TAU / 8.0 } else { 0.0 };
                let r = s[300..].iter().map(|z| z.0.hypot(z.1)).sum::<f32>() / (s.len() - 300) as f32;
                for z in &s[300..] {
                    let miss = (0..order)
                        .map(|k| {
                            let a = (TAU * k as f64 / order as f64 + turn0) as f32;
                            (z.0 / r - a.cos()).hypot(z.1 / r - a.sin())
                        })
                        .fold(9.0, f32::min);
                    assert!(miss < 0.15, "{order} {baud} {late}: {z:?} misses by {miss}");
                }
            }
        }
    }

    #[test]
    fn noise_does_not_lock() {
        let mut seed = 7u32;
        let mut r = || {
            (0..6).map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                seed as f32 / u32::MAX as f32 - 0.5
            }).sum::<f32>()
        };
        let mut scope = Scope::new(ScopeSpec { baud: 250.0, order: 4, fsk: false }, RATE);
        for _ in 0..(4.0 * RATE) as usize {
            scope.push(r(), r());
        }
        assert!(scope.lock() < 0.5, "{}", scope.lock());
    }

    #[test]
    fn frequency_keying_is_read_between_its_changes() {
        let (baud, shift) = (45.45, 85.0);
        let mut scope = Scope::new(ScopeSpec { baud, order: 0, fsk: true }, RATE);
        let (mut angle, mut f, mut seed) = (0.0f64, shift, 3u32);
        let (mut bit, mut buf) = (0, vec![0.0; ROW * MAX_ROWS]);
        let (mut good, mut all) = (0, 0);
        for k in 0..(8.0 * RATE) as usize {
            let t = k as f64 / RATE * baud + 0.4;
            if t as usize != bit {
                bit = t as usize;
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            }
            let target = if seed >> 20 & 1 == 1 { shift } else { -shift };
            f += 0.02 * (target - f);
            angle += TAU * f / RATE;
            scope.push(angle.cos() as f32, angle.sin() as f32);
            if scope.take(&mut buf) == 1 && k > (4.0 * RATE) as usize && buf[2] < 0.02 {
                all += 1;
                good += ((buf[3] as f64).abs() > 0.9 * shift) as u32;
            }
        }
        assert!(all > 100 && good == all, "{good} of {all}");
    }
}
