import { RingWriter } from '../shared/ring';
import { Stat, type SourceEvent, type SourceMessage } from '../shared/types';
import { createGenerator } from '../sources/generator';
import { IqParser } from '../sources/iq-protocol';
import { decodeFrames } from '../sources/wav';

const post = (e: SourceEvent) => self.postMessage(e);
let generation = 0;

self.onmessage = async (ev: MessageEvent<SourceMessage>) => {
  const m = ev.data;
  const mine = ++generation;
  const active = () => mine === generation;
  if (m.type === 'stop') return;
  const ring = new RingWriter(m.iq, m.type !== 'generator' && m.swap);
  const stats = new Float64Array(m.stats);
  try {
    if (m.type === 'generator') {
      const next = createGenerator(m.rate);
      await paced(m.rate, active, stats, async (buf, frames) => {
        next(buf, frames);
        ring.write(buf, frames);
      });
    } else if (m.type === 'file') {
      await playFile(m, ring, active, stats);
    } else {
      await readUsb(m, ring, active, stats);
    }
  } catch (e) {
    if (active()) post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};

/** Calls `produce` often enough to follow the wall clock at `rate`. */
async function paced(
  rate: number,
  active: () => boolean,
  stats: Float64Array,
  produce: (buf: Float32Array, frames: number) => Promise<void>,
): Promise<void> {
  const block = 1024;
  const buf = new Float32Array(block * 2);
  let start = performance.now();
  let done = 0;
  stats[Stat.InputRate] = rate;
  while (active()) {
    const due = ((performance.now() - start) / 1000) * rate;
    if (due - done > rate / 2) {
      // The computer slept or the tab was frozen: carry on from now.
      start = performance.now();
      done = 0;
    }
    while (done + block <= due && active()) {
      await produce(buf, block);
      done += block;
    }
    await new Promise((r) => setTimeout(r, 4));
  }
}

async function playFile(
  m: Extract<SourceMessage, { type: 'file' }>,
  ring: RingWriter,
  active: () => boolean,
  stats: Float64Array,
): Promise<void> {
  const { info, file } = m;
  const frameBytes = info.bits / 4;
  if (info.frames < 1024) throw new Error('The recording is too short to play.');
  // Read ahead in large pieces so that disk access does not set the pace.
  const piece = 65536;
  const read = (at: number) =>
    file.slice(info.dataStart + at * frameBytes, info.dataStart + Math.min(at + piece, info.frames) * frameBytes).arrayBuffer();
  let at = 0;
  let current = new DataView(await read(0));
  let pending = read(piece < info.frames ? piece : 0);
  let used = 0;
  await paced(info.rate, active, stats, async (buf, frames) => {
    let filled = 0;
    while (filled < frames) {
      const left = current.byteLength / frameBytes - used;
      if (left <= 0) {
        at = at + piece < info.frames ? at + piece : 0;
        current = new DataView(await pending);
        pending = read(at + piece < info.frames ? at + piece : 0);
        used = 0;
        continue;
      }
      const n = Math.min(frames - filled, left);
      decodeFrames(new DataView(current.buffer, used * frameBytes, n * frameBytes), info, buf.subarray(filled * 2));
      filled += n;
      used += n;
    }
    ring.write(buf, frames);
    // Without a known start the scale shows the position in the file.
    stats[Stat.Clock] = (info.startMs ?? 0) + ((at + used) / info.rate) * 1000 - Date.now();
  });
}

async function readUsb(
  m: Extract<SourceMessage, { type: 'webusb' }>,
  ring: RingWriter,
  active: () => boolean,
  stats: Float64Array,
): Promise<void> {
  const device = (await navigator.usb.getDevices()).find((d) => (d.serialNumber ?? undefined) === m.serialNumber);
  if (!device) throw new Error('The PhasentRX is no longer connected.');
  await device.open();
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    const iface = device.configuration?.interfaces.find((i) => i.alternate.interfaceClass === 0xff);
    const endpoint = iface?.alternate.endpoints.find((e) => e.direction === 'in' && e.type === 'bulk');
    if (!iface || !endpoint) throw new Error('This firmware has no bulk I/Q interface. Use USB audio instead.');
    await device.claimInterface(iface.interfaceNumber);
    let centre = -1;
    let frames = 0;
    let since = performance.now();
    const silence = new Float32Array(2048);
    const parser = new IqParser((b) => {
      if (b.rate !== m.rate) throw new Error(`The radio changed its sample rate to ${b.rate} Hz. Connect again.`);
      if (b.loHz !== centre) post({ type: 'centre', hz: (centre = b.loHz) });
      if (b.gap) {
        // Keep time correct by filling short gaps with silence.
        stats[Stat.SourceGaps] += b.gap;
        for (let left = Math.min(b.gap, b.rate); left > 0; left -= 1024) ring.write(silence, Math.min(left, 1024));
      }
      ring.write(b.samples, b.frames);
      frames += b.frames;
      const now = performance.now();
      if (now - since > 1000) {
        stats[Stat.InputRate] = (frames * 1000) / (now - since);
        since = now;
        frames = 0;
      }
    });
    // Several transfers in flight keep the bus busy while data is handled.
    const request = () => device.transferIn(endpoint.endpointNumber, 4096);
    const queue = Array.from({ length: 8 }, request);
    while (active()) {
      const r = await queue.shift()!;
      queue.push(request());
      if (r.status === 'stall') await device.clearHalt('in', endpoint.endpointNumber);
      else if (r.data) parser.push(r.data);
    }
  } finally {
    await device.close().catch(() => {});
  }
}
