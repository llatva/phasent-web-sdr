//! Morse decoder: filtered I/Q in, text out.
//!
//! Every hop looks again at the last few seconds as a whole: the strongest
//! tone, its envelope through a filter matched to the sending speed, and the
//! level that separates key down from key up. Decisions are made some time
//! behind the newest sample, so all of these already fit the first character
//! after a pause.

use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use std::{collections::VecDeque, f32::consts::TAU, sync::Arc};

const FFT: usize = 256;
const HOP: usize = 128;
/// Samples per envelope value.
const ENV: usize = 8;
const WINDOW: usize = 60 * HOP;
const VALUES: usize = WINDOW / ENV;
/// Distance of the decision point from the newest sample, in envelope values.
const AHEAD: usize = 18 * HOP / ENV;

/// Ratio of mean key-down to mean key-up level below which there is no signal.
/// Noise alone gives about 2.4.
const PRESENT: f32 = 2.9;
/// Mean squared logarithmic timing error above which it is not Morse.
const MISFIT: f32 = 0.085;
/// Sending speeds, in words per minute.
const SLOWEST: f32 = 5.0;
const FASTEST: f32 = 60.0;
const HISTORY: usize = 40;
/// Below anything a receiver delivers: -160 dBFS.
const NO_DATA: f32 = 1e-8;

/// Shown for a well-timed character that does not exist.
const UNKNOWN: char = '*';

const CODES: &[(&str, char)] = &[
    (".-", 'A'), ("-...", 'B'), ("-.-.", 'C'), ("-..", 'D'), (".", 'E'), ("..-.", 'F'), ("--.", 'G'),
    ("....", 'H'), ("..", 'I'), (".---", 'J'), ("-.-", 'K'), (".-..", 'L'), ("--", 'M'), ("-.", 'N'),
    ("---", 'O'), (".--.", 'P'), ("--.-", 'Q'), (".-.", 'R'), ("...", 'S'), ("-", 'T'), ("..-", 'U'),
    ("...-", 'V'), (".--", 'W'), ("-..-", 'X'), ("-.--", 'Y'), ("--..", 'Z'),
    (".-.-", 'Ä'), ("---.", 'Ö'), (".--.-", 'Å'), ("..--", 'Ü'), ("..-..", 'É'),
    (".----", '1'), ("..---", '2'), ("...--", '3'), ("....-", '4'), (".....", '5'),
    ("-....", '6'), ("--...", '7'), ("---..", '8'), ("----.", '9'), ("-----", '0'),
    (".-.-.-", '.'), ("--..--", ','), ("..--..", '?'), ("-..-.", '/'), ("-...-", '='), (".-.-.", '+'),
    ("-....-", '-'), (".--.-.", '@'), ("---...", ':'), (".----.", '\''), ("-.--.", '('), ("-.--.-", ')'),
    (".-..-.", '"'), ("-.-.--", '!'), ("-.-.-.", ';'),
];
/// Procedure signals that are not also punctuation.
const PROSIGNS: &[(&str, &str)] = &[("...-.-", "<SK>"), ("........", "<HH>"), ("...-.", "<SN>"), (".-...", "<AS>"), ("-.-.-", "<KA>")];

#[derive(Clone, Copy)]
struct Element {
    mark: f32,
    space: f32,
}

pub struct CwDecoder {
    rate: f32,
    fft: Arc<dyn Fft<f32>>,
    hann: Vec<f32>,
    buf: Vec<Complex32>,
    /// The last `WINDOW` samples, then room for the next hop.
    z: Vec<Complex32>,
    fresh: usize,
    sums: Vec<Complex32>,
    env: Vec<f32>,
    power: Vec<f32>,
    averaged: u32,
    /// Range in which to look for a tone, and the one in use, in Hz.
    lo: f32,
    hi: f32,
    wanted: f32,
    tone: f32,

    /// Key state, its duration, and that of a possible change, in values.
    down: bool,
    len: f32,
    tentative: f32,
    is_on: bool,

    pending: Vec<Element>,
    durations: VecDeque<(f32, bool)>,
    dit: f32,
    locked: bool,
    fits: bool,
    word_open: bool,
    text: String,
}

