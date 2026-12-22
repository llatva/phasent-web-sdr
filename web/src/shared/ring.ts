/**
 * Lock-free ring of float frames in shared memory. One writer; any number of
 * readers, each with its own position. The writer never waits: a reader that
 * falls behind loses the oldest data and is told how much.
 */

const HEADER_BYTES = 64;

export interface Ring {
  sab: SharedArrayBuffer;
  /** Frames; a power of two. */
  capacity: number;
  channels: number;
}

export function createRing(capacity: number, channels: number): Ring {
  if (capacity & (capacity - 1)) throw new Error('Ring capacity must be a power of two');
  return { sab: new SharedArrayBuffer(HEADER_BYTES + capacity * channels * 4), capacity, channels };
}

class RingView {
  protected readonly head: Int32Array;
  protected readonly data: Float32Array;
  protected readonly mask: number;
  protected readonly ch: number;

  constructor(readonly ring: Ring) {
    this.head = new Int32Array(ring.sab, 0, 2);
    this.data = new Float32Array(ring.sab, HEADER_BYTES);
    this.mask = ring.capacity - 1;
    this.ch = ring.channels;
  }
}

export class RingWriter extends RingView {
  /** `swap` exchanges the two channels: the one place where I/Q order is fixed. */
  constructor(ring: Ring, private readonly swap = false) {
    super(ring);
  }

  /** Writes `frames` interleaved frames. */
  write(src: Float32Array, frames: number): void {
    const { ch, data, mask } = this;
    const w = this.head[0];
    const at = (w & mask) * ch;
    const n = frames * ch;
    const first = Math.min(n, data.length - at);
    // Whole-buffer copies avoid creating a view in the common case.
    if (this.swap) for (let k = 0; k < n; k++) data[((w & mask) * ch + (k ^ 1)) % data.length] = src[k];
    else if (first === n && n === src.length) data.set(src, at);
    else for (let k = 0; k < n; k++) data[k < first ? at + k : k - first] = src[k];
    this.commit(w, frames);
  }

  /** Writes two planar channels interleaved. */
  writePair(a: Float32Array, b: Float32Array): void {
    const { data, mask } = this;
    const w = this.head[0];
    if (this.swap) [a, b] = [b, a];
    for (let k = 0; k < a.length; k++) {
      const at = ((w + k) & mask) * 2;
      data[at] = a[k];
      data[at + 1] = b[k];
    }
    this.commit(w, a.length);
  }

  private commit(w: number, frames: number): void {
    // Int32 wraps by itself; readers only use differences.
    Atomics.store(this.head, 0, (w + frames) | 0);
    Atomics.notify(this.head, 0);
  }

  /** Frames not yet taken by the reader that publishes its position. */
  fill(): number {
    return (this.head[0] - Atomics.load(this.head, 1)) | 0;
  }
}

export class RingReader extends RingView {
  private pos: number;
  /** Frames lost because this reader was too slow. */
  lost = 0;

  constructor(ring: Ring, private readonly publish = false) {
    super(ring);
    this.pos = Atomics.load(this.head, 0);
    if (publish) Atomics.store(this.head, 1, this.pos);
  }

  available(): number {
    const n = (Atomics.load(this.head, 0) - this.pos) | 0;
    // Stay clear of the region being overwritten.
    const limit = this.ring.capacity - (this.ring.capacity >> 3);
    if (n <= limit) return n;
    const keep = this.ring.capacity >> 1;
    this.lost += n - keep;
    this.pos = (this.pos + n - keep) | 0;
    return keep;
  }

  skip(frames: number): void {
    this.pos = (this.pos + frames) | 0;
    if (this.publish) Atomics.store(this.head, 1, this.pos);
  }

  /** Copies `frames` frames; the caller has checked `available()`. */
  read(dst: Float32Array, frames: number): void {
    const { ch, data, mask } = this;
    const at = (this.pos & mask) * ch;
    const n = frames * ch;
    const first = Math.min(n, data.length - at);
    for (let k = 0; k < first; k++) dst[k] = data[at + k];
    for (let k = first; k < n; k++) dst[k] = data[k - first];
    this.skip(frames);
  }

  /** Resolves when new data arrives or after `ms`. */
  async wait(ms: number): Promise<void> {
    const w = Atomics.load(this.head, 0);
    const r = Atomics.waitAsync(this.head, 0, w, ms);
    if (r.async) await r.value;
    else await Promise.resolve();
  }
}
