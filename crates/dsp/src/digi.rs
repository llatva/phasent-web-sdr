//! RTTY and PSK31 decoders: filtered I/Q in, text out.
//!
//! Both find the exact frequency themselves, within a range around the dial.

use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use std::{f32::consts::TAU, sync::Arc};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum DigiSpec {
    /// Binary phase-shift keying with Varicode: PSK31, PSK63.
    Psk { baud: f64 },
    /// Frequency-shift keying with Baudot. Mark is the higher radio frequency unless `reverse`.
    Rtty { baud: f64, shift: f64, reverse: bool },
}

pub enum Digi {
    Psk(Psk),
    Rtty(Rtty),
}

impl Digi {
    /// `rate` should be about 3 kHz.
    pub fn new(spec: DigiSpec, rate: f64) -> Self {
        match spec {
            DigiSpec::Psk { baud } => Digi::Psk(Psk::new(baud as f32, rate as f32)),
            DigiSpec::Rtty { baud, shift, reverse } => Digi::Rtty(Rtty::new(baud as f32, shift as f32, reverse, rate as f32)),
        }
    }

    /// Where to look: passband edges and the dial, relative to the input's
    /// 0 Hz. Forgets the signal.
    pub fn set_range(&mut self, lo: f64, hi: f64, wanted: f64) {
        match self {
            Digi::Psk(d) => d.reset(wanted as f32),
            Digi::Rtty(d) => d.reset(lo as f32, hi as f32, wanted as f32),
        }
    }

    #[inline(always)]
    pub fn push(&mut self, i: f32, q: f32) {
        match self {
            Digi::Psk(d) => d.push(Complex32::new(i, q)),
            Digi::Rtty(d) => d.push(Complex32::new(i, q)),
        }
    }

    pub fn take_text(&mut self) -> String {
        std::mem::take(match self {
            Digi::Psk(d) => &mut d.text,
            Digi::Rtty(d) => &mut d.text,
        })
    }

    /// A signal of the expected kind is being received.
    pub fn locked(&self) -> bool {
        match self {
            Digi::Psk(d) => d.open,
            Digi::Rtty(d) => d.open(),
        }
    }
}

/// Code words of the characters 0 to 127. None contains two zeros in a row,
/// which is what separates characters.
#[rustfmt::skip]
pub const VARICODE: [u16; 128] = [
    0b1010101011, 0b1011011011, 0b1011101101, 0b1101110111, 0b1011101011, 0b1101011111, 0b1011101111, 0b1011111101,
    0b1011111111, 0b11101111, 0b11101, 0b1101101111, 0b1011011101, 0b11111, 0b1101110101, 0b1110101011,
    0b1011110111, 0b1011110101, 0b1110101101, 0b1110101111, 0b1101011011, 0b1101101011, 0b1101101101, 0b1101010111,
    0b1101111011, 0b1101111101, 0b1110110111, 0b1101010101, 0b1101011101, 0b1110111011, 0b1011111011, 0b1101111111,
    0b1, 0b111111111, 0b101011111, 0b111110101, 0b111011011, 0b1011010101, 0b1010111011, 0b101111111,
    0b11111011, 0b11110111, 0b101101111, 0b111011111, 0b1110101, 0b110101, 0b1010111, 0b110101111,
    0b10110111, 0b10111101, 0b11101101, 0b11111111, 0b101110111, 0b101011011, 0b101101011, 0b110101101,
    0b110101011, 0b110110111, 0b11110101, 0b110111101, 0b111101101, 0b1010101, 0b111010111, 0b1010101111,
    0b1010111101, 0b1111101, 0b11101011, 0b10101101, 0b10110101, 0b1110111, 0b11011011, 0b11111101,
    0b101010101, 0b1111111, 0b111111101, 0b101111101, 0b11010111, 0b10111011, 0b11011101, 0b10101011,
    0b11010101, 0b111011101, 0b10101111, 0b1101111, 0b1101101, 0b101010111, 0b110110101, 0b101011101,
    0b101110101, 0b101111011, 0b1010101101, 0b111110111, 0b111101111, 0b111111011, 0b1010111111, 0b101101101,
    0b1011011111, 0b1011, 0b1011111, 0b101111, 0b101101, 0b11, 0b111101, 0b1011011,
    0b101011, 0b1101, 0b111101011, 0b10111111, 0b11011, 0b111011, 0b1111, 0b111,
    0b111111, 0b110111111, 0b10101, 0b10111, 0b101, 0b110111, 0b1111011, 0b1101011,
    0b11011111, 0b1011101, 0b111010101, 0b1010110111, 0b110111011, 0b1010110101, 0b1011010111, 0b1110110101,
];