impl CwDecoder {
    /// `rate` should be about 3 kHz.
    pub fn new(rate: f64) -> Self {
        let rate = rate as f32;
        Self {
            rate,
            fft: FftPlanner::new().plan_fft_forward(FFT),
            hann: (0..FFT).map(|k| 0.5 - 0.5 * (TAU * k as f32 / FFT as f32).cos()).collect(),
            buf: vec![Complex32::default(); FFT],
            z: vec![Complex32::default(); WINDOW + HOP],
            fresh: 0,
            sums: vec![Complex32::default(); WINDOW + 1],
            env: vec![0.0; VALUES],
            power: vec![0.0; FFT],
            averaged: 0,
            lo: -250.0,
            hi: 250.0,
            wanted: 0.0,
            tone: 0.0,
            down: false,
            len: 0.0,
            tentative: 0.0,
            is_on: false,
            pending: Vec::new(),
            durations: VecDeque::new(),
            dit: 1.2 / 20.0 * rate / ENV as f32,
            locked: false,
            fits: false,
            word_open: false,
            text: String::new(),
        }
    }

    /// Where to look: passband edges and the dial, relative to the input's 0 Hz.
    pub fn set_range(&mut self, lo: f64, hi: f64, wanted: f64) {
        (self.lo, self.hi, self.wanted) = (lo as f32, hi as f32, wanted as f32);
        self.tone = self.tone.clamp(self.lo, self.hi);
    }

    /// Forgets the signal but not the speed, for example after retuning.
    pub fn reset(&mut self) {
        self.z.fill(Complex32::default());
        self.power.fill(0.0);
        self.averaged = 0;
        self.tone = self.wanted;
        (self.down, self.len, self.tentative, self.is_on) = (false, 0.0, 0.0, false);
        self.unlock();
    }

    /// Follows a change of tuning that lowers every frequency by `hz`.
    pub fn shift(&mut self, hz: f64) {
        if hz.abs() > 100.0 {
            return self.reset();
        }
        // Small steps keep the copy going: move what is stored as well.
        let hz = hz as f32;
        for (k, z) in self.z.iter_mut().enumerate() {
            let t = (k as f32 - (WINDOW + self.fresh) as f32) / self.rate;
            *z *= Complex32::from_polar(1.0, -TAU * hz * t);
        }
        self.averaged = 0;
        self.tone = (self.tone - hz).clamp(self.lo, self.hi);
    }

    fn unlock(&mut self) {
        self.pending.clear();
        self.durations.clear();
        self.locked = false;
        self.fits = false;
    }

    /// Text decoded since the last call.
    pub fn take_text(&mut self) -> String {
        std::mem::take(&mut self.text)
    }

    /// Sending speed in words per minute, or 0 without a signal.
    pub fn wpm(&self) -> f32 {
        if self.locked { 1.2 * self.rate / ENV as f32 / self.dit } else { 0.0 }
    }

    #[inline(always)]
    pub fn push(&mut self, i: f32, q: f32) {
        self.z[WINDOW + self.fresh] = Complex32::new(i, q);
        self.fresh += 1;
        if self.fresh == HOP {
            self.fresh = 0;
            self.z.copy_within(HOP.., 0);
            self.hop();
        }
    }

    fn hop(&mut self) {
        self.find_tone();
        self.envelope();
        let at = VALUES - AHEAD - HOP / ENV;
        let threshold = self.threshold(at + HOP / ENV / 2);
        for k in at..at + HOP / ENV {
            let on = match threshold {
                Some((t, h)) => self.env[k] > if self.is_on { t - h } else { t + h },
                None => false,
            };
            self.is_on = on;
            self.key(on);
        }
    }

    fn find_tone(&mut self) {
        for (k, b) in self.buf.iter_mut().enumerate() {
            *b = self.z[WINDOW - FFT + k] * self.hann[k];
        }
        self.fft.process(&mut self.buf);
        self.averaged += 1;
        let a = (1.0 / self.averaged as f32).max(0.04);
        for (p, b) in self.power.iter_mut().zip(&self.buf) {
            *p += a * (b.norm_sqr() - *p);
        }
        let hz = self.rate / FFT as f32;
        let bin = |k: i32| self.power[k.rem_euclid(FFT as i32) as usize];
        // A signal near the dial is probably the wanted one.
        let score = |k: i32| bin(k) / (1.0 + ((k as f32 * hz - self.wanted) / 150.0).powi(2));
        let range = (self.lo / hz).ceil() as i32..=(self.hi / hz).floor() as i32;
        let Some(best) = range.clone().max_by(|a, b| score(*a).total_cmp(&score(*b))) else { return };
        let mut all: Vec<f32> = range.map(bin).collect();
        all.sort_by(f32::total_cmp);
        // Judge noise by the lower quarter: a strong signal fills many bins.
        if bin(best) < 4.0 * all[all.len() / 4] {
            return;
        }
        let now = (self.tone / hz).round() as i32;
        if (best - now).abs() > 1 && score(best) < 2.0 * score(now) {
            return;
        }
        let (l, c, r) = (bin(best - 1).sqrt(), bin(best).sqrt(), bin(best + 1).sqrt());
        let shift = ((r - l) / (l + c + r + 1e-20)).clamp(-0.5, 0.5) * 1.5;
        self.tone = ((best as f32 + shift.clamp(-0.5, 0.5)) * hz).clamp(self.lo, self.hi);
    }

