import { RingReader, type Ring } from '../shared/ring';
import { Stat } from '../shared/types';

/** Plays the mono audio ring on every output channel. */
class Playback extends AudioWorkletProcessor {
  private readonly ring: RingReader;
  private readonly stats: Float64Array;
  private readonly target: number;
  private playing = false;
  private last = 0;
  private stopped = false;

  constructor(options: AudioWorkletNodeOptions) {
    super();
    const { ring, stats } = options.processorOptions as { ring: Ring; stats: SharedArrayBuffer };
    this.ring = new RingReader(ring, true);
    this.stats = new Float64Array(stats);
    this.target = Math.round(sampleRate * 0.06);
    this.port.onmessage = () => (this.stopped = true);
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0][0];
    let have = this.ring.available();
    // Start at the target, and after a long pause drop the backlog instead of
    // playing it late.
    if (have > this.target * (this.playing ? 5 : 1)) {
      this.ring.skip(have - this.target);
      have = this.target;
    }
    if (have >= this.target) this.playing = true;
    if (this.playing && have < out.length) {
      this.playing = false;
      this.stats[Stat.Underruns]++;
    }
    if (this.playing) {
      this.ring.read(out, out.length);
      this.last = out[out.length - 1];
    } else if (this.last !== 0) {
      // Fade from the last value so that a dropout does not click.
      for (let k = 0; k < out.length; k++) out[k] = this.last *= 0.97;
      if (Math.abs(this.last) < 1e-5) this.last = 0;
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    return !this.stopped;
  }
}

registerProcessor('phasent-playback', Playback);