/// Printable characters and line ends only.
fn show(text: &mut String, c: char) {
    if c == '\n' || !c.is_control() {
        text.push(c);
    }
}

/// Samples per symbol after the first filter.
const SPS: usize = 8;
/// Everything is estimated over this many of them: 2 s in PSK31.
const WINDOW: usize = 512;
/// Samples decided at a time, in the middle of the window.
const BLOCK: usize = 64;
/// Strongest line of the squared signal over the average: noise stays below.
const LINE: f32 = 25.0;

pub struct Psk {
    /// Position of the next output sample, in input samples.
    step: f32,
    due: f32,
    taps: Vec<f32>,
    ring: Vec<Complex32>,
    at: usize,
    fft: Arc<dyn Fft<f32>>,
    buf: Vec<Complex32>,
    /// Turns the dial to 0 Hz, per output sample and accumulated.
    turn: f32,
    angle: f32,

    x: Vec<Complex32>,
    fresh: usize,
    /// Signal frequency in turns per output sample.
    freq: f32,
    /// Next symbol's place in the window.
    next: f32,
    phase: f32,
    prev: Complex32,
    found: bool,
    quality: f32,
    level: f32,
    open: bool,
    bits: u32,
    text: String,
    rate: f32,
}

impl Psk {
    fn new(baud: f32, rate: f32) -> Self {
        let step = rate / (baud * SPS as f32);
        // Passes the signal wherever the search can find it.
        let (cut, half) = (2.7 * baud / rate, (rate / baud * 1.2) as i32);
        let mut taps: Vec<f32> = (-half..=half)
            .map(|k| {
                let k = k as f32;
                let sinc = if k == 0.0 { 2.0 * cut } else { (TAU * cut * k).sin() / (0.5 * TAU * k) };
                sinc * (0.54 + 0.46 * (0.5 * TAU * k / half as f32).cos())
            })
            .collect();
        let sum: f32 = taps.iter().sum();
        taps.iter_mut().for_each(|t| *t /= sum);
        Self {
            step,
            due: 0.0,
            ring: vec![Complex32::default(); 2 * taps.len()],
            taps,
            at: 0,
            fft: FftPlanner::new().plan_fft_forward(WINDOW),
            buf: vec![Complex32::default(); WINDOW],
            turn: 0.0,
            angle: 0.0,
            x: vec![Complex32::default(); WINDOW],
            fresh: 0,
            freq: 0.0,
            next: (WINDOW / 2) as f32,
            phase: 0.0,
            prev: Complex32::default(),
            found: false,
            quality: 0.0,
            level: 0.0,
            open: false,
            bits: 0,
            text: String::new(),
            rate,
        }
    }

    fn reset(&mut self, wanted: f32) {
        self.turn = -TAU * wanted / self.rate;
        self.ring.fill(Complex32::default());
        self.x.fill(Complex32::default());
        (self.found, self.open, self.quality, self.bits) = (false, false, 0.0, 0);
    }

    fn push(&mut self, z: Complex32) {
        let n = self.taps.len();
        let z = z * Complex32::from_polar(1.0, self.angle);
        self.angle = (self.angle + self.turn) % TAU;
        self.ring[self.at] = z;
        self.ring[self.at + n] = z;
        self.at = (self.at + 1) % n;
        self.due -= 1.0;
        if self.due > 0.0 {
            return;
        }
        self.due += self.step;
        let y = self.ring[self.at..self.at + n].iter().zip(&self.taps).map(|(z, t)| z * t).sum();
        self.x[WINDOW - BLOCK + self.fresh] = y;
        self.fresh += 1;
        if self.fresh == BLOCK {
            self.fresh = 0;
            self.block();
            self.x.copy_within(BLOCK.., 0);
            self.next -= BLOCK as f32;
        }
    }

