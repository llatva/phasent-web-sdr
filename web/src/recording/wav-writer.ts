/** WAV headers for recordings. */

export interface WavFormat {
  channels: 1 | 2;
  rate: number;
  bits: 16 | 24;
  /** For I/Q: written to the `auxi` chunk that other SDR programs read. */
  centreHz?: number;
  start: Date;
}

/** I/Q headers are padded so that rewriting them never moves the data. */
export const headerBytes = (f: WavFormat) => (f.centreHz === undefined ? 44 : 44 + 8 + 164);

export function wavHeader(f: WavFormat, dataBytes: number, stop = f.start): Uint8Array<ArrayBuffer> {
  const size = headerBytes(f);
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string) => [...s].forEach((c, k) => v.setUint8(at + k, c.charCodeAt(0)));
  const frame = (f.channels * f.bits) / 8;
  tag(0, 'RIFF');
  v.setUint32(4, size - 8 + dataBytes + (dataBytes & 1), true);
  tag(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, f.channels, true);
  v.setUint32(24, f.rate, true);
  v.setUint32(28, f.rate * frame, true);
  v.setUint16(32, frame, true);
  v.setUint16(34, f.bits, true);
  if (f.centreHz !== undefined) {
    tag(36, 'auxi');
    v.setUint32(40, 164, true);
    systemTime(v, 44, f.start);
    systemTime(v, 60, stop);
    v.setUint32(76, f.centreHz, true);
    v.setUint32(80, f.rate, true); // ADC rate; the IF frequency after it is 0
    v.setUint32(88, f.rate, true); // bandwidth
  }
  tag(size - 8, 'data');
  v.setUint32(size - 4, dataBytes, true);
  return out;
}

/** Windows SYSTEMTIME, in UTC. */
function systemTime(v: DataView, at: number, d: Date): void {
  [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()].forEach(
    (x, k) => v.setUint16(at + 2 * k, x, true),
  );
}

/** Converts float samples to little-endian integers with clipping. */
export function encode(src: Float32Array, count: number, bits: 16 | 24, out: DataView, at: number): void {
  const full = bits === 16 ? 32768 : 8388608;
  for (let k = 0; k < count; k++) {
    const x = Math.max(-full, Math.min(full - 1, Math.round(src[k] * full)));
    if (bits === 16) out.setInt16(at + 2 * k, x, true);
    else {
      out.setUint16(at + 3 * k, x & 0xffff, true);
      out.setInt8(at + 3 * k + 2, x >> 16);
    }
  }
}

/** `phasent_20261222_190512Z_14100000Hz_IQ`; the app and others read the frequency back. */
export function recordingName(start: Date, hz: number, what: string): string {
  const t = start.toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  return `phasent_${t}Z_${Math.round(hz)}Hz_${what}`;
}
