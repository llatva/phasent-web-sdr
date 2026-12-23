/** Owns the audio contexts, workers and shared buffers. No UI state. */
import { PHASENT_USB } from './radio/serial';
import { compileDsp, instantiateDsp } from './shared/dsp-module';
import { createRing } from './shared/ring';
import { Timeline } from './shared/timeline';
import { MODES, SCOPE_ROW, Stat, type DspMessage, type DspParams, type FilterDesign, type FilterResponse, type Mode, type RecordEvent, type RecordKind, type RecordMessage, type RenderConfig, type RenderEvent, type RenderMessage, type Scene3d, type Signal, type SourceEvent, type SourceMessage, type TextEvent, type WavInfo } from './shared/types';
import { openAudioInput, type AudioInput } from './sources/audio-input';
import { GENERATOR_RATE } from './sources/generator';
import captureUrl from './worklets/capture.ts?worker&url';
import playbackUrl from './worklets/playback.ts?worker&url';

/** Rate of the bulk stream. The source checks it against every block. */
const BULK_RATE = 93_750;

export interface EngineEvents {
  onError(message: string): void;
  onCentre(hz: number): void;
  onRecord(e: RecordEvent): void;
  onText(e: TextEvent): void;
}

const bulkInterface = (d: USBDevice) =>
  d.configurations.some((c) => c.interfaces.some((i) => i.alternates.some((a) => a.interfaceClass === 0xff)));

export class Engine {
  private readonly statsSab = new SharedArrayBuffer(Stat.COUNT * 8);
  readonly stats = new Float64Array(this.statsSab);
  private readonly iq = createRing(1 << 17, 2);
  private readonly audioRing = createRing(1 << 17, 1);
  /** The filtered signal, for the signal view. */
  readonly scopeRing = createRing(1 << 14, SCOPE_ROW);
  private readonly render = new Worker(new URL('./workers/render.worker.ts', import.meta.url), { type: 'module' });
  private readonly dsp = new Worker(new URL('./workers/dsp.worker.ts', import.meta.url), { type: 'module' });
  private readonly source = new Worker(new URL('./workers/source.worker.ts', import.meta.url), { type: 'module' });
  private readonly recorder = new Worker(new URL('./workers/record.worker.ts', import.meta.url), { type: 'module' });
  private recordingEnd: (() => void) | undefined;
  private recordingDone: Promise<void> | undefined;
  private readonly module = compileDsp();
  private ctx: AudioContext | undefined;
  private playback: AudioWorkletNode | undefined;
  private stopInput: (() => Promise<void>) | undefined;

  constructor(private readonly events: EngineEvents) {
    this.source.onmessage = (e: MessageEvent<SourceEvent>) => {
      if (e.data.type === 'error') events.onError(e.data.message);
      else events.onCentre(e.data.hz);
    };
    this.dsp.onmessage = (e: MessageEvent<TextEvent>) => events.onText(e.data);
    this.render.onmessage = (e: MessageEvent<RenderEvent>) => this.onRender(e.data);
    this.recorder.onmessage = (e: MessageEvent<RecordEvent>) => {
      if (e.data.type !== 'progress') {
        this.recordingEnd?.();
        this.recordingDone = undefined;
      }
      events.onRecord(e.data);
    };
    for (const w of [this.render, this.dsp, this.source, this.recorder])
      w.onerror = (e) => events.onError(`Internal error: ${e.message || 'a worker failed to start'}`);
    this.module.catch((e) => events.onError(String(e.message ?? e)));
  }

  async attachCanvas(canvas: HTMLCanvasElement): Promise<void> {
    const offscreen = canvas.transferControlToOffscreen();
    // Queue the messages that may follow while the module is compiling.
    const module = await this.module;
    this.render.postMessage({ type: 'init', canvas: offscreen, module, stats: this.statsSab } satisfies RenderMessage, [offscreen]);
    this.ready = true;
    for (const m of this.waiting.splice(0)) this.render.postMessage(m);
  }
  private ready = false;
  private readonly waiting: RenderMessage[] = [];

  toRender(m: RenderMessage): void {
    if (this.ready) this.render.postMessage(m);
    else this.waiting.push(m);
  }

  /** Times of the waterfall's rows. */
  readonly timeline = new Timeline();
  private readonly finds = new Map<number, (s: Signal | undefined) => void>();
  private findId = 0;

