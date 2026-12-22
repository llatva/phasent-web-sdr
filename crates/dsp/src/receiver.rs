//! The complete receive chain: raw I/Q in, audio at the sound card's rate out.
//!
//! The front oscillator moves the *centre of the passband* to 0 Hz, so one
//! symmetric real-tap filter serves every mode and the passband can be moved
//! without redesigning it. A second oscillator restores the dial frequency to
//! 0 Hz (or to the CW pitch) after filtering.

use crate::{
    agc::Agc,
    eq::Eq,
    fir::{ChannelFilter, Decimator},
    frontend::FrontEnd,
    osc::Osc,
    resample::Resampler,
};
use std::f64::consts::TAU;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u32)]
pub enum Mode {
    Usb = 0,
    Lsb = 1,
    Cw = 2,
    Am = 3,
    Sam = 4,
    Nfm = 5,
}

impl Mode {
    pub fn from_u32(v: u32) -> Self {
        [Mode::Usb, Mode::Lsb, Mode::Cw, Mode::Am, Mode::Sam, Mode::Nfm][v.min(5) as usize]
    }

    fn target_rate(self) -> f64 {
        match self {
            Mode::Usb | Mode::Lsb | Mode::Cw => 11718.75,
            _ => 23437.5,
        }
    }
}

/// Carrier-tracking loop for synchronous AM.
struct Pll {
    phase: f32,
    freq: f32,
    max: f32,
    kp: f32,
    ki: f32,
    amp: f32,
    lock_i: f32,
    lock_q: f32,
    a: f32,
    locked: bool,
}

impl Pll {
    fn new(rate: f64) -> Self {
        let wn = TAU * 20.0 / rate;
        Self {
            phase: 0.0,
            freq: 0.0,
            max: (TAU * 300.0 / rate) as f32,
            kp: (1.414 * wn) as f32,
            ki: (wn * wn) as f32,
            amp: 0.0,
            lock_i: 0.0,
            lock_q: 0.0,
            a: (1.0 / (0.05 * rate)) as f32,
            locked: false,
        }
    }

    /// Returns the in-phase part when locked, otherwise the envelope.
    #[inline(always)]
    fn process(&mut self, i: f32, q: f32, mag: f32) -> f32 {
        let (s, c) = self.phase.sin_cos();
        let (ri, rq) = (i * c + q * s, q * c - i * s);
        self.amp += self.a * (mag - self.amp);
        let err = (rq / self.amp.max(1e-9)).clamp(-1.0, 1.0);
        self.freq = (self.freq + self.ki * err).clamp(-self.max, self.max);
        self.phase += self.freq + self.kp * err;
        if self.phase.abs() > std::f32::consts::PI {
            self.phase -= self.phase.signum() * std::f32::consts::TAU;
        }
        // The averaged I part only stands above |Q| while the carrier is held.
        self.lock_i += self.a * (ri - self.lock_i);
        self.lock_q += self.a * (rq.abs() - self.lock_q);
        let ratio = self.lock_i / (self.lock_i.abs() + self.lock_q + 1e-12);
        self.locked = ratio > if self.locked { 0.6 } else { 0.75 };
        if self.locked { ri } else { mag }
    }
}

/// Everything that depends on the intermediate rate.
struct Channel {
    rate: f64,
    decim: Decimator,
    filter: ChannelFilter,
    back: Osc,
    pll: Pll,
    agc: Agc,
    eq: Eq,
    resampler: Resampler,
    carrier: f32,
    prev: (f32, f32),
    deemph: f32,
}

pub struct Receiver {
    rate: f64,
    out_rate: f64,
    front: FrontEnd,
    osc: Osc,
    ch: Channel,
    mode: Mode,
    offset: f64,
    lo: f64,
    hi: f64,
    pitch: f64,
    agc_release: f64,
    agc_manual: f64,
    eq_gains: [f64; 5],
    volume: f32,
    vol_now: f32,
    trim: f64,
    power: f32,
    smeter: f32,
    squelch: f32,
    open: bool,
    hang: u32,
    gate: f32,
}

