/** Synthetic band for development and tests, centred on `CENTRE`. */
export const GENERATOR_CENTRE = 14_100_000;
export const GENERATOR_RATE = 93_750;

const MORSE = '-.-. --.-   -.-. --.-   -.. .   .--. .... .- ... . -. -       ';

/** Offsets from the centre. Tests rely on them. */
export const SIGNALS = { cw: -12_000, usb: 10_000, am: 25_000, nfm: -30_000, drift: 38_000, bpsk: -5_000, qpsk: 4_000, fsk: -18_500 } as const;

/** Symbol rates of the digital signals, and the frequency shift of the FSK in Hz. */
export const DIGITAL = { bpsk: 31.25, qpsk: 500, fsk: 45.45, shift: 170 } as const;

/** Random phase states with smooth transitions, like PSK31: no steps, so little bandwidth. */
function createPsk(states: number, baud: number, rate: number, random: () => number): () => [number, number] {
  const next = () => (2 * Math.PI * (Math.floor(random() * states) + 0.5)) / states;
  let [from, to, t] = [next(), next(), 0];
  return () => {
    t += baud / rate;
    if (t >= 1) [t, from, to] = [t - 1, to, next()];
    const w = Math.cos((Math.PI / 2) * t) ** 2;
    return [w * Math.cos(from) + (1 - w) * Math.cos(to), w * Math.sin(from) + (1 - w) * Math.sin(to)];
  };
}

export function createGenerator(rate: number): (out: Float32Array, frames: number) => void {
  const TAU = 2 * Math.PI;
  const dot = Math.round(rate * 0.06);
  // One entry per dot length: key down or up.
  const keying: number[] = [];
  for (const c of MORSE) keying.push(...(c === '.' ? [1, 0] : c === '-' ? [1, 1, 1, 0] : [0, 0]));
  let n = 0;
  let key = 0;
  let seed = 1;
  const ph = new Float64Array(9);
  const turn = (k: number, hz: number) => (ph[k] = (ph[k] + (TAU * hz) / rate) % TAU);
  const noise = () => {
    // Sum of uniform values from a small LCG; plenty for a noise floor.
    let s = 0;
    for (let k = 0; k < 3; k++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      s += seed;
    }
    return (s / 2147483648) * 3e-4;
  };
  let data = 99;
  const random = () => ((data = (Math.imul(data, 1664525) + 1013904223) >>> 0), data / 4294967296);
  const bpsk = createPsk(2, DIGITAL.bpsk, rate, random);
  const qpsk = createPsk(4, DIGITAL.qpsk, rate, random);
  let [bit, bitTime, shift] = [1, 0, 0];
  return (out, frames) => {
    for (let k = 0; k < frames; k++, n++) {
      const t = n / rate;
      let i = noise();
      let q = noise();
      const add = (p: number, a: number) => {
        i += a * Math.cos(p);
        q += a * Math.sin(p);
      };
      key += (keying[Math.floor(n / dot) % keying.length] - key) * 0.002;
      add(turn(0, SIGNALS.cw), 0.01 * key);
      // Two-tone "speech" with syllables, above a suppressed carrier.
      const talk = Math.max(0, Math.sin(TAU * 1.7 * t) * Math.sin(TAU * 0.23 * t + 1));
      add(turn(1, SIGNALS.usb + 700 + 150 * Math.sin(TAU * 0.9 * t)), 0.01 * talk);
      add(turn(2, SIGNALS.usb + 1900), 0.004 * talk);
      add(turn(3, SIGNALS.am), 0.02 * (1 + 0.6 * Math.sin(TAU * 600 * t) * (0.6 + 0.4 * Math.sin(TAU * 0.5 * t))));
      add(turn(4, SIGNALS.nfm + 2500 * Math.sin(TAU * 1000 * t)), 0.006);
      add(turn(5, SIGNALS.drift + 3000 * Math.sin(TAU * 0.05 * t)), 0.0015);
      const modulated = (p: number, [a, b]: [number, number], level: number) => {
        i += level * (a * Math.cos(p) - b * Math.sin(p));
        q += level * (a * Math.sin(p) + b * Math.cos(p));
      };
      modulated(turn(6, SIGNALS.bpsk), bpsk(), 0.004);
      modulated(turn(7, SIGNALS.qpsk), qpsk(), 0.006);
      bitTime += DIGITAL.fsk / rate;
      if (bitTime >= 1) [bitTime, bit] = [bitTime - 1, random() < 0.5 ? -1 : 1];
      shift += (bit - shift) * 0.004;
      add(turn(8, SIGNALS.fsk + (DIGITAL.shift / 2) * shift), 0.004);
      out[2 * k] = i;
      out[2 * k + 1] = q;
    }
  };
}
