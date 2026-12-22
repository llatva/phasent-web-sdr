/**
 * Parser for the bulk USB I/Q stream described in docs/iq-protocol.md.
 * The firmware side does not exist yet; this module is its reference.
 */

export const IQ_MAGIC = 0x31514950; // "PIQ1", little-endian
export const IQ_VERSION = 1;
export const IQ_HEADER_BYTES = 32;

export const IqFlag = { Overrun: 1, Clipped: 2, Retuning: 4 } as const;

export interface IqBlock {
  sequence: number;
  rate: number;
  loHz: number;
  bits: 16 | 24;
  flags: number;
  frames: number;
  /** Frames missing before this block, from the sample counter. */
  gap: number;
  /** Interleaved I/Q; reused by the next block. */
  samples: Float32Array;
}

export class IqParser {
  private buf = new Uint8Array(65536);
  private view = new DataView(this.buf.buffer);
  private len = 0;
  private next: number | undefined;
  private samples = new Float32Array(0);
  /** Bytes skipped while searching for a header. */
  skipped = 0;

  constructor(private readonly onBlock: (b: IqBlock) => void) {}

  push(chunk: DataView): void {
    if (this.len + chunk.byteLength > this.buf.length) {
      // Only possible with garbage input: a valid block always fits.
      this.skipped += this.len;
      this.len = 0;
    }
    this.buf.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), this.len);
    this.len += chunk.byteLength;
    let at = 0;
    for (;;) {
      const used = this.parse(at);
      if (used === 0) break;
      at += used;
    }
    this.buf.copyWithin(0, at, this.len);
    this.len -= at;
  }

  /** Returns the bytes consumed, or 0 if more data is needed. */
  private parse(at: number): number {
    const v = this.view;
    if (this.len - at < IQ_HEADER_BYTES) return 0;
    const header = v.getUint8(at + 5);
    const bits = v.getUint8(at + 6);
    const frames = v.getUint16(at + 28, true);
    const valid =
      v.getUint32(at, true) === IQ_MAGIC &&
      v.getUint8(at + 4) === IQ_VERSION &&
      header >= IQ_HEADER_BYTES &&
      (bits === 16 || bits === 24) &&
      frames > 0 &&
      frames <= 2048;
    if (!valid) {
      this.skipped++;
      return 1;
    }
    const bytes = header + frames * 2 * (bits / 8);
    if (this.len - at < bytes) return 0;

    if (this.samples.length !== frames * 2) this.samples = new Float32Array(frames * 2);
    let p = at + header;
    if (bits === 16) {
      for (let k = 0; k < frames * 2; k++, p += 2) this.samples[k] = v.getInt16(p, true) / 32768;
    } else {
      for (let k = 0; k < frames * 2; k++, p += 3)
        this.samples[k] = (v.getUint16(p, true) | (v.getInt8(p + 2) << 16)) / 8388608;
    }
    const first = Number(v.getBigUint64(at + 20, true));
    const gap = this.next === undefined ? 0 : Math.max(0, first - this.next);
    this.next = first + frames;
    this.onBlock({
      sequence: v.getUint32(at + 8, true),
      rate: v.getUint32(at + 12, true),
      loHz: v.getUint32(at + 16, true),
      bits: bits as 16 | 24,
      flags: v.getUint8(at + 7),
      frames,
      gap,
      samples: this.samples,
    });
    return bytes;
  }
}
