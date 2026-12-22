import { RingWriter, type Ring } from '../shared/ring';
import { Stat } from '../shared/types';

/** Copies a stereo USB audio input, I left and Q right, to the I/Q ring. */
class Capture extends AudioWorkletProcessor {
  private readonly ring: RingWriter;
  private readonly stats: Float64Array;
  private frames = 0;
  private zeros = 0;
  private stopped = false;
  private readonly zerosAreLoss: boolean;

  constructor(options: AudioWorkletNodeOptions) {
    super();
    const { ring, stats, swap, zerosAreLoss } = options.processorOptions as { ring: Ring; stats: SharedArrayBuffer; swap: boolean; zerosAreLoss: boolean };
    this.zerosAreLoss = zerosAreLoss;
    this.ring = new RingWriter(ring, swap);
    this.stats = new Float64Array(stats);
    this.port.onmessage = () => (this.stopped = true);
  }

  process(inputs: Float32Array[][]): boolean {
    const [i, q] = inputs[0];
    if (i && q) {
      this.ring.writePair(i, q);
      // A live 24-bit ADC never gives runs of exact zeros on both channels: the
      // browser inserts them when the device delivers too little data.
      for (let k = 0; k < i.length; k++) if (i[k] === 0 && q[k] === 0) this.zeros++;
      this.frames += i.length;
      if (this.frames >= sampleRate) {
        const lost = this.zerosAreLoss || this.zeros === this.frames ? this.zeros / this.frames : 0;
        this.stats[Stat.InputRate] = sampleRate * (1 - lost);
        this.frames = this.zeros = 0;
      }
    }
    return !this.stopped;
  }
}

registerProcessor('phasent-capture', Capture);
