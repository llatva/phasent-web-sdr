//! Impulse noise blanker for the raw stream, ahead of every narrow filter:
//! after one, a click is smeared out and can no longer be cut away.

const LEN: usize = 256;

pub struct Blanker {
    threshold: f32,
    i: [f32; LEN],
    q: [f32; LEN],
    bad: [bool; LEN],
    pos: usize,
    delay: usize,
    guard: usize,
    max_run: usize,
    rate: f64,
    avg: f32,
    a: f32,
    run: usize,
    after: usize,
    /// Samples left during which nothing is treated as an impulse.
    hold: u32,
    last: (f32, f32),
    step: (f32, f32),
    bridge: usize,
}

impl Blanker {
    pub fn new(rate: f64) -> Self {
        // A click lasts at most 0.5 ms; anything longer is a signal.
        let max_run = ((rate * 0.0005) as usize).clamp(8, 96);
        let guard = (max_run / 6).max(2);
        Self {
            threshold: 0.0,
            i: [0.0; LEN],
            q: [0.0; LEN],
            bad: [false; LEN],
            pos: 0,
            delay: max_run + 2 * guard + 2,
            guard,
            max_run,
            rate,
            avg: 0.0,
            a: (1.0 / (0.02 * rate)) as f32,
            run: 0,
            after: 0,
            hold: 0,
            last: (0.0, 0.0),
            step: (0.0, 0.0),
            bridge: 0,
        }
    }

    /// Threshold as a multiple of the average magnitude; 0 turns it off.
    pub fn set(&mut self, threshold: f64) {
        if self.threshold == 0.0 && threshold > 0.0 {
            // Let the average settle before judging anything.
            self.hold = (0.06 * self.rate) as u32;
            self.bad = [false; LEN];
            self.bridge = 0;
        }
        self.threshold = threshold as f32;
    }

    fn back(&self, n: usize) -> usize {
        (self.pos + LEN - n) % LEN
    }

    #[inline(always)]
    pub fn process(&mut self, i: f32, q: f32) -> (f32, f32) {
        if self.threshold == 0.0 {
            return (i, q);
        }
        self.pos = (self.pos + 1) % LEN;
        let p = self.pos;
        (self.i[p], self.q[p], self.bad[p]) = (i, q, false);

        let m = i.abs() + q.abs();
        if self.hold > 0 {
            self.hold -= 1;
            self.avg += 4.0 * self.a * (m - self.avg);
        } else if m > self.threshold * self.avg.max(1e-6) {
            self.run += 1;
            if self.run == 1 {
                for n in 0..=self.guard {
                    let b = self.back(n);
                    self.bad[b] = true;
                }
            }
            self.bad[p] = true;
            self.after = self.guard;
            if self.run > self.max_run {
                // The start of a real signal: put back what was marked.
                self.bad = [false; LEN];
                self.hold = (0.06 * self.rate) as u32;
                (self.run, self.after) = (0, 0);
            }
        } else {
            self.avg += self.a * (m - self.avg);
            if self.after > 0 {
                self.after -= 1;
                self.bad[p] = true;
            } else {
                self.run = 0;
            }
        }

        let o = self.back(self.delay);
        if !self.bad[o] {
            self.bridge = 0;
            self.last = (self.i[o], self.q[o]);
            return self.last;
        }
        if self.bridge == 0 {
            // Draw a straight line to the first good sample after the gap.
            let mut n = 1;
            while n < self.delay && self.bad[(o + n) % LEN] {
                n += 1;
            }
            let e = (o + n) % LEN;
            let end = if self.bad[e] { (0.0, 0.0) } else { (self.i[e], self.q[e]) };
            let d = (n + 1) as f32;
            self.step = ((end.0 - self.last.0) / d, (end.1 - self.last.1) / d);
            self.bridge = n;
        }
        self.bridge -= 1;
        self.last = (self.last.0 + self.step.0, self.last.1 + self.step.1);
        self.last
    }
}
