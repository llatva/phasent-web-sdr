import { describe, expect, it } from 'vitest';
import { centreFromName, decodeFrames, readWavInfo } from '../sources/wav';
import { encode, recordingName, wavHeader, type WavFormat } from './wav-writer';

const start = new Date('2026-12-22T19:05:12.345Z');

describe('recordings', () => {
  it('can be read back exactly, with the centre frequency', async () => {
    const samples = Float32Array.of(0.5, -0.25, -1, 0.999, 3 / 32768, -7 / 32768);
    for (const bits of [16, 24] as const) {
      const f: WavFormat = { channels: 2, rate: 93750, bits, centreHz: 14_100_000, start };
      const data = new DataView(new ArrayBuffer((samples.length * bits) / 8));
      encode(samples, samples.length, bits, data, 0);
      const file = new Blob([wavHeader(f, data.byteLength), data]);
      const info = await readWavInfo(file);
      expect(info).toMatchObject({ rate: 93750, bits, frames: 3, centreHz: 14_100_000 });
      const out = new Float32Array(6);
      decodeFrames(new DataView(await file.slice(info.dataStart).arrayBuffer()), info, out);
      out.forEach((x, k) => expect(Math.abs(x - samples[k])).toBeLessThanOrEqual(0.5 / 2 ** (bits - 1)));
    }
  });

  it('clips instead of wrapping', () => {
    const v = new DataView(new ArrayBuffer(4));
    encode(Float32Array.of(1.5, -1.5), 2, 16, v, 0);
    expect([v.getInt16(0, true), v.getInt16(2, true)]).toEqual([32767, -32768]);
  });

  it('has a name that carries time and frequency', () => {
    const name = recordingName(start, 7_050_000, 'IQ');
    expect(name).toBe('phasent_20261222_190512Z_7050000Hz_IQ');
    expect(centreFromName(name)).toBe(7_050_000);
  });
});
