//! Five-band audio equaliser: low shelf, three peaks, high shelf.

use std::f64::consts::TAU;

pub const BANDS: [f64; 5] = [120.0, 350.0, 900.0, 1800.0, 3200.0];

#[derive(Clone, Copy)]
struct Biquad {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
    active: bool,
}

pub struct Eq {
    bands: [Biquad; 5],
}

impl Eq {
    pub fn new() -> Self {
        let flat = Biquad { b: [1.0, 0.0, 0.0], a: [0.0; 2], z: [0.0; 2], active: false };
        Self { bands: [flat; 5] }
    }

    /// Standard "audio EQ cookbook" sections. The filter state is kept so that
    /// moving a slider does not click.
    pub fn set(&mut self, band: usize, gain_db: f64, rate: f64) {
        let Some(s) = self.bands.get_mut(band) else { return };
        let a = 10f64.powf(gain_db / 40.0);
        let w = TAU * BANDS[band].min(rate * 0.45) / rate;
        let (sn, cs) = w.sin_cos();
        let (b, d) = if band == 0 || band == 4 {
            let k = 2.0 * a.sqrt() * sn / 2.0 * std::f64::consts::SQRT_2;
            let c = if band == 0 { cs } else { -cs };
            let (p, m) = (a + 1.0, a - 1.0);
            let sg = if band == 0 { 1.0 } else { -1.0 };
            (
                [a * (p - m * c + k), sg * 2.0 * a * (m - p * c), a * (p - m * c - k)],
                [p + m * c + k, sg * -2.0 * (m + p * c), p + m * c - k],
            )
        } else {
            let al = sn / 1.6;
            ([1.0 + al * a, -2.0 * cs, 1.0 - al * a], [1.0 + al / a, -2.0 * cs, 1.0 - al / a])
        };
        s.b = b.map(|v| (v / d[0]) as f32);
        s.a = [(d[1] / d[0]) as f32, (d[2] / d[0]) as f32];
        s.active = gain_db.abs() > 0.05;
    }

    #[inline(always)]
    pub fn process(&mut self, mut x: f32) -> f32 {
        for s in self.bands.iter_mut().filter(|s| s.active) {
            let y = s.b[0] * x + s.z[0];
            s.z[0] = s.b[1] * x - s.a[0] * y + s.z[1];
            s.z[1] = s.b[2] * x - s.a[1] * y;
            x = y;
        }
        x
    }
}

impl Default for Eq {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gain_at(eq: &mut Eq, f: f64, rate: f64) -> f64 {
        let mut p = 0.0;
        for n in 0..20000 {
            let y = eq.process((TAU * f * n as f64 / rate).sin() as f32) as f64;
            if n >= 10000 {
                p += y * y;
            }
        }
        10.0 * (p / 5000.0).log10()
    }

    #[test]
    fn bands_reach_their_gain() {
        let rate = 11718.75;
        for (band, f) in [(0, 20.0), (1, 350.0), (2, 900.0), (3, 1800.0), (4, 5700.0)] {
            for db in [-12.0, 12.0] {
                let mut eq = Eq::new();
                eq.set(band, db, rate);
                let g = gain_at(&mut eq, f, rate);
                assert!((g - db).abs() < 1.0, "band {band}: wanted {db}, got {g}");
            }
        }
    }
}