  private onRender(e: RenderEvent): void {
    if (e.type === 'error') this.events.onError(e.message);
    else if (e.type === 'cleared') this.timeline.clear(e.capacity);
    else if (e.type === 'second') this.timeline.add(e.row, e.time);
    else {
      this.finds.get(e.id)?.(e.signal);
      this.finds.delete(e.id);
    }
  }

  /** Looks for a signal in the spectrum. See `RenderMessage`. */
  find(hz: number, reach: number, gap: number): Promise<Signal | undefined> {
    const id = ++this.findId;
    return new Promise((resolve) => {
      this.finds.set(id, resolve);
      this.toRender({ type: 'find', id, hz, reach, gap });
    });
  }

  setView(f0: number, f1: number): void {
    this.toRender({ type: 'view', f0, f1 });
  }

  /** The 3D view, or null for the flat one. */
  setScene3d(scene: Scene3d | null): void {
    this.toRender({ type: 'scene3d', scene });
  }

  setSize(width: number, height: number, dpr: number): void {
    this.toRender({ type: 'size', width, height, dpr });
  }

  setConfig(config: RenderConfig): void {
    this.toRender({ type: 'config', config });
  }

  /** The newest settings. A start takes them when it reaches the DSP, not when it was asked for. */
  private params!: DspParams;

  setParams(params: DspParams): void {
    this.params = params;
    this.dsp.postMessage({ type: 'params', params } satisfies DspMessage);
  }

  /** A copy of the DSP module that only designs filters, for the plot. */
  private designer: ReturnType<typeof instantiateDsp> | undefined;

  async filterResponse(f: FilterDesign): Promise<FilterResponse> {
    const d = await (this.designer ??= this.module.then(instantiateDsp));
    // Wide enough to show the skirts.
    const span = Math.max(f.width, f.width / 2 + 1.5 * f.transition);
    const points = 512;
    const taps = d.filter_response(f.rate, MODES.indexOf(f.mode), f.width, f.window, f.stopDb, f.transition, span, points);
    const out = new Float32Array(d.memory.buffer, d.audio_ptr(), points + 1);
    return { taps, rate: out[points], db: out.slice(0, points), span };
  }