    /// The signal at a moment of the window, through a filter matched to the
    /// pulse. Its phase is relative to an oscillator that passes 0 at `t`.
    fn at(&self, t: f32) -> Complex32 {
        const HALF: f32 = 0.8 * SPS as f32;
        let from = (t - HALF).ceil().max(0.0) as usize;
        let to = ((t + HALF).floor() as usize).min(WINDOW - 1);
        (from..=to)
            .map(|k| {
                let d = k as f32 - t;
                let w = (0.25 * TAU * d / HALF).cos().powi(2);
                self.x[k] * Complex32::from_polar(w, -TAU * self.freq * d)
            })
            .sum()
    }

    fn block(&mut self) {
        // Squaring removes the keying and leaves a line at twice the frequency.
        for (k, b) in self.buf.iter_mut().enumerate() {
            let w = 0.5 - 0.5 * (TAU * k as f32 / WINDOW as f32).cos();
            *b = self.x[k] * self.x[k] * w;
        }
        self.fft.process(&mut self.buf);
        let power = |k: i32| self.buf[k.rem_euclid(WINDOW as i32) as usize].norm_sqr();
        // 1.6 symbol rates to each side, doubled.
        let reach = (3.2 * WINDOW as f32 / SPS as f32) as i32;
        let best = (-reach..=reach).max_by(|a, b| power(*a).total_cmp(&power(*b))).unwrap_or(0);
        let mean = (0..WINDOW as i32).map(power).sum::<f32>() / WINDOW as f32;
        let seen = power(best) > LINE * mean && mean > 0.0;
        if seen {
            let (l, c, r) = (power(best - 1).sqrt(), power(best).sqrt(), power(best + 1).sqrt());
            let shift = 1.5 * (r - l) / (l + c + r);
            let now = (best as f32 + shift.clamp(-0.5, 0.5)) / WINDOW as f32 / 2.0;
            let near = self.found && (now - self.freq).abs() < 0.1 / SPS as f32;
            self.freq = if near { self.freq + 0.5 * (now - self.freq) } else { now };
        }

        // The level dips between symbols that differ: its rhythm gives the timing.
        let (mut line, mut total) = (Complex32::default(), 1e-30);
        for k in SPS..WINDOW - SPS {
            let p = self.at(k as f32).norm_sqr();
            line += Complex32::from_polar(p, -TAU * k as f32 / SPS as f32);
            total += p;
        }
        if line.norm() > 0.04 * total {
            let peak = -line.arg() / TAU * SPS as f32;
            let sps = SPS as f32;
            let late = (peak - self.next + 0.5 * sps).rem_euclid(sps) - 0.5 * sps;
            self.next += if self.found { 0.3 * late } else { late };
        }
        self.found = seen;

        let end = ((WINDOW + BLOCK) / 2) as f32;
        while self.next < end {
            let z = self.at(self.next) * Complex32::from_polar(1.0, -self.phase);
            self.symbol(z);
            self.next += SPS as f32;
            self.phase = (self.phase + TAU * self.freq * SPS as f32) % TAU;
        }
    }

    fn symbol(&mut self, z: Complex32) {
        let d = z * std::mem::replace(&mut self.prev, z).conj();
        // 1 when the phase either stays or turns over, -1 halfway.
        let fit = if d.norm_sqr() > 0.0 { 2.0 * d.re * d.re / d.norm_sqr() - 1.0 } else { 0.0 };
        self.quality += 0.06 * (fit - self.quality);
        let open = self.quality > if self.open { 0.4 } else { 0.55 } && (self.found || self.open);
        // A sudden drop means that the transmission has ended.
        let p = z.norm_sqr();
        let gone = p < 0.03 * self.level;
        self.level += if p > self.level { 0.2 } else { 0.02 } * (p - self.level);
        if open && !self.open || gone {
            // This character has lost its beginning or its end.
            self.bits = 1 << 31;
        }
        self.open = open;
        let lost = self.bits >> 31;
        self.bits = self.bits << 1 | (d.re > 0.0) as u32 | lost << 31;
        if self.bits & 3 == 0 {
            let code = (self.bits & !(1 << 31)) >> 2;
            if open && lost == 0 && code != 0 {
                if let Some(c) = VARICODE.iter().position(|v| *v as u32 == code) {
                    show(&mut self.text, c as u8 as char);
                }
            }
            self.bits = 0;
        }
    }
}

