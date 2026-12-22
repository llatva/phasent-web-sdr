import { describe, expect, it } from 'vitest';
import { IQ_HEADER_BYTES, IQ_MAGIC, IqParser, type IqBlock } from './iq-protocol';

function block(first: number, samples: number[], bits: 16 | 24, lo = 14_090_000): Uint8Array {
  const out = new Uint8Array(IQ_HEADER_BYTES + (samples.length * bits) / 8);
  const v = new DataView(out.buffer);
  v.setUint32(0, IQ_MAGIC, true);
  v.setUint8(4, 1);
  v.setUint8(5, IQ_HEADER_BYTES);
  v.setUint8(6, bits);
  v.setUint32(12, 93750, true);
  v.setUint32(16, lo, true);
  v.setBigUint64(20, BigInt(first), true);
  v.setUint16(28, samples.length / 2, true);
  samples.forEach((s, k) => {
    const p = IQ_HEADER_BYTES + (k * bits) / 8;
    if (bits === 16) v.setInt16(p, s, true);
    else {
      v.setUint16(p, s & 0xffff, true);
      v.setInt8(p + 2, s >> 16);
    }
  });
  return out;
}

function parse(bytes: Uint8Array, chunk: number) {
  const got: IqBlock[] = [];
  const p = new IqParser((b) => got.push({ ...b, samples: b.samples.slice() }));
  for (let k = 0; k < bytes.length; k += chunk)
    p.push(new DataView(bytes.buffer, k, Math.min(chunk, bytes.length - k)));
  return { got, p };
}

describe('bulk I/Q protocol', () => {
  const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));

  it('parses 16 and 24 bit blocks however they are split', () => {
    const bytes = join(block(0, [16384, -32768], 16), block(1, [4194304, -8388608, -1, 1], 24));
    for (const chunk of [1, 7, 64, 1000]) {
      const { got } = parse(bytes, chunk);
      expect(got.map((b) => [...b.samples])).toEqual([[0.5, -1], [0.5, -1, -1 / 8388608, 1 / 8388608]]);
      expect(got[0].loHz).toBe(14_090_000);
      expect(got.every((b) => b.gap === 0)).toBe(true);
    }
  });

  it('resynchronises after garbage and reports the gap', () => {
    const bytes = join(block(100, [1, 2], 16), Uint8Array.of(1, 2, 3, 4, 5), block(151, [3, 4], 16));
    const { got, p } = parse(bytes, 64);
    expect(got.map((b) => b.gap)).toEqual([0, 50]);
    expect(p.skipped).toBe(5);
  });
});