impl Channel {
    fn new(rate: f64, out_rate: f64, mode: Mode) -> Self {
        let factor = (rate / mode.target_rate()).round().max(1.0) as usize;
        let low = rate / factor as f64;
        Self {
            rate: low,
            decim: Decimator::new(factor),
            filter: ChannelFilter::new(),
            back: Osc::new(),
            pll: Pll::new(low),
            agc: Agc::new(low),
            eq: Eq::new(),
            resampler: Resampler::new(low, out_rate),
            carrier: 0.0,
            prev: (0.0, 0.0),
            deemph: 0.0,
        }
    }
}

impl Receiver {
    pub fn new(rate: f64, out_rate: f64) -> Self {
        let mode = Mode::Usb;
        let mut r = Self {
            rate,
            out_rate,
            front: FrontEnd::new(rate),
            osc: Osc::new(),
            ch: Channel::new(rate, out_rate, mode),
            mode,
            offset: 0.0,
            lo: 200.0,
            hi: 2800.0,
            pitch: 700.0,
            agc_release: 300.0,
            agc_manual: 40.0,
            eq_gains: [0.0; 5],
            volume: 0.5,
            vol_now: 0.0,
            trim: 1.0,
            power: 0.0,
            smeter: 0.0,
            squelch: 0.0,
            open: true,
            hang: 0,
            gate: 1.0,
        };
        r.apply_channel();
        r
    }

    /// Reapplies all settings after the channel has been rebuilt.
    fn apply_channel(&mut self) {
        self.apply_filter();
        self.apply_osc();
        self.ch.agc.set(self.agc_release, self.agc_manual, self.ch.rate);
        for (b, g) in self.eq_gains.iter().enumerate() {
            self.ch.eq.set(b, *g, self.ch.rate);
        }
        self.ch.resampler.set_trim(self.trim);
    }

    fn apply_filter(&mut self) {
        let half = ((self.hi - self.lo) / 2.0).clamp(20.0, self.ch.rate * 0.34);
        self.ch.filter.set(half, self.ch.rate);
    }

    fn apply_osc(&mut self) {
        let centre = (self.lo + self.hi) / 2.0;
        self.osc.set_freq(-(self.offset + centre), self.rate);
        let beat = if self.mode == Mode::Cw { self.pitch } else { 0.0 };
        self.ch.back.set_freq(centre + beat, self.ch.rate);
    }

    /// Dial frequency relative to the centre of the I/Q stream.
    pub fn set_offset(&mut self, hz: f64) {
        self.offset = hz;
        self.apply_osc();
    }

    /// `lo` and `hi` are the passband edges relative to the dial, so both are
    /// negative for LSB. For CW they are relative to the wanted carrier.
    pub fn set_mode(&mut self, mode: Mode, lo: f64, hi: f64, pitch: f64) {
        let rebuild = mode.target_rate() != self.mode.target_rate();
        let refilter = (hi - lo - (self.hi - self.lo)).abs() > 0.01;
        (self.mode, self.lo, self.hi, self.pitch) = (mode, lo.min(hi), hi.max(lo), pitch);
        if rebuild {
            self.ch = Channel::new(self.rate, self.out_rate, mode);
            self.apply_channel();
        } else {
            if refilter {
                self.apply_filter();
            }
            self.apply_osc();
        }
    }

    pub fn set_agc(&mut self, release_ms: f64, manual_db: f64) {
        (self.agc_release, self.agc_manual) = (release_ms, manual_db);
        self.ch.agc.set(release_ms, manual_db, self.ch.rate);
    }

    pub fn set_eq(&mut self, band: usize, gain_db: f64) {
        if band < 5 {
            self.eq_gains[band] = gain_db;
            self.ch.eq.set(band, gain_db, self.ch.rate);
        }
    }

