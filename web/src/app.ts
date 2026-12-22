/** Application state and the actions that change it. */
import { batch, createEffect, createRoot, createSignal } from 'solid-js';
import { createStore, reconcile, unwrap } from 'solid-js/store';
import { Engine } from './engine';
import { LO_OFFSET_HZ, PHASENT_USB, Radio, TUNING_RANGE, type RadioEvent } from './radio/serial';
import { AGC_MS, load, MIN_WIDTH, EDGE_LIMIT, maxWidth, save, SQUELCH_OFF, type Settings } from './settings/settings';
import { applyTheme, gradientTexture, rgb, THEMES } from './settings/themes';
import { Stat, type DspParams, type Mode } from './shared/types';
import { GENERATOR_CENTRE } from './sources/generator';
import { centreFromName } from './sources/wav';

export type SourceKind = 'generator' | 'file' | 'audio' | 'bulk';
export interface Running {
  kind: SourceKind;
  label: string;
  rate: number;
}

/** Height of the frequency scale between trace and waterfall, CSS pixels. */
export const SCALE_HEIGHT = 24;

function createApp() {
  const [settings, setSettings] = createStore<Settings>(load());
  const [running, setRunning] = createSignal<Running>();
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [radioOn, setRadioOn] = createSignal(false);
  const [muted, setMuted] = createSignal(false);
  const [centre, setCentreSignal] = createSignal(settings.dialHz - LO_OFFSET_HZ);
  /** Visible part of the band, relative to its centre. */
  const [view, setViewSignal] = createSignal({ mid: 0, span: 93_750 });

  let radio: Radio | undefined;
  let radioHz: number | undefined;
  let lastFile: File | undefined;

  const engine = new Engine({
    onError: (text) => {
      setMessage(text);
      if (/disconnected|no longer connected|changed its sample rate/.test(text)) void stop();
    },
    onCentre: (hz) => setCentre(hz),
  });

  engine.stats[Stat.CentreHz] = centre();

  const rate = () => running()?.rate ?? 93_750;
  const filter = () => settings.filters[settings.mode];

  const params = (): DspParams => ({
    offset: settings.dialHz - centre(),
    mode: settings.mode,
    ...filter(),
    pitch: settings.cwPitch,
    agcMs: AGC_MS[settings.agc],
    manualDb: settings.manualGainDb,
    // Perceived loudness is closer to the square of the slider position.
    volume: muted() ? 0 : settings.volume ** 2 * 2,
    squelchDbfs: settings.squelch <= SQUELCH_OFF ? -999 : settings.squelch,
    autoBalance: settings.autoBalance,
    eq: [...settings.eq],
  });

  function setCentre(hz: number): void {
    engine.stats[Stat.CentreHz] = hz;
    setCentreSignal(hz);
  }

  function setView(mid: number, span: number): void {
    const full = rate();
    span = Math.min(full, Math.max(500, span));
    const room = (full - span) / 2;
    setViewSignal({ mid: Math.max(-room, Math.min(room, mid)), span });
  }

  /** Dial range that keeps the passband inside the usable band. */
  function dialLimits(): [number, number] {
    const half = rate() * 0.48;
    const { lo, hi } = filter();
    return [centre() - half - Math.min(lo, 0), centre() + half - Math.max(hi, 0)];
  }

  function tune(hz: number): void {
    hz = Math.round(hz);
    if (radio) hz = Math.max(TUNING_RANGE.min, Math.min(TUNING_RANGE.max, hz));
    const [min, max] = dialLimits();
    if (running() && (hz < min || hz > max)) {
      if (!radio) hz = Math.max(Math.ceil(min), Math.min(Math.floor(max), hz));
      else return retune(hz);
    }
    setSettings('dialHz', Math.max(0, hz));
  }

  /** Moves the hardware oscillator so that `hz` is on the radio's dial. */
  function retune(hz = settings.dialHz): void {
    radio?.setFrequency(hz);
    radioHz = hz;
    batch(() => {
      setSettings('dialHz', hz);
      // Bulk I/Q carries its own LO frequency, exact to the sample.
      if (running()?.kind !== 'bulk') setCentre(hz - LO_OFFSET_HZ);
    });
  }

  function onRadio(e: RadioEvent): void {
    if (e.type === 'gain') setSettings('gainDb', e.db);
    if (e.type === 'route' && e.mode !== 'iq') setMessage('The radio was switched to demodulated audio. Set its MODE back to IQ.');
    if (e.type === 'frequency' && e.hz !== radioHz) {
      radioHz = e.hz;
      batch(() => {
        setSettings('dialHz', e.hz);
        setCentre(e.hz - LO_OFFSET_HZ);
      });
    }
  }

  async function connectRadio(): Promise<void> {
    if (radio || !navigator.serial) return;
    const filter = { usbVendorId: PHASENT_USB.vendorId, usbProductId: PHASENT_USB.productId };
    const known = (await navigator.serial.getPorts()).find((p) => {
      const i = p.getInfo();
      return i.usbVendorId === filter.usbVendorId && i.usbProductId === filter.usbProductId;
    });
    const port = known ?? (await navigator.serial.requestPort({ filters: [filter] }));
    radioHz = undefined;
    radio = await Radio.open(port, onRadio, () => {
      radio = undefined;
      setRadioOn(false);
      setMessage('Lost the serial connection to the radio.');
    });
    setRadioOn(true);
    await radio.initialise();
  }

  async function start(kind: SourceKind, label: string, begin: () => Promise<number>, at?: number): Promise<void> {
    setBusy(true);
    setMessage('');
    try {
      const newRate = await begin();
      batch(() => {
        setRunning({ kind, label, rate: newRate });
        if (at !== undefined) setCentre(at);
        setView(0, newRate);
        const [min, max] = dialLimits();
        if (settings.dialHz < min || settings.dialHz > max) setSettings('dialHz', centre() + (at === undefined ? LO_OFFSET_HZ : 0));
      });
    } catch (e) {
      setRunning(undefined);
      if (!(e instanceof DOMException && e.name === 'NotFoundError' && kind === 'bulk')) setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  }

  const demo = () => start('generator', 'Demo signals', () => engine.startGenerator(params(), settings.outputDevice), GENERATOR_CENTRE);

  function openFile(file: File): Promise<void> {
    lastFile = file;
    return start('file', file.name, () => engine.startFile(file, settings.swapIq, params(), settings.outputDevice), centreFromName(file.name) ?? 0);
  }

  async function connect(): Promise<void> {
    let warning = '';
    try {
      // The serial prompt needs the click, so it comes first.
      await connectRadio();
    } catch (e) {
      warning = e instanceof DOMException && e.name === 'NotFoundError'
        ? 'Continuing without radio control: no serial port was chosen.'
        : `Continuing without radio control: ${explain(e)}`;
    }
    const bulk = await engine.knownBulkDevice();
    if (bulk) await start('bulk', 'PhasentRX', () => engine.startBulk(bulk, settings.swapIq, params(), settings.outputDevice));
    else await start('audio', 'PhasentRX (USB audio)', () => engine.startUsbAudio(settings.swapIq, params(), settings.outputDevice));
    if (warning && !message()) setMessage(warning);
  }

  const connectBulk = () =>
    start('bulk', 'PhasentRX', async () =>
      engine.startBulk(await engine.requestBulkDevice(), settings.swapIq, params(), settings.outputDevice));

  async function stop(): Promise<void> {
    await engine.stop();
    const r = radio;
    radio = undefined;
    setRadioOn(false);
    setRunning(undefined);
    await r?.close();
  }

  function setMode(mode: Mode): void {
    setSettings('mode', mode);
  }

  /** Moves one or both passband edges, kept within the mode's limits. */
  function setFilter(lo: number, hi: number, moved: 'lo' | 'hi'): void {
    const mode = settings.mode;
    const m = EDGE_LIMIT[mode];
    lo = Math.round(Math.max(-m, Math.min(m, lo)) / 10) * 10;
    hi = Math.round(Math.max(-m, Math.min(m, hi)) / 10) * 10;
    if (moved === 'lo') lo = Math.max(hi - maxWidth(mode), Math.min(lo, hi - MIN_WIDTH));
    else hi = Math.min(lo + maxWidth(mode), Math.max(hi, lo + MIN_WIDTH));
    setSettings('filters', mode, { lo, hi });
  }

  function setGain(db: number): void {
    setSettings('gainDb', db);
    void radio?.setGain(db);
  }

  function setSwap(on: boolean): void {
    setSettings('swapIq', on);
    const kind = running()?.kind;
    if (kind === 'file' && lastFile) void openFile(lastFile);
    if (kind === 'audio' || kind === 'bulk') void connect();
  }

  function replaceSettings(next: Settings): void {
    batch(() => {
      const dial = next.dialHz;
      setSettings(reconcile({ ...next, dialHz: settings.dialHz }));
      tune(dial);
    });
    void engine.setOutput(next.outputDevice);
  }

  createEffect(() => engine.setParams(params()));
  createEffect(() => {
    const { mid, span } = view();
    engine.setView(centre() + mid - span / 2, centre() + mid + span / 2);
  });
  createEffect(() => {
    const theme = THEMES[settings.theme];
    applyTheme(theme);
    engine.setConfig({
      fftSize: settings.fftSize,
      rowsPerSecond: settings.rowsPerSecond,
      autoRange: settings.autoRange,
      min: settings.rangeMin,
      max: settings.rangeMax,
      averaging: settings.averaging,
      peakHold: settings.peakHold,
      traceHeight: settings.traceHeight,
      scaleHeight: SCALE_HEIGHT,
      gradient: gradientTexture(theme.gradient),
      background: rgb(theme.ui.bg).map((v) => v / 255) as [number, number, number],
      trace: rgb(theme.trace).map((v) => v / 255) as [number, number, number],
    });
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    JSON.stringify(settings); // Subscribes to every value.
    clearTimeout(timer);
    timer = setTimeout(() => save(unwrap(settings)), 300);
  });
  addEventListener('pagehide', () => save(unwrap(settings)));

  return {
    settings, setSettings, running, busy, message, setMessage, radioOn, muted, setMuted, centre, view, setView, engine,
    rate, filter, tune, retune, setMode, setFilter, setGain, setSwap, replaceSettings, demo, openFile, connect, connectBulk, stop,
    /** Tells the app what the dial shows when there is no serial link. */
    setRadioDial: (hz: number) => batch(() => { setCentre(hz - LO_OFFSET_HZ); setSettings('dialHz', hz); }),
  };
}

function explain(e: unknown): string {
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError') return 'Access was not allowed. Allow it in the browser’s site settings and try again.';
    if (e.name === 'NotFoundError') return 'No device was found or chosen.';
    if (e.name === 'NotReadableError' || e.name === 'NetworkError' || e.name === 'InvalidStateError')
      return 'The device could not be opened. Another program may be using it.';
  }
  return e instanceof Error ? e.message : String(e);
}

export type App = ReturnType<typeof createApp>;
export const makeApp = (): App => createRoot(createApp);