    fn envelope(&mut self) {
        let step = Complex32::from_polar(1.0, -TAU * self.tone / self.rate);
        let mut turn = Complex32::new(1.0, 0.0);
        let mut sum = Complex32::default();
        for k in 0..WINDOW {
            sum += self.z[k] * turn;
            self.sums[k + 1] = sum;
            turn *= step;
            if k % 256 == 255 {
                turn /= turn.norm();
            }
        }
        let dit = self.dit * ENV as f32;
        let half = if self.locked { 0.3 * dit } else { 0.012 * self.rate };
        let half = (half as usize).clamp(8, (0.05 * self.rate) as usize);
        for (k, e) in self.env.iter_mut().enumerate() {
            let c = k * ENV + ENV / 2;
            let (a, b) = (c.saturating_sub(half), (c + half).min(WINDOW));
            *e = (self.sums[b] - self.sums[a]).norm() / (b - a) as f32;
        }
    }

    /// Mean levels with the key up and down: two-means clustering in which
    /// each value counts by its weight.
    fn levels(&self, start: f32, weight: impl Fn(usize) -> f32) -> (f32, f32) {
        let mut t = start;
        let (mut low, mut high) = (0.0, 0.0);
        for _ in 0..12 {
            let (mut sl, mut nl, mut sh, mut nh) = (0.0, 1e-9, 0.0, 1e-9);
            for (k, &v) in self.env.iter().enumerate() {
                // Missing samples are not silence.
                if v < NO_DATA {
                    continue;
                }
                let w = weight(k);
                if v > t { (sh, nh) = (sh + w * v, nh + w) } else { (sl, nl) = (sl + w * v, nl + w) }
            }
            (low, high) = (sl / nl, sh / nh);
            let next = 0.5 * (low + high);
            if (next - t).abs() < 1e-3 * t {
                break;
            }
            t = next;
        }
        (low, high)
    }

    /// Level between key up and key down around `at`, and the hysteresis.
    fn threshold(&self, at: usize) -> Option<(f32, f32)> {
        let peak = self.env.iter().fold(0.0f32, |m, v| m.max(*v));
        let (low, high) = self.levels(0.5 * peak, |_| 1.0);
        if high < NO_DATA || high < PRESENT * low {
            return None;
        }
        // Follow fading: look again with the nearest second counting most.
        let near = |k: usize| 1.0 / (1.0 + ((k as f32 - at as f32) * ENV as f32 / self.rate / 0.5).powi(4));
        let peak = self.env.iter().enumerate().fold(0.0f32, |m, (k, v)| m.max(near(k) * v));
        let (near_low, near_high) = self.levels(0.5 * peak, near);
        // Key-up noise from its lower quarter, which weak marks cannot raise.
        // The mean of noise is 1.65 times its 25th percentile.
        let mut all: Vec<f32> = self.env.iter().copied().filter(|v| *v >= NO_DATA).collect();
        let quarter = all.len() / 4;
        let noise = 1.65 * *all.select_nth_unstable_by(quarter, f32::total_cmp).1;
        // In a pause there is only noise nearby.
        let faded = near_high > PRESENT * near_low.max(noise) && near_high > 0.1 * high;
        let (low, high) = if faded { (near_low, near_high) } else { (low, high) };
        Some(((0.5 * (low + high)).max(1.9 * noise.min(low)), 0.06 * (high - low)))
    }

    /// Measures durations; changes that are too short to be keying are ignored.
    fn key(&mut self, on: bool) {
        if on == self.down {
            self.len += self.tentative + 1.0;
            self.tentative = 0.0;
        } else {
            self.tentative += 1.0;
            let limit = if self.locked { 0.3 * self.dit } else { 0.01 * self.rate / ENV as f32 };
            if self.tentative >= limit {
                self.changed();
                (self.down, self.len, self.tentative) = (on, self.tentative, 0.0);
            }
        }
        if !self.down {
            self.gap();
        }
    }

