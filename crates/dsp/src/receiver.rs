//! The complete receive chain: raw I/Q in, audio at the sound card's rate out.
//!
//! The front oscillator moves the *centre of the passband* to 0 Hz, so one
//! symmetric real-tap filter serves every mode and the passband can be moved
//! without redesigning it. A second oscillator restores the dial frequency to
//! 0 Hz (or to the CW pitch) after filtering.

use crate::{
    agc::Agc,
    blanker::Blanker,
    cw::CwDecoder,
    denoise::Denoiser,
    digi::{Digi, DigiSpec},
    eq::Eq,
    fir::{ChannelFilter, Decimator, FilterSpec},
    frontend::FrontEnd,
    notch::{ManualNotch, Notch},
    osc::Osc,
    resample::Resampler,
    scope::{Scope, ScopeSpec},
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
    /// Digital modes: like CW, the dial is in the middle of the signal.
    Data = 6,
}

impl Mode {
    pub fn from_u32(v: u32) -> Self {
        [Mode::Usb, Mode::Lsb, Mode::Cw, Mode::Am, Mode::Sam, Mode::Nfm, Mode::Data][v.min(6) as usize]
    }

    fn target_rate(self) -> f64 {
        match self {
            Mode::Usb | Mode::Lsb | Mode::Cw | Mode::Data => 11718.75,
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

/// The text decoders take every fourth sample of the CW and data channels:
/// their filters have already removed everything beyond 1 kHz.
const TEXT_STEP: u32 = 4;

/// Everything that depends on the intermediate rate.
struct Channel {
    rate: f64,
    decim: Decimator,
    filter: ChannelFilter,
    manual: Vec<ManualNotch>,
    back: Osc,
    pll: Pll,
    notch: Notch,
    denoise: Denoiser,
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
    blanker: Blanker,
    notch_on: bool,
    reduction: f64,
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
    cw: Option<CwDecoder>,
    digi: Option<(DigiSpec, Digi)>,
    digi_range: (f64, f64),
    /// Frequency from the centre of the I/Q stream, and width.
    notches: Vec<(f64, f64)>,
    filter_spec: FilterSpec,
    scope: Option<Scope>,
    text_phase: u32,
    /// Passband centre in the I/Q stream that the decoder last saw.
    text_centre: f64,
}

/// Decimation factor and sample rate of a mode's channel filter.
pub fn channel_rate(rate: f64, mode: Mode) -> (usize, f64) {
    let factor = (rate / mode.target_rate()).round().max(1.0) as usize;
    (factor, rate / factor as f64)
}

impl Channel {
    fn new(rate: f64, out_rate: f64, mode: Mode) -> Self {
        let (factor, low) = channel_rate(rate, mode);
        Self {
            rate: low,
            decim: Decimator::new(factor),
            filter: ChannelFilter::new(),
            manual: Vec::new(),
            back: Osc::new(),
            pll: Pll::new(low),
            notch: Notch::new(low),
            denoise: Denoiser::new(low),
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
            blanker: Blanker::new(rate),
            notch_on: false,
            reduction: 0.0,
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
            cw: None,
            digi: None,
            digi_range: (0.0, 0.0),
            notches: Vec::new(),
            filter_spec: FilterSpec::default(),
            scope: None,
            text_phase: 0,
            text_centre: 0.0,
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
        self.apply_noise();
    }

    fn apply_noise(&mut self) {
        // In CW and data the wanted signal is itself a steady tone, and FM has no whistles.
        self.ch.notch.set(self.notch_on && !matches!(self.mode, Mode::Cw | Mode::Data | Mode::Nfm));
        self.ch.denoise.set(self.reduction);
    }

    fn apply_filter(&mut self) {
        let half = ((self.hi - self.lo) / 2.0).clamp(20.0, self.ch.rate * 0.34);
        self.ch.filter.set(half, self.ch.rate, &self.filter_spec);
    }

    /// Window and steepness of the channel filter.
    pub fn set_filter(&mut self, spec: FilterSpec) {
        // Every change cross-fades, so do nothing without one.
        if spec != self.filter_spec {
            self.filter_spec = spec;
            self.apply_filter();
        }
    }

    /// Collects the filtered signal for the constellation, phasor and eye views.
    pub fn set_scope(&mut self, spec: Option<ScopeSpec>) {
        if spec != self.scope.as_ref().map(Scope::spec) {
            self.scope = spec.map(|s| Scope::new(s, self.ch.rate));
        }
    }

    pub fn scope(&mut self) -> Option<&mut Scope> {
        self.scope.as_mut()
    }

    fn apply_osc(&mut self) {
        let centre = (self.lo + self.hi) / 2.0;
        self.osc.set_freq(-(self.offset + centre), self.rate);
        let beat = if matches!(self.mode, Mode::Cw | Mode::Data) { self.pitch } else { 0.0 };
        self.ch.back.set_freq(centre + beat, self.ch.rate);
        let moved = self.offset + centre - self.text_centre;
        self.text_centre = self.offset + centre;
        if let Some(cw) = &mut self.cw {
            cw.set_range(self.lo - centre, self.hi - centre, -centre);
            if moved != 0.0 {
                cw.shift(moved);
            }
        }
        if let Some((_, digi)) = &mut self.digi {
            let range = (self.lo - centre, self.hi - centre);
            if moved != 0.0 || range != self.digi_range {
                self.digi_range = range;
                digi.set_range(range.0, range.1, -centre);
            }
        }
        self.apply_notches();
    }

    /// Keeps the state of notches that stay, so that moving one does not disturb the others.
    fn apply_notches(&mut self) {
        let centre = self.offset + (self.lo + self.hi) / 2.0;
        self.ch.manual.resize_with(self.notches.len(), ManualNotch::new);
        for (n, &(hz, width)) in self.ch.manual.iter_mut().zip(&self.notches) {
            n.set(hz - centre, width, self.ch.rate);
        }
    }

    /// Notches at fixed frequencies: distance from the centre of the I/Q
    /// stream, and width between the points 3 dB down.
    pub fn set_notches(&mut self, notches: &[(f64, f64)]) {
        self.notches.clear();
        self.notches.extend_from_slice(notches);
        self.apply_notches();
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
            self.scope = self.scope.as_ref().map(|s| Scope::new(s.spec(), self.ch.rate));
            self.apply_channel();
        } else {
            if refilter {
                self.apply_filter();
            }
            self.apply_osc();
            self.apply_noise();
        }
    }

    /// Turns the Morse decoder on or off. It works in CW mode only.
    pub fn set_cw_decoder(&mut self, on: bool) {
        let on = on && self.mode == Mode::Cw;
        if on != self.cw.is_some() {
            self.cw = on.then(|| CwDecoder::new(self.ch.rate / TEXT_STEP as f64));
            self.apply_osc();
        }
    }

    /// Chooses the decoder for digital modes. It works in data mode only.
    pub fn set_digi(&mut self, spec: Option<DigiSpec>) {
        let spec = spec.filter(|_| self.mode == Mode::Data);
        if spec != self.digi.as_ref().map(|d| d.0) {
            self.digi = spec.map(|s| (s, Digi::new(s, self.ch.rate / TEXT_STEP as f64)));
            self.digi_range = (0.0, 0.0);
            self.apply_osc();
        }
    }

    /// The digital decoder holds a signal.
    pub fn digi_locked(&self) -> bool {
        self.digi.as_ref().is_some_and(|d| d.1.locked())
    }

    /// Text from whichever decoder is on.
    pub fn take_text(&mut self) -> String {
        let cw = self.cw.as_mut().map(CwDecoder::take_text);
        cw.or_else(|| self.digi.as_mut().map(|d| d.1.take_text())).unwrap_or_default()
    }

    pub fn cw_wpm(&self) -> f32 {
        self.cw.as_ref().map_or(0.0, CwDecoder::wpm)
    }

    /// `blank`: noise blanker threshold as a multiple of the average, 0 = off.
    /// `reduction`: noise reduction in dB, 0 = off.
    pub fn set_noise(&mut self, blank: f64, reduction: f64, notch: bool) {
        self.blanker.set(blank);
        (self.reduction, self.notch_on) = (reduction, notch);
        self.apply_noise();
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

    /// See `FrontEnd::set_balance`.
    pub fn set_balance(&mut self, auto: bool, gain_db: f64, phase_deg: f64) {
        self.front.set_balance(auto, gain_db, phase_deg);
    }

    pub fn balance(&self) -> (f32, f32) {
        self.front.balance()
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
            let (i, q) = self.blanker.process(i, q);
            let (i, q) = self.osc.mix(i, q);
            let Some((i, q)) = ch.decim.push(i, q) else { continue };
            let (i, q) = ch.manual.iter_mut().fold(ch.filter.process(i, q), |(i, q), n| n.process(i, q));
            if let Some(scope) = &mut self.scope {
                scope.push(i, q);
            }
            self.text_phase += 1;
            if self.text_phase >= TEXT_STEP {
                self.text_phase = 0;
                if let Some(cw) = &mut self.cw {
                    cw.push(i, q);
                }
                if let Some((_, digi)) = &mut self.digi {
                    digi.push(i, q);
                }
            }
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
            let (x, level) = match self.mode {
                Mode::Usb | Mode::Lsb | Mode::Cw | Mode::Data => {
                    // Notched first, so that a whistle cannot hold the AGC down.
                    let (i, q) = ch.notch.process(i, q);
                    (i, (i * i + q * q).sqrt())
                }
                Mode::Am | Mode::Sam => {
                    let d = if self.mode == Mode::Am { mag } else { ch.pll.process(i, q, mag) };
                    ch.carrier += carrier_a * (d - ch.carrier);
                    (ch.notch.process(d - ch.carrier, 0.0).0, mag)
                }
                Mode::Nfm => {
                    let (pi, pq) = std::mem::replace(&mut ch.prev, (i, q));
                    let d = (q * pi - i * pq).atan2(i * pi + q * pq) * fm_scale;
                    ch.deemph += deemph_a * (d - ch.deemph);
                    (ch.deemph, 0.0)
                }
            };
            let (x, level) = ch.denoise.process(x, level);
            let x = if self.mode == Mode::Nfm { x } else { ch.agc.process(x, level) };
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
    fn works_at_every_sound_card_rate() {
        for fs in [44100.0, 48000.0, 88200.0, 96000.0, 176400.0, 192000.0, 384000.0] {
            let mut rx = Receiver::new(fs, OUT);
            rx.set_offset(-8000.0);
            rx.set_agc(0.0, 0.0);
            rx.set_volume(1.0);
            let a = run(&mut rx, fs, 1.0, |t| cis(-7000.0, t, 0.1));
            assert!((db(amp(&a, 1000.0)) + 20.0).abs() < 0.3, "USB at {fs}: {}", db(amp(&a, 1000.0)));
            // Every tone that decimation could fold onto the passband.
            for alias in [fs * 0.25, fs * 0.45, -fs * 0.35, 4000.0] {
                let b = run(&mut rx, fs, 0.6, |t| cis(alias, t, 0.1));
                let left = b.iter().fold(0.0f32, |m, v| m.max(v.abs()));
                assert!(db(left as f64) < -90.0, "{alias} at {fs}: {}", db(left as f64));
            }
            rx.set_mode(Mode::Am, -4500.0, 4500.0, 0.0);
            let c = run(&mut rx, fs, 1.0, |t| cis(-8000.0, t, 0.05 * (1.0 + 0.5 * (TAU * 1000.0 * t).sin())));
            assert!(db(amp(&c, 1000.0)) > -40.0, "AM at {fs}: {}", db(amp(&c, 1000.0)));
        }
    }

    #[test]
    fn cw_is_decoded_to_text() {
        // SOS at 20 words per minute, 60 ms per dot.
        let keys = "10101000111011101110001010100000000000";
        for fs in [FS, 48000.0] {
            let mut rx = Receiver::new(fs, OUT);
            rx.set_offset(7000.0);
            // Neither the squelch nor an uneven passband may matter.
            rx.set_squelch(-10.0);
            rx.set_mode(Mode::Cw, -100.0, 300.0, 700.0);
            rx.set_cw_decoder(true);
            run(&mut rx, fs, 9.0, |t| {
                let k = ((t - 1.0) / 0.06).floor();
                let down = k >= 0.0 && k < 114.0 && keys.as_bytes()[k as usize % 38] == b'1';
                cis(7040.0, t, if down { 0.001 } else { 0.0 })
            });
            assert!(rx.cw_wpm() == 0.0 || (rx.cw_wpm() - 20.0).abs() < 1.0);
            assert_eq!(rx.take_text().trim(), "SOS SOS SOS", "{fs}");
            rx.set_mode(Mode::Usb, 200.0, 2800.0, 700.0);
            rx.set_cw_decoder(true);
            assert!(rx.cw.is_none());
        }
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
        let image = |auto: bool, gain_db: f64, phase_deg: f64| {
            let mut rx = Receiver::new(FS, OUT);
            rx.set_balance(auto, gain_db, phase_deg);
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
        let (off, on) = (image(false, 0.0, 0.0), image(true, 0.0, 0.0));
        assert!(off > -50.0 && on < off - 35.0, "{off} {on}");
        // By hand: 0.9 is -0.915 dB.
        let hand = image(false, 0.915, 5.0);
        assert!(hand < off - 35.0, "{off} {hand}");
    }

    /// Repeatable white noise, uniform in -1..1.
    fn noise(t: f64, seed: u64) -> f64 {
        let mut x = ((t * 93750.0).round() as u64 + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (seed << 32);
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (x ^ (x >> 31)) as f64 / u64::MAX as f64 * 2.0 - 1.0
    }

    fn rms(x: &[f32]) -> f64 {
        (x.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / x.len() as f64).sqrt()
    }

    /// Fixed-gain USB receiver at 10 kHz, so that levels can be compared.
    fn usb(blank: f64, reduction: f64, notch: bool) -> Receiver {
        let mut rx = Receiver::new(FS, OUT);
        rx.set_offset(10000.0);
        rx.set_agc(0.0, 0.0);
        rx.set_volume(1.0);
        rx.set_noise(blank, reduction, notch);
        rx
    }

    #[test]
    fn noise_reduction_keeps_the_signal() {
        let hiss = |t: f64| (0.02 * noise(t, 1), 0.02 * noise(t, 2));
        let plain = db(rms(&run(&mut usb(0.0, 0.0, false), FS, 4.0, hiss)));
        let quiet = db(rms(&run(&mut usb(0.0, 15.0, false), FS, 4.0, hiss)));
        assert!(quiet < plain - 12.0 && quiet > plain - 15.5, "{plain} {quiet}");

        // A tone keyed like slow speech, 12 dB above the noise in the filter.
        let level = db(4.0 * rms(&run(&mut usb(0.0, 0.0, false), FS, 1.0, hiss)));
        let a = 10f64.powf(level / 20.0);
        let keyed = |t: f64| {
            let (i, q) = hiss(t);
            let (s, c) = cis(11200.0, t, if (t * 2.5).fract() < 0.5 { a } else { 0.0 });
            (i + s, q + c)
        };
        let before = db(amp(&run(&mut usb(0.0, 0.0, false), FS, 4.0, keyed), 1200.0));
        let after = db(amp(&run(&mut usb(0.0, 15.0, false), FS, 4.0, keyed), 1200.0));
        assert!((after - before).abs() < 1.0, "{before} {after}");
    }

    #[test]
    fn notch_removes_a_whistle_only() {
        let s = |tone: f64| move |t: f64| {
            let (i, q) = cis(11300.0, t, tone);
            (i + 0.02 * noise(t, 1), q + 0.02 * noise(t, 2))
        };
        let with = run(&mut usb(0.0, 0.0, true), FS, 4.0, s(0.1));
        let tone = db(amp(&with, 1300.0));
        assert!(tone < -20.0 - 30.0, "{tone}");
        let clean = run(&mut usb(0.0, 0.0, false), FS, 4.0, s(0.0));
        assert!((db(rms(&with)) - db(rms(&clean))).abs() < 1.0, "{} {}", rms(&with), rms(&clean));

        // CW must stay audible with the notch switched on.
        let mut rx = usb(0.0, 0.0, true);
        rx.set_mode(Mode::Cw, -250.0, 250.0, 700.0);
        let cw = run(&mut rx, FS, 3.0, |t| cis(10000.0, t, 0.1));
        assert!((db(amp(&cw, 700.0)) + 20.0).abs() < 0.3);
    }

    #[test]
    fn blanker_removes_clicks_but_not_signals() {
        let s = |click: f64| move |t: f64| {
            let (i, q) = cis(11000.0, t, 0.01);
            // Three samples long, 100 times a second.
            let k = (t * FS).round() as u64 % 937;
            let c = if k < 3 { click } else { 0.0 };
            (i + 0.001 * noise(t, 1) + c, q + 0.001 * noise(t, 2) - c)
        };
        // Everything in the audio that is not the tone.
        let residue = |x: &[f32]| (rms(x).powi(2) - amp(x, 1000.0).powi(2) / 2.0).max(1e-12).sqrt();
        let clean = residue(&run(&mut usb(0.0, 0.0, false), FS, 2.0, s(0.0)));
        let off = residue(&run(&mut usb(0.0, 0.0, false), FS, 2.0, s(0.5)));
        let x = run(&mut usb(5.0, 0.0, false), FS, 2.0, s(0.5));
        let on = residue(&x);
        assert!(db(on) < db(off) - 20.0, "clean {} off {} on {}", db(clean), db(off), db(on));
        assert!((db(amp(&x, 1000.0)) + 40.0).abs() < 0.5);

        // A strong signal that starts suddenly is not an impulse.
        let burst = |t: f64| if t > 1.0 { cis(11000.0, t, 0.3) } else { (0.001 * noise(t, 1), 0.001 * noise(t, 2)) };
        let b = run(&mut usb(5.0, 0.0, false), FS, 3.0, burst);
        assert!((db(amp(&b, 1000.0)) - db(0.3)).abs() < 0.2);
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

    #[test]
    fn manual_notch_removes_one_frequency() {
        // Two tones 200 Hz apart in CW; the notch takes one of them.
        let two = |t: f64| {
            let (a, b) = (cis(10000.0, t, 0.01), cis(10200.0, t, 0.1));
            (a.0 + b.0, a.1 + b.1)
        };
        let mut rx = usb(0.0, 0.0, false);
        rx.set_mode(Mode::Cw, -250.0, 250.0, 700.0);
        rx.set_notches(&[(10203.0, 60.0)]);
        let a = run(&mut rx, FS, 3.0, two);
        let (kept, gone) = (db(amp(&a, 700.0)), db(amp(&a, 900.0)));
        assert!((kept + 40.0).abs() < 0.7 && gone < -20.0 - 30.0, "{kept} {gone}");
        // It stays on its frequency when the dial moves, and the level follows.
        rx.set_offset(10100.0);
        let a = run(&mut rx, FS, 3.0, two);
        assert!(db(amp(&a, 800.0)) < -50.0, "{}", db(amp(&a, 800.0)));
        rx.set_notches(&[]);
        assert!((db(amp(&run(&mut rx, FS, 2.0, two), 800.0)) + 20.0).abs() < 0.5);
    }

    #[test]
    fn synchronous_am_with_one_sideband() {
        // A strong tone below the carrier, where only the lower sideband is.
        let s = |t: f64| {
            let (a, b) = (cis(10000.0, t, 0.02 * (1.0 + 0.5 * (TAU * 1000.0 * t).sin())), cis(10000.0 - 2500.0, t, 0.006));
            (a.0 + b.0, a.1 + b.1)
        };
        for (lo, hi, clean) in [(-4500.0, 4500.0, false), (-100.0, 4500.0, true), (-4500.0, 100.0, false)] {
            let mut rx = Receiver::new(FS, OUT);
            rx.set_offset(10000.0);
            rx.set_mode(Mode::Sam, lo, hi, 0.0);
            let a = run(&mut rx, FS, 4.0, s);
            let (wanted, whistle) = (db(amp(&a, 1000.0)), db(amp(&a, 2500.0)));
            assert!(rx.sam_locked() && (whistle < wanted - 45.0) == clean, "{lo} {hi}: {wanted} {whistle}");
        }
    }

    #[test]
    fn data_mode_decodes_text() {
        let bits = crate::digi::tests::varicode("CQ CQ DE TEST CQ CQ DE TEST ");
        let mut states = vec![1.0f64];
        bits.iter().for_each(|b| states.push(states.last().unwrap() * if *b { 1.0 } else { -1.0 }));
        let mut rx = usb(0.0, 0.0, true);
        rx.set_offset(-20010.0);
        rx.set_mode(Mode::Data, -100.0, 100.0, 1000.0);
        rx.set_digi(Some(DigiSpec::Psk { baud: 31.25 }));
        run(&mut rx, FS, states.len() as f64 / 31.25 + 3.0, |t| {
            let s = t * 31.25;
            let w = (0.25 * TAU * s.fract()).cos().powi(2);
            let at = |k: usize| states.get(k).copied().unwrap_or(0.0);
            cis(-20000.0, t, 0.01 * (w * at(s as usize) + (1.0 - w) * at(s as usize + 1)))
        });
        let text = rx.take_text();
        assert!(text.contains("CQ DE TEST CQ CQ DE TEST"), "{text:?}");
        rx.set_mode(Mode::Usb, 200.0, 2800.0, 0.0);
        rx.set_digi(Some(DigiSpec::Psk { baud: 31.25 }));
        assert!(!rx.digi_locked());
    }
}
