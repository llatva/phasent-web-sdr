import { describe, expect, it } from 'vitest';
import { createRing, RingReader, RingWriter } from './ring';

const seq = (from: number, n: number) => Float32Array.from({ length: n * 2 }, (_, k) => from + (k >> 1) + (k & 1) / 2);

describe('ring', () => {
  it('keeps order across the wrap point for independent readers', () => {
    const ring = createRing(64, 2);
    const w = new RingWriter(ring);
    const a = new RingReader(ring);
    const b = new RingReader(ring);
    const out = new Float32Array(80);
    let next = 0;
    for (let round = 0; round < 20; round++) {
      w.write(seq(next, 20), 20);
      expect(a.available()).toBe(20);
      a.read(out, 20);
      expect(out.slice(0, 40)).toEqual(seq(next, 20));
      if (round % 2) {
        b.read(out, 40);
        expect(out.slice(0, 80)).toEqual(seq(next - 20, 40));
      }
      next += 20;
    }
    expect(a.lost + b.lost).toBe(0);
  });

  it('survives the 32-bit counter wrapping', () => {
    const ring = createRing(64, 2);
    new Int32Array(ring.sab)[0] = 0x7ffffff8;
    const r = new RingReader(ring);
    const w = new RingWriter(ring);
    w.writePair(new Float32Array(20).fill(1), new Float32Array(20).fill(2));
    expect(r.available()).toBe(20);
    const out = new Float32Array(40);
    r.read(out, 20);
    expect(out[38]).toBe(1);
    expect(out[39]).toBe(2);
  });

  it('swaps channels when asked, also across the wrap point', () => {
    const ring = createRing(8, 2);
    const w = new RingWriter(ring, true);
    const r = new RingReader(ring);
    const out = new Float32Array(12);
    for (let round = 0; round < 3; round++) {
      w.write(Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12), 6);
      r.read(out, 6);
      expect([...out]).toEqual([2, 1, 4, 3, 6, 5, 8, 7, 10, 9, 12, 11]);
    }
  });

  it('drops the oldest data and counts it when a reader is late', () => {
    const ring = createRing(64, 2);
    const w = new RingWriter(ring);
    const r = new RingReader(ring);
    for (let k = 0; k < 10; k++) w.write(seq(k * 10, 10), 10);
    expect(r.available()).toBe(32);
    expect(r.lost).toBe(68);
    const out = new Float32Array(2);
    r.read(out, 1);
    expect(out[0]).toBe(68);
  });
});