  /** Must first run inside a click handler, or the browser mutes the output. */
  private async ensureAudio(deviceId: string): Promise<AudioContext> {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: 'playback' });
      this.ctx = ctx;
      await ctx.audioWorklet.addModule(playbackUrl);
      this.playback = new AudioWorkletNode(ctx, 'phasent-playback', {
        numberOfInputs: 0,
        outputChannelCount: [2],
        processorOptions: { ring: this.audioRing, stats: this.statsSab },
      });
      this.playback.connect(ctx.destination);
      if (deviceId) await this.setOutput(deviceId);
    }
    await this.ctx.resume();
    return this.ctx;
  }

  async setOutput(deviceId: string): Promise<void> {
    if (!this.ctx) return;
    try {
      await (this.ctx as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(deviceId);
    } catch {
      this.events.onError('That audio output is not available. Using the previous one.');
    }
  }

  private async begin(rate: number, output: string): Promise<void> {
    const ctx = await this.ensureAudio(output);
    this.stats.fill(0, 1);
    this.stats[Stat.LevelDbfs] = -200;
    this.toRender({ type: 'source', iq: this.iq, rate });
    this.dsp.postMessage({
      type: 'start',
      module: await this.module,
      iq: this.iq,
      audio: this.audioRing,
      scope: this.scopeRing,
      stats: this.statsSab,
      rate,
      outRate: ctx.sampleRate,
      params: this.params,
    } satisfies DspMessage);
  }

  private startWorkerSource(m: SourceMessage): void {
    this.source.postMessage(m);
    this.stopInput = async () => this.source.postMessage({ type: 'stop' } satisfies SourceMessage);
  }

  async startGenerator(output: string): Promise<number> {
    await this.stop();
    await this.begin(GENERATOR_RATE, output);
    this.startWorkerSource({ type: 'generator', iq: this.iq, stats: this.statsSab, rate: GENERATOR_RATE });
    return GENERATOR_RATE;
  }

  async startFile(file: File, info: WavInfo, swap: boolean, output: string): Promise<number> {
    await this.stop();
    await this.begin(info.rate, output);
    this.startWorkerSource({ type: 'file', iq: this.iq, stats: this.statsSab, file, info, swap });
    return info.rate;
  }

  /** A PhasentRX the user has already approved and whose firmware has bulk I/Q. */
  async knownBulkDevice(): Promise<USBDevice | undefined> {
    const all = (await navigator.usb?.getDevices()) ?? [];
    return all.find((d) => d.vendorId === PHASENT_USB.vendorId && d.productId === PHASENT_USB.productId && bulkInterface(d));
  }

  async requestBulkDevice(): Promise<USBDevice> {
    if (!navigator.usb) throw new Error('This browser has no WebUSB. Use Chrome, Edge or Chromium.');
    const d = await navigator.usb.requestDevice({ filters: [PHASENT_USB] });
    if (!bulkInterface(d)) throw new Error('This firmware has no bulk I/Q interface yet. Use Connect PhasentRX, which reads USB audio.');
    return d;
  }

  async startBulk(device: USBDevice, swap: boolean, output: string): Promise<number> {
    await this.stop();
    await this.begin(BULK_RATE, output);
    this.startWorkerSource({ type: 'webusb', iq: this.iq, stats: this.statsSab, serialNumber: device.serialNumber ?? undefined, rate: BULK_RATE, swap });
    return BULK_RATE;
  }

  async startAudio(input: AudioInput, swap: boolean, output: string): Promise<number> {
    await this.stop();
    // Creating the output here keeps it inside the user's click.
    await this.ensureAudio(output);
    const stream = await openAudioInput(input);
    const track = stream.getAudioTracks()[0];
    const release = () => stream.getTracks().forEach((t) => t.stop());
    try {
      const { sampleRate, channelCount } = track.getSettings();
      if (channelCount === 1) throw new Error(`The browser opened the ${input.name} audio input in mono, so I and Q cannot be separated.`);
      // A separate context at the capture rate avoids another resampler.
      const ctx = new AudioContext({ sampleRate: sampleRate ?? 48_000, latencyHint: 'interactive' });
      const stopContext = async () => {
        release();
        await ctx.close();
      };
      try {
        await ctx.audioWorklet.addModule(captureUrl);
        await this.begin(ctx.sampleRate, output);
        const node = new AudioWorkletNode(ctx, 'phasent-capture', {
          channelCount: 2,
          channelCountMode: 'explicit',
          channelInterpretation: 'discrete',
          processorOptions: { ring: this.iq, stats: this.statsSab, swap, zerosAreLoss: input.zerosAreLoss },
        });
        ctx.createMediaStreamSource(stream).connect(node);
        // The node outputs silence; it must be connected to run at all.
        node.connect(ctx.destination);
        await ctx.resume();
      } catch (e) {
        await stopContext();
        throw e;
      }
      track.onended = () => this.events.onError(`The ${input.name} audio input was disconnected.`);
      this.stopInput = stopContext;
      return ctx.sampleRate;
    } catch (e) {
      release();
      throw e;
    }
  }

  startRecording(what: RecordKind, dir: FileSystemDirectoryHandle, o: { rate: number; bits: 16 | 24; dialHz: number; mode: Mode }): void {
    this.recordingDone = new Promise((r) => (this.recordingEnd = r));
    this.recorder.postMessage({
      type: 'start',
      what,
      dir,
      stats: this.statsSab,
      ring: what === 'iq' ? this.iq : this.audioRing,
      ...o,
      ...(what === 'audio' && { rate: this.outputRate, bits: 16 }),
    } satisfies RecordMessage);
  }

  /** Resolves when the file is complete. */
  async stopRecording(): Promise<void> {
    if (!this.recordingDone) return;
    this.recorder.postMessage({ type: 'stop' } satisfies RecordMessage);
    await this.recordingDone;
  }

  async stop(): Promise<void> {
    // A recording must not continue into a source with another rate.
    await this.stopRecording();
    const stop = this.stopInput;
    this.stopInput = undefined;
    this.dsp.postMessage({ type: 'stop' } satisfies DspMessage);
    await stop?.();
  }

  private readonly iqHead = new Int32Array(this.iq.sab, 0, 1);

  /** Changes whenever samples arrive; wraps around. */
  received(): number {
    return Atomics.load(this.iqHead, 0);
  }

  get outputRate(): number {
    return this.ctx?.sampleRate ?? 0;
  }
}