    pub fn set_volume(&mut self, v: f64) {
        self.volume = v as f32;
    }

    /// Threshold in dBFS; -200 or lower turns the squelch off.
    pub fn set_squelch(&mut self, dbfs: f64) {
        self.squelch = if dbfs <= -200.0 { 0.0 } else { 10f64.powf(dbfs / 10.0) as f32 };
    }

    pub fn set_auto_balance(&mut self, on: bool) {
        self.front.set_auto(on);
    }

    pub fn set_trim(&mut self, trim: f64) {
        self.trim = trim;
        self.ch.resampler.set_trim(trim);
    }

    /// Signal power in the passband, in dBFS.
    pub fn level_dbfs(&self) -> f32 {
        10.0 * (self.smeter + 1e-20).log10()
    }

    pub fn squelch_open(&self) -> bool {
        self.open
    }

    pub fn sam_locked(&self) -> bool {
        self.mode == Mode::Sam && self.ch.pll.locked
    }

    /// Processes interleaved I/Q and returns the number of mono samples
    /// written to `out`.
    pub fn process(&mut self, iq: &[f32], out: &mut [f32]) -> usize {
        let mut n = 0;
        let rate = self.ch.rate as f32;
        let (fast, rise, fall) = (1.0 / (0.01 * rate), 1.0 / (0.02 * rate), 1.0 / (0.3 * rate));
        let carrier_a = std::f32::consts::TAU * 20.0 / rate;
        let deemph_a = 1.0 - (-std::f32::consts::TAU * 300.0 / rate).exp();
        let fm_scale = rate / (std::f32::consts::TAU * 5000.0);
        let ch = &mut self.ch;
        for s in iq.chunks_exact(2) {
            let (i, q) = self.front.process(s[0], s[1]);
            let (i, q) = self.osc.mix(i, q);
            let Some((i, q)) = ch.decim.push(i, q) else { continue };
            let (i, q) = ch.filter.process(i, q);
            let p = i * i + q * q;
            self.power += fast * (p - self.power);
            let ballistics = if self.power > self.smeter { rise } else { fall };
            self.smeter += ballistics * (self.power - self.smeter);

            // Opens at the threshold, closes 3 dB below it after 200 ms.
            if self.squelch == 0.0 || self.power >= self.squelch {
                self.open = true;
                self.hang = (0.2 * rate) as u32;
            } else if self.power >= self.squelch * 0.5 {
                if self.open {
                    self.hang = (0.2 * rate) as u32;
                }
            } else if self.hang > 0 {
                self.hang -= 1;
            } else {
                self.open = false;
            }

            let (i, q) = ch.back.mix(i, q);
            let mag = p.sqrt();
            let x = match self.mode {
                Mode::Usb | Mode::Lsb | Mode::Cw => ch.agc.process(i, mag),
                Mode::Am | Mode::Sam => {
                    let d = if self.mode == Mode::Am { mag } else { ch.pll.process(i, q, mag) };
                    ch.carrier += carrier_a * (d - ch.carrier);
                    ch.agc.process(d - ch.carrier, mag)
                }
                Mode::Nfm => {
                    let (pi, pq) = std::mem::replace(&mut ch.prev, (i, q));
                    let d = (q * pi - i * pq).atan2(i * pi + q * pq) * fm_scale;
                    ch.deemph += deemph_a * (d - ch.deemph);
                    ch.deemph
                }
            };
            let step = 1.0 / (0.005 * rate);
            self.gate = (self.gate + if self.open { step } else { -step }).clamp(0.0, 1.0);
            self.vol_now += fast * (self.volume - self.vol_now);
            let y = soft_limit(ch.eq.process(x) * self.gate * self.vol_now);
            ch.resampler.push(y, out, &mut n);
        }
        self.osc.normalize();
        ch.back.normalize();
        n
    }
}