/// Teleprinter characters by code, first bit lowest. `\0` prints nothing.
const LETTERS: &[u8; 32] = b"\0E\nA SIU\0DRJNFCKTZLWHYPQOBG\0MXV\0";
const FIGURES: &[u8; 32] = b"\x003\n- '87\0$4',!:(5+)2#6019?&\0./=\0";
const TO_FIGURES: u32 = 27;
const TO_LETTERS: u32 = 31;

const RTTY_FFT: usize = 1024;

pub struct Rtty {
    rate: f32,
    baud: f32,
    shift: f32,
    reverse: bool,
    fft: Arc<dyn Fft<f32>>,
    /// The last samples, for the spectrum.
    z: Vec<Complex32>,
    at: usize,
    buf: Vec<Complex32>,
    power: Vec<f32>,
    averaged: u32,
    lo: f32,
    hi: f32,
    wanted: f32,
    /// Middle between the tones, in Hz.
    freq: f32,

    tones: [Tone; 2],
    was_mark: bool,
    /// Bits since the start edge of the character being read.
    time: Option<f32>,
    taken: u32,
    code: u32,
    figures: bool,
    quality: f32,
    framing: f32,
    text: String,
}

/// Level of one tone over the length of a bit.
struct Tone {
    angle: f32,
    ring: Vec<Complex32>,
    at: usize,
    sum: num::C64,
    peak: f32,
}

/// Double precision, so that a running sum does not drift.
mod num {
    #[derive(Clone, Copy, Default)]
    pub struct C64(pub f64, pub f64);
}

impl Tone {
    fn new(len: usize) -> Self {
        Self { angle: 0.0, ring: vec![Complex32::default(); len], at: 0, sum: Default::default(), peak: 0.0 }
    }

    fn push(&mut self, z: Complex32, turn: f32, fall: f32) -> f32 {
        self.angle = (self.angle - turn) % TAU;
        let z = z * Complex32::from_polar(1.0, self.angle);
        let old = std::mem::replace(&mut self.ring[self.at], z);
        self.at = (self.at + 1) % self.ring.len();
        self.sum.0 += (z.re - old.re) as f64;
        self.sum.1 += (z.im - old.im) as f64;
        let level = self.sum.0.hypot(self.sum.1) as f32 / self.ring.len() as f32;
        // Follows the level of the tone while it is on.
        let a = if level > self.peak { 4.0 * fall } else { fall };
        self.peak += a * (level - self.peak);
        level
    }
}

impl Rtty {
    fn new(baud: f32, shift: f32, reverse: bool, rate: f32) -> Self {
        let len = (rate / baud).round() as usize;
        Self {
            rate,
            baud,
            shift,
            reverse,
            fft: FftPlanner::new().plan_fft_forward(RTTY_FFT),
            z: vec![Complex32::default(); RTTY_FFT],
            at: 0,
            buf: vec![Complex32::default(); RTTY_FFT],
            power: vec![0.0; RTTY_FFT],
            averaged: 0,
            lo: -shift,
            hi: shift,
            wanted: 0.0,
            freq: 0.0,
            tones: [Tone::new(len), Tone::new(len)],
            was_mark: true,
            time: None,
            taken: 0,
            code: 0,
            figures: false,
            quality: 0.5,
            framing: 0.5,
            text: String::new(),
        }
    }

    fn reset(&mut self, lo: f32, hi: f32, wanted: f32) {
        (self.lo, self.hi, self.wanted, self.freq) = (lo, hi, wanted, wanted);
        self.averaged = 0;
        (self.time, self.quality, self.framing, self.figures) = (None, 0.5, 0.5, false);
    }

