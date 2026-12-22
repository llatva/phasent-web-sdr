/** Synthetic band for development and tests, centred on `CENTRE`. */
export const GENERATOR_CENTRE = 14_100_000;
export const GENERATOR_RATE = 93_750;

const MORSE = '-.-. --.-   -.-. --.-   -.. .   .--. .... .- ... . -. -       ';

/** Offsets from the centre. Tests rely on them. */
export const SIGNALS = { cw: -12_000, usb: 10_000, am: 25_000, nfm: -30_000, drift: 38_000 } as const;

export function createGenerator(rate: number): (out: Float32Array, frames: number) => void {
  const TAU = 2 * Math.PI;
  const dot = Math.round(rate * 0.06);
  // One entry per dot length: key down or up.
  const keying: number[] = [];
  for (const c of MORSE) keying.push(...(c === '.' ? [1, 0] : c === '-' ? [1, 1, 1, 0] : [0, 0]));
  let n = 0;
  let key = 0;
  let seed = 1;
  const ph = new Float64Array(8);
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
      out[2 * k] = i;
      out[2 * k + 1] = q;
    }
  };
}
