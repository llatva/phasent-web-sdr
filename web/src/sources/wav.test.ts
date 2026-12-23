import { describe, expect, it } from 'vitest';
import { wavHeader } from '../recording/wav-writer';
import { centreFromName, decodeFrames, readWavInfo, startFromName } from './wav';

function wav(bits: number, data: number[], channels = 2): Blob {
  const b = new DataView(new ArrayBuffer(54 + data.length));
  const s = (at: number, t: string) => [...t].forEach((c, k) => b.setUint8(at + k, c.charCodeAt(0)));
  s(0, 'RIFF');
  s(8, 'WAVE');
  s(12, 'LIST'); // An odd-sized chunk before the format must be skipped.
  b.setUint32(16, 1, true);
  s(22, 'fmt ');
  b.setUint32(26, 16, true);
  b.setUint16(30, 1, true);
  b.setUint16(32, channels, true);
  b.setUint32(34, 93750, true);
  b.setUint16(44, bits, true);
  s(46, 'data');
  b.setUint32(50, data.length, true);
  data.forEach((x, k) => b.setUint8(54 + k, x));
  return new Blob([b]);
}

describe('I/Q WAV files', () => {
  it('reads the format and samples', async () => {
    const file = wav(24, [0, 0, 0x40, 0, 0, 0x80]);
    const info = await readWavInfo(file);
    expect(info).toEqual({ rate: 93750, bits: 24, float: false, dataStart: 54, frames: 1 });
    const out = new Float32Array(2);
    decodeFrames(new DataView(await file.slice(54).arrayBuffer()), info, out);
    expect([...out]).toEqual([0.5, -1]);
  });

  it('finds the start time', async () => {
    const start = new Date('2026-12-22T19:05:12.345Z');
    const info = await readWavInfo(new Blob([wavHeader({ channels: 2, rate: 93750, bits: 16, centreHz: 14_100_000, start }, 4), new Uint8Array(4)]));
    expect(info).toMatchObject({ startMs: start.getTime(), centreHz: 14_100_000 });
    expect(startFromName('phasent_20261222_190512Z_14100000Hz_IQ.wav')).toBe(Date.UTC(2026, 11, 22, 19, 5, 12));
    expect(startFromName('band_7050000Hz.wav')).toBeUndefined();
  });

  it('explains unusable files', async () => {
    await expect(readWavInfo(new Blob(['hello']))).rejects.toThrow('not a WAV');
    await expect(readWavInfo(wav(16, [0, 0], 1))).rejects.toThrow('two channels');
  });

  it('finds the centre frequency in common names', () => {
    expect(centreFromName('SDRSharp_20240101_120000Z_7050000Hz_IQ.wav')).toBe(7_050_000);
    expect(centreFromName('HDSDR_20240101_120000Z_14070kHz_RF.wav')).toBe(14_070_000);
    expect(centreFromName('field day.wav')).toBeUndefined();
  });
});