/// Linear to 0.8, then a smooth approach to 1.
#[inline(always)]
fn soft_limit(x: f32) -> f32 {
    let a = x.abs();
    if a <= 0.8 {
        return x;
    }
    let over = a - 0.8;
    x.signum() * (0.8 + 0.2 * over / (over + 0.2))
}

#[cfg(test)]
mod tests {
    use super::*;

    const FS: f64 = 93750.0;
    const OUT: f64 = 48000.0;

    /// Runs `secs` of a synthetic signal and returns the second half.
    fn run(rx: &mut Receiver, fs: f64, secs: f64, f: impl Fn(f64) -> (f64, f64)) -> Vec<f32> {
        let mut audio = Vec::new();
        let mut out = vec![0.0; 4096];
        let total = (fs * secs) as usize;
        let mut t = 0;
        while t < total {
            let iq: Vec<f32> = (t..t + 1024)
                .flat_map(|k| {
                    let (i, q) = f(k as f64 / fs);
                    [i as f32, q as f32]
                })
                .collect();
            let n = rx.process(&iq, &mut out);
            audio.extend_from_slice(&out[..n]);
            t += 1024;
        }
        audio.split_off(audio.len() / 2)
    }

    fn amp(x: &[f32], f: f64) -> f64 {
        let (mut re, mut im, mut w) = (0.0, 0.0, 0.0);
        for (k, &v) in x.iter().enumerate() {
            let h = 0.5 - 0.5 * (TAU * k as f64 / x.len() as f64).cos();
            let p = TAU * f * k as f64 / OUT;
            re += h * v as f64 * p.cos();
            im += h * v as f64 * p.sin();
            w += h;
        }
        2.0 * (re * re + im * im).sqrt() / w
    }

    fn db(x: f64) -> f64 {
        20.0 * x.log10()
    }

    fn cis(f: f64, t: f64, a: f64) -> (f64, f64) {
        (a * (TAU * f * t).cos(), a * (TAU * f * t).sin())
    }

    #[test]
    fn ssb_pitch_and_sideband_rejection() {
        for fs in [FS, 48000.0] {
            for (mode, lo, hi, sign) in
                [(Mode::Usb, 200.0, 2800.0, 1.0), (Mode::Lsb, -2800.0, -200.0, -1.0)]
            {
                let mut rx = Receiver::new(fs, OUT);
                rx.set_offset(10000.0);
                rx.set_mode(mode, lo, hi, 0.0);
                rx.set_agc(0.0, 0.0);
                rx.set_volume(1.0);
                let a = run(&mut rx, fs, 1.0, |t| cis(10000.0 + sign * 1000.0, t, 0.1));
                assert!((db(amp(&a, 1000.0)) + 20.0).abs() < 0.3, "{mode:?} {fs}");
                let b = run(&mut rx, fs, 1.0, |t| cis(10000.0 - sign * 1000.0, t, 0.1));
                let left = b.iter().fold(0.0f32, |m, v| m.max(v.abs()));
                assert!(db(left as f64) < -90.0, "{mode:?} {fs}: {}", db(left as f64));
            }
        }
    }

    #[test]
    fn cw_is_heard_at_the_pitch() {
        let mut rx = Receiver::new(FS, OUT);
        rx.set_offset(-5000.0);
        rx.set_mode(Mode::Cw, -125.0, 125.0, 650.0);
        rx.set_agc(0.0, 0.0);
        rx.set_volume(1.0);
        let a = run(&mut rx, FS, 2.0, |t| cis(-5000.0, t, 0.1));
        assert!((db(amp(&a, 650.0)) + 20.0).abs() < 0.3);
        let b = run(&mut rx, FS, 2.0, |t| cis(-4800.0, t, 0.1));
        assert!(db(amp(&b, 850.0)) < -90.0);
    }