    fn open(&self) -> bool {
        // Noise alone gives a quality of 0.5.
        self.quality > 0.72 && self.framing > 0.6
    }

    fn push(&mut self, z: Complex32) {
        self.z[self.at] = z;
        self.at = (self.at + 1) % RTTY_FFT;
        if self.at % (RTTY_FFT / 2) == 0 {
            self.find();
        }
        // The tones may fade separately, so each has its own threshold.
        let fall = self.baud / self.rate / 12.0;
        let [upper, lower] = [0.5, -0.5].map(|s| TAU * (self.freq + s * self.shift) / self.rate);
        let (a, b) = (self.tones[0].push(z, upper, fall), self.tones[1].push(z, lower, fall));
        let level = (a - 0.5 * self.tones[0].peak) - (b - 0.5 * self.tones[1].peak);
        let mark = (level > 0.0) != self.reverse;

        let Some(t) = self.time else {
            if self.was_mark && !mark {
                (self.time, self.taken, self.code) = (Some(0.0), 0, 0);
            }
            self.was_mark = mark;
            return;
        };
        let t = t + self.baud / self.rate;
        self.time = Some(t);
        self.was_mark = mark;
        if t < self.taken as f32 + 0.5 {
            return;
        }
        let k = self.taken;
        self.taken += 1;
        let (a, b) = (a * a, b * b);
        self.quality += 0.06 * ((a - b).abs() / (a + b + 1e-30) - self.quality);
        match k {
            // A start bit that is already over was only noise.
            0 if mark => self.time = None,
            0 => {}
            1..=5 => self.code |= (mark as u32) << (k - 1),
            _ => {
                self.time = None;
                self.framing += 0.15 * (mark as u32 as f32 - self.framing);
                if mark {
                    self.character();
                }
            }
        }
    }

    fn character(&mut self) {
        match self.code {
            TO_FIGURES => self.figures = true,
            TO_LETTERS => self.figures = false,
            code => {
                let c = if self.figures { FIGURES } else { LETTERS }[code as usize] as char;
                if self.open() {
                    show(&mut self.text, c);
                }
                // Amateurs return to letters after a space; weather stations do not.
                if c == ' ' && self.baud < 48.0 {
                    self.figures = false;
                }
            }
        }
    }

