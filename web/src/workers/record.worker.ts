/** Writes a ring to WAV files without ever holding up the ring's writer. */
import { encode, recordingName, wavHeader, headerBytes, type WavFormat } from '../recording/wav-writer';
import { RingReader } from '../shared/ring';
import { Stat, type RecordEvent, type RecordMessage } from '../shared/types';

const BLOCK = 4096;
/** Collected before each disk write. */
const CHUNK_BYTES = 1 << 18;
/** Data waiting for a slow disk before giving up. */
const MAX_QUEUED = 1 << 26;
/** Some programs read WAV sizes as signed numbers, so stay below 2 GiB. */
const MAX_DATA = 2 ** 31 - 2 ** 20;

const post = (e: RecordEvent) => self.postMessage(e);
let stopping = false;

self.onmessage = async (ev: MessageEvent<RecordMessage>) => {
  const m = ev.data;
  if (m.type === 'stop') {
    stopping = true;
    return;
  }
  stopping = false;
  try {
    post({ type: 'done', ...(await record(m)) });
  } catch (e) {
    const full = e instanceof DOMException && e.name === 'QuotaExceededError';
    post({ type: 'error', message: full ? 'Recording stopped: the disk is full.' : `Recording stopped: ${e instanceof Error ? e.message : e}` });
  }
};

class Output {
  private chain: Promise<void> = Promise.resolve();
  private failure: unknown;
  private chunk = new DataView(new ArrayBuffer(CHUNK_BYTES));
  private used = 0;
  data = 0;
  queued = 0;

  private constructor(private readonly file: FileSystemWritableFileStream, private readonly format: WavFormat, readonly name: string) {}

  static async open(dir: FileSystemDirectoryHandle, base: string, format: WavFormat): Promise<Output> {
    // Never overwrite an earlier recording.
    let name = `${base}.wav`;
    for (let k = 2; await exists(dir, name); k++) name = `${base}-${k}.wav`;
    const file = await (await dir.getFileHandle(name, { create: true })).createWritable();
    const o = new Output(file, format, name);
    await file.write(wavHeader(format, 0));
    return o;
  }

  add(samples: Float32Array, count: number): void {
    if (this.failure) throw this.failure;
    const bytes = (count * this.format.bits) / 8;
    if (this.used + bytes > CHUNK_BYTES) this.flush();
    encode(samples, count, this.format.bits, this.chunk, this.used);
    this.used += bytes;
    this.data += bytes;
  }

  private flush(): void {
    const part = new Uint8Array(this.chunk.buffer as ArrayBuffer, 0, this.used);
    this.chunk = new DataView(new ArrayBuffer(CHUNK_BYTES));
    this.used = 0;
    this.queued += part.length;
    if (this.queued > MAX_QUEUED) throw new Error('the disk is too slow.');
    this.chain = this.chain.then(async () => {
      await this.file.write(part);
      this.queued -= part.length;
    });
    this.chain.catch((e) => (this.failure = e));
  }

  /** The file appears in the folder once this resolves. */
  async close(): Promise<void> {
    if (this.used) this.flush();
    await this.chain;
    if (this.data & 1) await this.file.write(new Uint8Array(1));
    await this.file.write({ type: 'write', position: 0, data: wavHeader(this.format, this.data, new Date()) });
    await this.file.close();
  }
}

async function exists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'NotFoundError') return false;
    throw e;
  }
}

async function record(m: Extract<RecordMessage, { type: 'start' }>): Promise<{ files: string[]; seconds: number; lost: number }> {
  const reader = new RingReader(m.ring);
  const stats = new Float64Array(m.stats);
  const channels = m.what === 'iq' ? 2 : 1;
  const buf = new Float32Array(BLOCK * channels);
  const files: string[] = [];
  const closing: Promise<void>[] = [];
  let frames = 0;
  let lastPost = 0;
  let centre = stats[Stat.CentreHz];
  let candidate = centre;
  let since = 0;

  const open = async () => {
    const start = new Date();
    const format: WavFormat = { channels, rate: m.rate, bits: m.bits, start, ...(m.what === 'iq' ? { centreHz: centre } : {}) };
    const o = await Output.open(m.dir, recordingName(start, m.what === 'iq' ? centre : m.dialHz, m.what === 'iq' ? 'IQ' : `${m.mode.toUpperCase()}_audio`), format);
    files.push(o.name);
    return o;
  };
  const limit = MAX_DATA - headerBytes({ channels, rate: m.rate, bits: m.bits, start: new Date(), centreHz: 0 });

  let out = await open();
  const next = async () => {
    const p = out.close();
    p.catch(() => {}); // Reported when everything is awaited below.
    closing.push(p);
    out = await open();
  };
  try {
    while (!stopping) {
      if (reader.available() < BLOCK) {
        await reader.wait(100);
        continue;
      }
      reader.read(buf, BLOCK);
      out.add(buf, BLOCK * channels);
      frames += BLOCK;
      if (out.data > limit) await next();
      if (m.what === 'iq') {
        // A file has one centre frequency: start a new one after a retune,
        // once the tuning has been still for half a second.
        const now = stats[Stat.CentreHz];
        if (now !== candidate) {
          candidate = now;
          since = frames;
        } else if (now !== centre && frames - since > m.rate / 2) {
          centre = now;
          await next();
        }
      }
      if (performance.now() - lastPost > 500) {
        lastPost = performance.now();
        post({ type: 'progress', seconds: frames / m.rate, bytes: (frames * channels * m.bits) / 8, lost: reader.lost });
      }
    }
  } finally {
    // Keep what was recorded, also after an error.
    await out.close();
  }
  await Promise.all(closing);
  return { files, seconds: frames / m.rate, lost: reader.lost };
}