    fn remember(&mut self, len: f32, mark: bool) {
        if self.durations.len() == HISTORY {
            self.durations.pop_front();
        }
        self.durations.push_back((len.ln(), mark));
    }

    fn changed(&mut self) {
        let len = self.len.max(1.0);
        if !self.down {
            if let Some(e) = self.pending.last_mut() {
                e.space = len;
            }
            if !self.durations.is_empty() {
                self.remember(len, false);
            }
            return;
        }
        self.remember(len, true);
        self.pending.push(Element { mark: len, space: 0.0 });
        if self.locked {
            self.estimate();
        } else if self.pending.len() >= 8 {
            self.acquire();
        }
        // Not Morse: do not collect it forever.
        if self.pending.len() > 24 {
            self.pending.drain(..12);
        }
    }

    fn acquire(&mut self) {
        self.estimate();
        self.locked = self.fits;
    }

    /// Finds the dot length that explains the recent durations best.
    fn estimate(&mut self) {
        let values = self.rate / ENV as f32;
        let (l3, l7) = (3f32.ln(), 7f32.ln());
        let mut best = (f32::MAX, self.dit, 0.0);
        let mut d = 1.2 / FASTEST * values;
        while d < 1.2 / SLOWEST * values {
            let ld = d.ln();
            let (mut cost, mut weight, mut w) = (0.0, 0.0, 1.0);
            for &(x, mark) in self.durations.iter().rev() {
                let x = x - ld;
                let c = if mark {
                    (x * x).min((x - l3).powi(2))
                } else {
                    // Long gaps are rarer, which tells dots at one speed from
                    // dashes at three times that speed.
                    (x * x).min((x - l3).powi(2) + 0.03).min((x - l7).min(0.0).powi(2) + 0.05)
                };
                cost += w * c.min(0.3);
                weight += w;
                w *= 0.94;
            }
            let misfit = cost / weight;
            // The speed rarely changes much.
            let jump = 0.01 * (d / self.dit).ln().powi(2);
            if misfit + jump < best.0 {
                best = (misfit + jump, d, misfit);
            }
            d *= 1.02;
        }
        self.dit = best.1;
        self.fits = best.2 < MISFIT;
    }

    /// The key is up: finish the character, the word or the transmission.
    fn gap(&mut self) {
        let seconds = self.len * ENV as f32 / self.rate;
        if !self.locked {
            if !self.pending.is_empty() && seconds > 0.8 && self.len > 7.0 * self.dit {
                // One or two marks alone are more likely noise.
                if self.pending.len() >= 3 {
                    self.acquire();
                }
                if !self.locked {
                    self.unlock();
                }
            }
            return;
        }
        if !self.pending.is_empty() && self.len >= 2.0 * self.dit {
            self.decode();
        }
        if self.word_open && self.len >= 5.0 * self.dit {
            self.text.push(' ');
            self.word_open = false;
        }
        if seconds > 4.0 && self.len > 14.0 * self.dit {
            self.unlock();
        }
    }

    fn decode(&mut self) {
        let mut code = String::new();
        let mut pending = std::mem::take(&mut self.pending);
        if let Some(e) = pending.last_mut() {
            e.space = self.len;
        }
        for (k, e) in pending.iter().enumerate() {
            code.push(if e.mark < 1.8 * self.dit { '.' } else { '-' });
            if e.space < 2.0 * self.dit {
                continue;
            }
            if self.fits {
                self.emit(&code);
            }
            code.clear();
            if e.space >= 5.0 * self.dit && k + 1 < pending.len() && self.word_open {
                self.text.push(' ');
                self.word_open = false;
            }
        }
    }

