import type { WavInfo } from '../shared/types';

/** Reads the header of an I/Q recording: two-channel PCM or float WAV. */
export async function readWavInfo(file: Blob): Promise<WavInfo> {
  const v = new DataView(await file.slice(0, 65536).arrayBuffer());
  const tag = (at: number) => (at + 4 <= v.byteLength ? String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3)) : '');
  if (!['RIFF', 'RF64'].includes(tag(0)) || tag(8) !== 'WAVE') throw new Error('This is not a WAV file.');
  let centreHz: number | undefined;
  let startMs: number | undefined;
  let fmt: { rate: number; bits: number; float: boolean } | undefined;
  for (let at = 12; at + 8 <= v.byteLength; ) {
    const id = tag(at);
    const size = v.getUint32(at + 4, true);
    if (id === 'fmt ' && at + 24 <= v.byteLength) {
      let code = v.getUint16(at + 8, true);
      if (code === 0xfffe && size >= 40) code = v.getUint16(at + 32, true);
      if (v.getUint16(at + 10, true) !== 2) throw new Error('An I/Q recording needs two channels: I left, Q right.');
      fmt = { rate: v.getUint32(at + 12, true), bits: v.getUint16(at + 22, true), float: code === 3 };
      if (code !== 1 && code !== 3) throw new Error('Compressed WAV files are not supported.');
    } else if (id === 'auxi' && size >= 36 && at + 44 <= v.byteLength) {
      centreHz = v.getUint32(at + 8 + 32, true) || undefined;
      startMs = systemTime(v, at + 8);
    } else if (id === 'data') {
      if (!fmt) break;
      const { rate, bits, float } = fmt;
      if (!(bits === 16 || bits === 24 || bits === 32) || (float && bits !== 32)) throw new Error(`${bits}-bit WAV files are not supported.`);
      if (rate < 8000 || rate > 400_000) throw new Error(`A sample rate of ${rate} Hz is not supported.`);
      const dataStart = at + 8;
      const bytes = Math.min(size, file.size - dataStart);
      return { rate, bits, float, dataStart, frames: Math.floor(bytes / (bits / 4)), ...(centreHz && { centreHz }), ...(startMs && { startMs }) };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error('The WAV file has no usable audio data.');
}

/** Finds a centre frequency such as `_14070000Hz` or `_7050kHz` in a name. */
export function centreFromName(name: string): number | undefined {
  const m = /(\d+(?:\.\d+)?)\s*(k|M)?Hz/i.exec(name);
  if (!m) return undefined;
  const unit = m[2]?.toLowerCase();
  return Math.round(Number(m[1]) * (unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1));
}

export function decodeFrames(v: DataView, info: WavInfo, out: Float32Array): void {
  const n = (v.byteLength / (info.bits / 8)) | 0;
  for (let k = 0; k < n; k++) {
    if (info.bits === 16) out[k] = v.getInt16(k * 2, true) / 32768;
    else if (info.bits === 24) out[k] = (v.getUint16(k * 3, true) | (v.getInt8(k * 3 + 2) << 16)) / 8388608;
    else out[k] = info.float ? v.getFloat32(k * 4, true) : v.getInt32(k * 4, true) / 2147483648;
  }
}

/** Windows SYSTEMTIME in UTC, or undefined if it makes no sense. */
function systemTime(v: DataView, at: number): number | undefined {
  const [year, month, , day, h, min, s, ms] = Array.from({ length: 8 }, (_, k) => v.getUint16(at + 2 * k, true));
  return year >= 1980 && year < 2200 && month >= 1 && month <= 12 && day >= 1 && day <= 31 ? Date.UTC(year, month - 1, day, h, min, s, ms) : undefined;
}

/** Start time from a name such as `phasent_20261222_190512Z_…`. */
export function startFromName(name: string): number | undefined {
  const m = /(?<!\d)(20\d\d)(\d\d)(\d\d)[_T-](\d\d)(\d\d)(\d\d)Z/.exec(name);
  const t = m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : NaN;
  return Number.isNaN(t) ? undefined : t;
}