    /// Looks for two humps at the right distance.
    fn find(&mut self) {
        for k in 0..RTTY_FFT {
            let w = 0.5 - 0.5 * (TAU * k as f32 / RTTY_FFT as f32).cos();
            self.buf[k] = self.z[(self.at + k) % RTTY_FFT] * w;
        }
        self.fft.process(&mut self.buf);
        self.averaged += 1;
        let a = (1.0 / self.averaged as f32).max(0.15);
        for (p, b) in self.power.iter_mut().zip(&self.buf) {
            *p += a * (b.norm_sqr() - *p);
        }
        if self.averaged < 3 {
            return;
        }
        let hz = self.rate / RTTY_FFT as f32;
        let bin = |k: i32| self.power[k.rem_euclid(RTTY_FFT as i32) as usize];
        let mut all: Vec<f32> = ((self.lo / hz).ceil() as i32..=(self.hi / hz) as i32).map(bin).collect();
        if all.len() < 8 {
            return;
        }
        let quarter = all.len() / 4;
        let noise = *all.select_nth_unstable_by(quarter, f32::total_cmp).1;
        let half = (0.5 * self.baud / hz).round().max(1.0) as i32;
        let hump = |f: f32| {
            let c = (f / hz).round() as i32;
            ((c - half..=c + half).map(bin).sum::<f32>() / (2 * half + 1) as f32 - noise).max(0.0)
        };
        let score = |f: f32| (hump(f + 0.5 * self.shift) * hump(f - 0.5 * self.shift)).sqrt();
        let reach = ((0.4 * self.shift).min(60.0) / hz) as i32;
        let place = |k: i32| self.wanted + k as f32 * hz;
        let Some(best) = (-reach..=reach).max_by(|a, b| score(place(*a)).total_cmp(&score(place(*b)))) else { return };
        // Between two equally good places the middle one is right.
        let (mut sum, mut weight) = (0.0, 0.0);
        for k in best - 4..=best + 4 {
            let w = (score(place(k)) - 0.7 * score(place(best))).max(0.0);
            sum += w * place(k);
            weight += w;
        }
        if score(place(best)) > 6.0 * noise && weight > 0.0 {
            let now = sum / weight;
            self.freq += if (now - self.freq).abs() < 10.0 { 0.3 } else { 1.0 } * (now - self.freq);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    const RATE: f64 = 2929.6875;
    const TEXT: &str = "CQ CQ de OH3HZB, name is Lasse? 599 599/001 in Hollola = 73! ";

    struct Noise(u32);
    impl Noise {
        /// About Gaussian, variance 1.
        fn next(&mut self) -> f64 {
            (0..12).map(|_| {
                self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
                (self.0 >> 8) as f64 / (1 << 24) as f64
            }).sum::<f64>() - 6.0
        }
    }

    pub fn varicode(text: &str) -> Vec<bool> {
        let mut bits = vec![false; 48];
        for c in text.bytes() {
            let code = VARICODE[c as usize];
            bits.extend((0..16 - code.leading_zeros()).rev().map(|k| code >> k & 1 == 1));
            bits.extend([false, false]);
        }
        bits.extend([true; 48]);
        bits
    }

    /// `snr` is in dB in 2.5 kHz.
    fn decode_psk(baud: f64, offset: f64, drift: f64, snr: f64, seed: u32, lead: f64) -> String {
        let bits = varicode(&TEXT.repeat(2));
        let mut states = vec![1.0f64, 1.0];
        for b in &bits {
            states.push(states.last().unwrap() * if *b { 1.0 } else { -1.0 });
        }
        let mut d = Digi::new(DigiSpec::Psk { baud }, RATE);
        d.set_range(-100.0, 100.0, 0.0);
        let mut noise = Noise(seed);
        let level = (RATE / 2500.0 / 2.0).sqrt() * 10f64.powf(-snr / 20.0);
        let (mut angle, mut out) = (0.3, String::new());
        let secs = lead + (states.len() - 2) as f64 / baud + 2.5;
        for k in 0..(secs * RATE) as usize {
            let t = k as f64 / RATE;
            let s = (t - lead) * baud;
            let a = if s < 0.0 || s as usize + 1 >= states.len() { 0.0 } else {
                let w = (0.25 * std::f64::consts::TAU * s.fract()).cos().powi(2);
                w * states[s as usize] + (1.0 - w) * states[s as usize + 1]
            };
            angle += std::f64::consts::TAU * (offset + drift * t) / RATE;
            d.push((0.01 * (a * angle.cos() + level * noise.next())) as f32, (0.01 * (a * angle.sin() + level * noise.next())) as f32);
            out += &d.take_text();
        }
        out
    }

    fn baudot(text: &str) -> Vec<u32> {
        let mut figures = false;
        let mut out = vec![TO_LETTERS; 4];
        for c in text.to_uppercase().bytes() {
            let l = LETTERS.iter().position(|v| *v == c);
            let f = FIGURES.iter().position(|v| *v == c);
            match (l, f) {
                (Some(l), Some(_)) => out.push(l as u32),
                (Some(l), None) => {
                    if std::mem::replace(&mut figures, false) { out.push(TO_LETTERS) }
                    out.push(l as u32);
                }
                (None, Some(f)) => {
                    if !std::mem::replace(&mut figures, true) { out.push(TO_FIGURES) }
                    out.push(f as u32);
                }
                _ => panic!("{c}"),
            }
            if c == b' ' { figures = false }
        }
        out
    }

    fn decode_rtty(spec: DigiSpec, offset: f64, snr: f64, seed: u32, lead: f64) -> String {
        let DigiSpec::Rtty { baud, shift, reverse } = spec else { panic!() };
        // Start, five data bits and one and a half stop bits, in half bits.
        let mut keys = vec![true; 20];
        for code in baudot(&TEXT.repeat(2)) {
            keys.extend([false; 2]);
            (0..5).for_each(|k| keys.extend([code >> k & 1 == 1; 2]));
            keys.extend([true; 3]);
        }
        keys.extend([true; 20]);
        let mut d = Digi::new(spec, RATE);
        d.set_range(-0.75 * shift - 60.0, 0.75 * shift + 60.0, 0.0);
        let mut noise = Noise(seed);
        let level = (RATE / 2500.0 / 2.0).sqrt() * 10f64.powf(-snr / 20.0);
        let (mut angle, mut out) = (0.3, String::new());
        for k in 0..((lead + keys.len() as f64 / 2.0 / baud + 1.0) * RATE) as usize {
            let s = (k as f64 / RATE - lead) * baud * 2.0;
            let (a, up) = if s < 0.0 || s as usize >= keys.len() { (0.0, true) } else { (1.0, keys[s as usize]) };
            let hz = offset + if up != reverse { 0.5 } else { -0.5 } * shift;
            angle += std::f64::consts::TAU * hz / RATE;
            d.push((0.01 * (a * angle.cos() + level * noise.next())) as f32, (0.01 * (a * angle.sin() + level * noise.next())) as f32);
            out += &d.take_text();
        }
        out
    }

    /// Edit distance over the length of the sent text.
    fn errors(sent: &str, got: &str) -> f64 {
        let (s, g): (Vec<char>, Vec<char>) = (sent.chars().collect(), got.chars().collect());
        let mut row: Vec<usize> = (0..=g.len()).collect();
        for (i, a) in s.iter().enumerate() {
            let mut diag = std::mem::replace(&mut row[0], i + 1);
            for (j, b) in g.iter().enumerate() {
                let next = (diag + (a != b) as usize).min(row[j] + 1).min(row[j + 1] + 1);
                diag = std::mem::replace(&mut row[j + 1], next);
            }
        }
        row[g.len()] as f64 / s.len() as f64
    }

    #[test]
    fn varicode_is_complete() {
        // It uses every possible word up to nine bits, and forty of ten bits.
        let mut count = [0; 11];
        for (k, v) in VARICODE.iter().enumerate() {
            let len = 16 - v.leading_zeros() as usize;
            count[len] += 1;
            assert!(v & 1 == 1 && !(0..len).any(|b| v >> b & 3 == 0 && b + 1 < len), "{k}");
            assert!(!VARICODE[..k].contains(v), "{k}");
        }
        assert_eq!(count, [0, 1, 1, 2, 3, 5, 8, 13, 21, 34, 40]);
    }

    #[test]
    fn psk_is_decoded_off_frequency() {
        for (baud, offset, drift) in [(31.25, 0.0, 0.0), (31.25, 11.3, 0.0), (31.25, -42.0, 0.05), (62.5, 25.0, 0.0), (62.5, -70.0, 0.2)] {
            for lead in [0.0, 1.513] {
                let got = decode_psk(baud, offset, drift, 10.0, 5, lead);
                let sent = TEXT.repeat(2);
                assert!(got.contains(&sent[4..]) && got.len() <= sent.len() + 1, "{baud} {offset} {lead}: {got:?}");
            }
        }
    }

    #[test]
    fn rtty_is_decoded_off_frequency() {
        let sent = TEXT.repeat(2).to_uppercase();
        for (baud, shift, offset) in [(45.45, 170.0, 0.0), (45.45, 170.0, 38.0), (45.45, 170.0, -51.0), (50.0, 450.0, 20.0)] {
            for reverse in [false, true] {
                // The weather format keeps figures after a space, which this sender does not use.
                let spec = DigiSpec::Rtty { baud, shift, reverse };
                let got = decode_rtty(spec, offset, 10.0, 5, 1.0);
                if baud < 48.0 {
                    assert!(got.contains(&sent[10..]) && got.len() <= sent.len() + 1, "{baud} {offset} {reverse}: {got:?}");
                } else {
                    assert!(got.contains("CQ CQ DE OH3"), "{got:?}");
                }
            }
        }
    }

    #[test]
    fn weak_signals_are_mostly_right() {
        let mean = |f: &dyn Fn(u32) -> f64| (1..9).map(f).sum::<f64>() / 8.0;
        let sent = TEXT.repeat(2);
        let psk = mean(&|s| errors(&sent, &decode_psk(31.25, 7.0, 0.0, -9.0, s, 1.0)));
        let rtty = mean(&|s| errors(&sent.to_uppercase(), &decode_rtty(DigiSpec::Rtty { baud: 45.45, shift: 170.0, reverse: false }, 7.0, -4.0, s, 1.0)));
        assert!(psk < 0.08 && rtty < 0.12, "{psk} {rtty}");
    }

    #[test]
    fn noise_and_carriers_print_almost_nothing() {
        for spec in [DigiSpec::Psk { baud: 31.25 }, DigiSpec::Psk { baud: 62.5 }, DigiSpec::Rtty { baud: 45.45, shift: 170.0, reverse: false }, DigiSpec::Rtty { baud: 50.0, shift: 450.0, reverse: true }] {
            for carrier in [0.0, 1.0] {
                let mut d = Digi::new(spec, RATE);
                d.set_range(-250.0, 250.0, 0.0);
                let mut noise = Noise(11);
                for k in 0..(120.0 * RATE) as usize {
                    let a = std::f64::consts::TAU * 9.0 * k as f64 / RATE;
                    d.push((0.001 * noise.next() + 0.003 * carrier * a.cos()) as f32, (0.001 * noise.next() + 0.003 * carrier * a.sin()) as f32);
                }
                let text = d.take_text();
                assert!(text.len() <= 4, "{spec:?} {carrier}: {text:?}");
            }
        }
    }

    /// Decodes a recording: mono 32-bit float audio at 11718.75 Hz without a header.
    /// `DIGI_FILE=x.raw DIGI_HZ=1000 DIGI=psk31 cargo test -p phasent-dsp digi::tests::file -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn file() {
        let get = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("set {k}"));
        let spec = match get("DIGI").as_str() {
            "psk31" => DigiSpec::Psk { baud: 31.25 },
            "psk63" => DigiSpec::Psk { baud: 62.5 },
            v => {
                let v: Vec<f64> = v.split('/').map(|x| x.parse().unwrap()).collect();
                DigiSpec::Rtty { baud: v[0], shift: v[1].abs(), reverse: v[1] < 0.0 }
            }
        };
        let hz: f64 = get("DIGI_HZ").parse().unwrap();
        let mut filter = crate::fir::ChannelFilter::new();
        filter.set(400.0, 4.0 * RATE, &crate::fir::FilterSpec::default());
        let mut d = Digi::new(spec, RATE);
        d.set_range(-400.0, 400.0, 0.0);
        for (k, b) in std::fs::read(get("DIGI_FILE")).unwrap().chunks_exact(4).enumerate() {
            let x = f32::from_le_bytes(b.try_into().unwrap());
            let (s, c) = (std::f64::consts::TAU * hz * k as f64 / (4.0 * RATE)).sin_cos();
            let (i, q) = filter.process(x * c as f32, -x * s as f32);
            if k % 4 == 0 {
                d.push(i, q);
            }
        }
        println!("{}", d.take_text());
    }

    /// `cargo test -p phasent-dsp digi::tests::table -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn table() {
        let sent = TEXT.repeat(2);
        println!("characters wrong, SNR in 2.5 kHz");
        for snr in [0, -2, -4, -5, -6, -7, -8, -9, -10, -11, -12, -13] {
            let mean = |f: &dyn Fn(u32) -> f64| 100.0 * (1..13).map(f).sum::<f64>() / 12.0;
            let psk = mean(&|s| errors(&sent, &decode_psk(31.25, 7.0, 0.0, snr as f64, s, 1.0)));
            let rtty = mean(&|s| errors(&sent.to_uppercase(), &decode_rtty(DigiSpec::Rtty { baud: 45.45, shift: 170.0, reverse: false }, 7.0, snr as f64, s, 1.0)));
            println!("{snr:4} dB   PSK31 {psk:5.1} %   RTTY {rtty:5.1} %");
        }
    }
}