    fn emit(&mut self, code: &str) {
        if let Some((_, c)) = CODES.iter().find(|(m, _)| *m == code) {
            self.text.push(*c);
        } else if let Some((_, s)) = PROSIGNS.iter().find(|(m, _)| *m == code) {
            self.text.push_str(s);
        } else {
            self.text.push(UNKNOWN);
        }
        self.word_open = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 93750.0 / 32.0;
    const TEXT: &str = "CQ CQ DE OH3HZB OH3HZB K  R R DE G4ABC GM UR RST 599 5NN NAME IS JOHN QTH LONDON = WX RAIN ES 12C HW? 73 TU";

    struct Rng(u64);
    impl Rng {
        fn uniform(&mut self) -> f64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
        fn normal(&mut self) -> f64 {
            (-2.0 * (1.0 - self.uniform()).ln()).sqrt() * (std::f64::consts::TAU * self.uniform()).cos()
        }
    }

    #[derive(Clone, Copy)]
    struct Air {
        wpm: f64,
        /// In a 2500 Hz bandwidth, the usual reference.
        snr: f64,
        tone: f64,
        jitter: f64,
        /// Extra key-down time in dots, taken from the spaces.
        weight: f64,
        fading: f64,
        lead: f64,
        seed: u64,
    }
    const CLEAN: Air = Air { wpm: 20.0, snr: 30.0, tone: 0.0, jitter: 0.0, weight: 0.0, fading: 0.0, lead: 1.0, seed: 1 };

    /// Durations in seconds, key up first.
    fn keying(text: &str, a: &Air, rng: &mut Rng) -> Vec<f64> {
        let dit = 1.2 / a.wpm;
        let mut runs = vec![a.lead];
        for c in text.chars() {
            if c == ' ' {
                *runs.last_mut().unwrap() += 4.0 * dit;
                continue;
            }
            for e in CODES.iter().find(|(_, x)| *x == c).unwrap().0.chars() {
                let mut j = || 1.0 + a.jitter * rng.normal().clamp(-2.0, 2.0);
                let mark = if e == '.' { 1.0 } else { 3.0 };
                runs.push(dit * (mark * j() + a.weight));
                runs.push(dit * (j() - a.weight));
            }
            *runs.last_mut().unwrap() += 2.0 * dit;
        }
        *runs.last_mut().unwrap() += 3.0;
        runs
    }

    fn feed(d: &mut CwDecoder, text: &str, a: Air) -> String {
        let mut rng = Rng(a.seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
        let runs = keying(text, &a, &mut rng);
        let sigma = (10f64.powf(-a.snr / 10.0) * RATE / 2500.0 / 2.0).sqrt();
        let (mut n, mut end, mut key) = (0u64, 0.0, 0.0);
        for (k, r) in runs.iter().enumerate() {
            end += r;
            while (n as f64) < end * RATE {
                let t = n as f64 / RATE;
                key += 0.12 * ((k % 2) as f64 - key);
                let fade = 10f64.powf(a.fading / 20.0 * ((std::f64::consts::TAU * 0.15 * t).sin() - 1.0) / 2.0);
                let (s, c) = (std::f64::consts::TAU * a.tone * t).sin_cos();
                let m = 0.01 * key * fade;
                d.push((m * c + 0.01 * sigma * rng.normal()) as f32, (m * s + 0.01 * sigma * rng.normal()) as f32);
                n += 1;
            }
        }
        d.take_text()
    }

    /// Share of characters wrong, missing or extra.
    fn errors(sent: &str, got: &str) -> f64 {
        let words = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").chars().collect::<Vec<_>>();
        let (a, b) = (words(sent), words(got));
        let mut row: Vec<usize> = (0..=b.len()).collect();
        for (i, x) in a.iter().enumerate() {
            let mut diagonal = row[0];
            row[0] = i + 1;
            for (j, y) in b.iter().enumerate() {
                let above = row[j + 1];
                row[j + 1] = (diagonal + (x != y) as usize).min(above + 1).min(row[j] + 1);
                diagonal = above;
            }
        }
        row[b.len()] as f64 / a.len() as f64
    }

    fn rate(a: Air) -> f64 {
        (1..=6).map(|seed| errors(TEXT, &feed(&mut CwDecoder::new(RATE), TEXT, Air { seed, ..a }))).sum::<f64>() / 6.0
    }

    fn copy(a: Air) -> String {
        feed(&mut CwDecoder::new(RATE), TEXT, a)
    }

    #[test]
    fn copies_every_speed_cleanly() {
        let sent = TEXT.split_whitespace().collect::<Vec<_>>().join(" ");
        for wpm in [8.0, 20.0, 35.0, 50.0] {
            assert_eq!(copy(Air { wpm, tone: -80.0, ..CLEAN }).trim(), sent, "{wpm}");
        }
        for weight in [0.25, -0.25] {
            assert_eq!(copy(Air { weight, ..CLEAN }).trim(), sent, "{weight}");
        }
        let mut d = CwDecoder::new(RATE);
        feed(&mut d, "CQ CQ", CLEAN);
        assert!((d.wpm() - 20.0).abs() < 1.0, "{}", d.wpm());
    }

    #[test]
    fn copies_weak_uneven_and_fading_signals() {
        for (a, limit) in [
            (Air { snr: -3.0, jitter: 0.08, ..CLEAN }, 0.02),
            (Air { snr: -5.0, wpm: 13.0, jitter: 0.08, ..CLEAN }, 0.03),
            (Air { jitter: 0.2, ..CLEAN }, 0.03),
            (Air { fading: 15.0, snr: 12.0, ..CLEAN }, 0.04),
        ] {
            let e = rate(a);
            assert!(e < limit, "{e} at {} dB", a.snr);
        }
    }

    #[test]
    fn stays_silent_without_morse() {
        for seed in 1..=3 {
            assert_eq!(feed(&mut CwDecoder::new(RATE), "", Air { snr: 0.0, lead: 120.0, seed, ..CLEAN }), "");
        }
        // A steady carrier.
        let mut d = CwDecoder::new(RATE);
        for n in 0..(20.0 * RATE) as usize {
            let (s, c) = (n as f32 * 0.05).sin_cos();
            d.push(0.01 * c, 0.01 * s);
        }
        assert_eq!(d.take_text(), "");
    }

    #[test]
    fn follows_another_station_and_small_tuning_steps() {
        let mut d = CwDecoder::new(RATE);
        assert_eq!(feed(&mut d, "CQ DE OH3HZB K", CLEAN).trim(), "CQ DE OH3HZB K");
        let other = Air { wpm: 32.0, tone: 120.0, lead: 3.0, ..CLEAN };
        assert_eq!(feed(&mut d, "OH3HZB DE G4ABC K", other).trim(), "OH3HZB DE G4ABC K");

        // Tuned by 20 Hz in the middle of a transmission.
        let mut d = CwDecoder::new(RATE);
        let step = std::f64::consts::TAU / RATE;
        let runs = keying("PARIS PARIS PARIS PARIS", &CLEAN, &mut Rng(1));
        let (mut n, mut end, mut phase, mut moved) = (0.0, 0.0, 0.0f64, false);
        for (k, r) in runs.iter().enumerate() {
            end += r * RATE;
            while n < end {
                if !moved && n > 6.0 * RATE {
                    d.shift(20.0);
                    moved = true;
                }
                phase += step * if moved { 30.0 } else { 50.0 };
                let m = 0.01 * (k % 2) as f64;
                d.push((m * phase.cos()) as f32, (m * phase.sin()) as f32);
                n += 1.0;
            }
        }
        assert_eq!(d.take_text().trim(), "PARIS PARIS PARIS PARIS");
    }

    #[test]
    #[ignore = "prints a table for tuning"]
    fn table() {
        let row = |wpm: f64| {
            let line: Vec<String> = [20.0, 6.0, 0.0, -3.0, -5.0, -7.0, -9.0].iter()
                .map(|&snr| format!("{:5.1}", 100.0 * rate(Air { wpm, snr, tone: 37.0, jitter: 0.08, ..CLEAN }))).collect();
            format!("{wpm:4} wpm, 20..-9 dB: {}", line.join(" "))
        };
        let more = [
            ("jitter 20 %", Air { jitter: 0.2, ..CLEAN }),
            ("heavy", Air { weight: 0.25, ..CLEAN }),
            ("light", Air { weight: -0.25, ..CLEAN }),
            ("fading 15 dB", Air { fading: 15.0, snr: 12.0, ..CLEAN }),
            ("fading 25 dB", Air { fading: 25.0, snr: 20.0, ..CLEAN }),
            ("tone 190", Air { tone: 190.0, snr: 0.0, ..CLEAN }),
        ];
        std::thread::scope(|s| {
            let rows: Vec<_> = [8.0, 13.0, 20.0, 30.0, 40.0, 50.0].map(|w| s.spawn(move || row(w))).into_iter().collect();
            for (n, a) in more {
                println!("{n}: {:.1} %", 100.0 * rate(a));
            }
            rows.into_iter().for_each(|r| println!("{}", r.join().unwrap()));
        });
        println!("{}", feed(&mut CwDecoder::new(RATE), TEXT, Air { snr: 0.0, jitter: 0.08, ..CLEAN }));
        println!("{}", feed(&mut CwDecoder::new(RATE), TEXT, Air { fading: 15.0, snr: 12.0, ..CLEAN }));
        println!("{}", feed(&mut CwDecoder::new(RATE), TEXT, Air { snr: -7.0, jitter: 0.08, ..CLEAN }));
        for seed in 1..=5 {
            println!("noise, 5 min: {:?}", feed(&mut CwDecoder::new(RATE), "", Air { snr: 0.0, lead: 300.0, seed, ..CLEAN }));
        }
    }
}