    #[test]
    fn am_and_sam_recover_audio() {
        for (mode, detune) in [(Mode::Am, 0.0), (Mode::Sam, 0.0), (Mode::Sam, 120.0)] {
            let mut rx = Receiver::new(FS, OUT);
            rx.set_offset(10000.0);
            rx.set_mode(mode, -4500.0, 4500.0, 0.0);
            let a = run(&mut rx, FS, 3.0, |t| {
                cis(10000.0 + detune, t, 0.05 * (1.0 + 0.5 * (TAU * 1000.0 * t).sin()))
            });
            let (f1, f2) = (db(amp(&a, 1000.0)), db(amp(&a, 2000.0)));
            assert!(f1 > -30.0 && f2 < f1 - 40.0, "{mode:?} {detune}: {f1} {f2}");
            assert_eq!(rx.sam_locked(), mode == Mode::Sam);
        }
    }

    #[test]
    fn nfm_recovers_audio() {
        let mut rx = Receiver::new(FS, OUT);
        rx.set_offset(10000.0);
        rx.set_mode(Mode::Nfm, -7000.0, 7000.0, 0.0);
        rx.set_volume(1.0);
        let a = run(&mut rx, FS, 1.0, |t| {
            let p = TAU * 10000.0 * t - 2.5 * (TAU * 1000.0 * t).cos();
            (0.01 * p.cos(), 0.01 * p.sin())
        });
        let (f1, f2) = (db(amp(&a, 1000.0)), db(amp(&a, 2000.0)));
        // 2.5 kHz deviation is half scale; de-emphasis takes 10.8 dB at 1 kHz.
        assert!((f1 + 16.8).abs() < 1.0 && f2 < f1 - 40.0, "{f1} {f2}");
    }

    #[test]
    fn agc_levels_weak_and_strong() {
        let level = |a: f64| {
            let mut rx = Receiver::new(FS, OUT);
            rx.set_offset(10000.0);
            db(amp(&run(&mut rx, FS, 4.0, |t| cis(11000.0, t, a)), 1000.0))
        };
        let (weak, strong) = (level(0.001), level(0.5));
        assert!((weak - strong).abs() < 1.0, "{weak} {strong}");
    }

    #[test]
    fn auto_balance_removes_the_image() {
        let image = |auto: bool| {
            let mut rx = Receiver::new(FS, OUT);
            rx.set_auto_balance(auto);
            rx.set_offset(-12000.0);
            rx.set_agc(0.0, 0.0);
            rx.set_volume(1.0);
            // A tone at +11 kHz leaks to -11 kHz through a bad mixer.
            let a = run(&mut rx, FS, 16.0, |t| {
                let (i, q) = cis(11000.0, t, 0.1);
                let p = 5f64.to_radians();
                (i, 0.9 * (q * p.cos() + i * p.sin()))
            });
            db(amp(&a[a.len() * 3 / 4..], 1000.0))
        };
        let (off, on) = (image(false), image(true));
        assert!(off > -50.0 && on < off - 35.0, "{off} {on}");
    }

    #[test]
    fn squelch_and_trim() {
        let mut rx = Receiver::new(FS, OUT);
        rx.set_offset(10000.0);
        rx.set_squelch(-60.0);
        let a = run(&mut rx, FS, 2.0, |t| cis(11000.0, t, 0.0001));
        assert!(!rx.squelch_open() && a.iter().all(|v| *v == 0.0));
        run(&mut rx, FS, 0.5, |t| cis(11000.0, t, 0.01));
        assert!(rx.squelch_open());
        assert!((rx.level_dbfs() + 40.0).abs() < 0.5);

        rx.set_trim(1.005);
        let secs = 938.0 * 1024.0 / FS; // whole blocks
        let n = run(&mut rx, FS, secs, |_| (0.0, 0.0)).len() as f64 * 2.0;
        assert!((n / (secs * OUT) - 1.005).abs() < 0.0001);
    }
}
