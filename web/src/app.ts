/** Application state and the actions that change it. */
import { batch, createEffect, createRoot, createSignal } from 'solid-js';
import { createStore, reconcile, unwrap } from 'solid-js/store';
import { Engine } from './engine';
import { LO_OFFSET_HZ, PHASENT_USB, Radio, TUNING_RANGE, type RadioEvent } from './radio/serial';
import { bandsIn, type Band } from './settings/bands';
import { AGC_MS, BLANKER, DATA_DECODERS, filterPresets, load, MIN_WIDTH, EDGE_LIMIT, maxWidth, SAM_KEEP, save, SQUELCH_OFF, type Bookmark, type DataDecoder, type RadioKind, type Settings, WINDOWS } from './settings/settings';
import { applyTheme, findTheme, gradientTexture, isPredefined, rgb, type Theme } from './settings/themes';
import { MAX_NOTCHES, Stat, type DspParams, type Mode, type RecordKind, type Signal, type TextEvent } from './shared/types';
import { MODE_NAMES } from './ui/format';
import { PHASENT_INPUT, type AudioInput } from './sources/audio-input';
import { GENERATOR_CENTRE } from './sources/generator';
import { centreFromName, readWavInfo, startFromName } from './sources/wav';
import { narrow } from './ui/narrow';

/** Least height of the spectrum, and its height on a phone, in CSS pixels. */
const TRACE_MIN = 40;
const NARROW_TRACE = 160;

export type SourceKind = 'generator' | 'file' | 'audio' | 'bulk';
export interface Running {
  kind: SourceKind;
  label: string;
  rate: number;
}

export interface Recording {
  what: RecordKind;
  seconds: number;
  bytes: number;
  lost: number;
}

/** Closest zoom, in Hz across the display. */
export const MIN_SPAN = 500;
/** Characters of decoded text kept. */
const TEXT_KEEP = 20_000;

function createApp() {
  const [settings, setSettings] = createStore<Settings>(load());
  const [running, setRunning] = createSignal<Running>();
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [radioOn, setRadioOn] = createSignal(false);
  /** The radio has answered since the port was opened. */
  const [radioHeard, setRadioHeard] = createSignal(false);
  /** The radio has told its frequency, so the dial is no longer a leftover. */
  const [dialKnown, setDialKnown] = createSignal(false);
  const [muted, setMuted] = createSignal(false);
  const [recording, setRecording] = createSignal<Recording>();
  /** Result of the last recording. */
  const [recorded, setRecorded] = createSignal('');
  const [folder, setFolder] = createSignal<FileSystemDirectoryHandle>();
  const custom = () => settings.radio === 'custom';
  /** The centre of the I/Q signal is set by hand and does not follow the dial. */
  const fixed = () => custom() && settings.customControl === 'none';
  /** Dial minus local oscillator of the radio. */
  const loOffset = () => (!custom() ? LO_OFFSET_HZ : fixed() ? 0 : settings.customOffsetHz);
  /** True frequency of an oscillator that should run at `hz`. */
  const corrected = (hz: number) => hz * (1 + settings.correctionPpm / 1e6);
  const radioCentre = (dial: number) => corrected(fixed() ? settings.customCentreHz : dial - loOffset());
  const [centre, setCentreSignal] = createSignal(radioCentre(settings.dialHz));
  /** Visible part of the band, relative to its centre. */
  const [view, setViewSignal] = createSignal({ mid: 0, span: 93_750 });

  let radio: Radio | undefined;
  let radioHz: number | undefined;
  /** Serial port chosen for a custom radio in this session. */
  let customPort: SerialPort | undefined;
  let lastFile: File | undefined;

  const [text, setText] = createSignal('');
  /** The digital decoder holds a signal. */
  const [locked, setLocked] = createSignal(false);
  /** Frequency under the pointer, while it is over the spectrum or the waterfall. */
  const [pointer, setPointer] = createSignal<number>();
  /** The next click places a notch. */
  const [placing, setPlacing] = createSignal(false);
  /** Carrier measured for the frequency correction, and the stream's centre at that time. */
  const [calibration, setCalibration] = createSignal<{ hz: number; centre: number }>();
  const [cwWpm, setCwWpm] = createSignal(0);

  const engine = new Engine({
    onText: (e) => onText(e),
    onError: (text) => {
      setMessage(text);
      if (/disconnected|no longer connected|changed its sample rate/.test(text)) void stop();
    },
    onCentre: (hz) => setCentre(corrected(hz)),
    onRecord: (e) => {
      if (e.type === 'progress') {
        setRecording((r) => r && { ...r, ...e });
        return;
      }
      setRecording(undefined);
      if (e.type === 'error') setMessage(e.message);
      else
        setRecorded(
          `Saved ${e.files.length === 1 ? e.files[0] : `${e.files.length} files, from ${e.files[0]}`}.` +
            (e.lost ? ` ${e.lost} samples were lost because the computer was too busy.` : ''),
        );
    },
  });

  engine.stats[Stat.CentreHz] = centre();

  /** Dial frequency and mode of the last decoded text. */
  let last = { dial: 0, mode: '' };
  function onText(e: TextEvent): void {
    setCwWpm(e.wpm);
    setLocked(e.locked);
    if (!e.text) return;
    // Another station starts a new line.
    const moved = Math.abs(settings.dialHz - last.dial) > 100 || settings.mode !== last.mode;
    last = { dial: settings.dialHz, mode: settings.mode };
    setText((old) => (old && moved && !old.endsWith('\n') ? `${old}\n` : old).concat(e.text).slice(-TEXT_KEEP));
  }
  /** What is being decoded into text, if anything. */
  const decoding = () => (settings.mode === 'cw' && settings.cwDecode ? 'Morse' : settings.mode === 'data' && settings.dataDecoder !== 'off' ? DATA_DECODERS[settings.dataDecoder].name.split(' ')[0] : undefined);

  const rate = () => running()?.rate ?? 93_750;
  const theme = () => findTheme(settings.theme, settings.customThemes);
  /** Height between trace and waterfall in CSS pixels: scale and band row. */
  const scaleHeight = () => (settings.bandRegion ? 38 : 24);
  /** Height of the whole plot, set by the waterfall. */
  const [plotHeight, setPlotHeight] = createSignal(Infinity);
  /** The waterfall always keeps some height, also in a small window. */
  const maxTrace = () => Math.max(0, Math.floor(plotHeight() - scaleHeight() - 100));
  /** Height that the spectrum and the waterfall share. */
  const sharedHeight = () => Math.max(1, plotHeight() - scaleHeight());
  const traceHeight = () => {
    if (settings.traceShare === 0) return 0;
    // Half each on a desktop; a phone needs the room for the waterfall.
    const px = settings.traceShare === null && narrow() ? Math.min(NARROW_TRACE, sharedHeight() / 2) : sharedHeight() * (settings.traceShare ?? 0.5);
    return Math.min(Math.round(px), maxTrace());
  };
  /** Snaps to hidden when there is too little room for a useful spectrum. */
  function setTraceHeight(px: number): void {
    setSettings('traceShare', px < TRACE_MIN / 2 ? 0 : Math.min(maxTrace(), Math.max(TRACE_MIN, px)) / sharedHeight());
  }
  const filter = () => settings.filters[settings.mode];

  const shape = () => ({
    window: Object.keys(WINDOWS).indexOf(settings.filterWindow),
    stopDb: settings.filterStopDb,
    transition: settings.filterTransition,
  });
  const filterDesign = () => ({ ...shape(), rate: rate(), mode: settings.mode, width: filter().hi - filter().lo });

  const digi = () => {
    const { kind, baud, shift } = DATA_DECODERS[settings.dataDecoder];
    return { kind: kind === 2 && settings.dataReverse ? 3 : kind, baud, shift };
  };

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
    balanceGainDb: settings.balanceGainDb,
    balancePhase: settings.balancePhase,
    eq: [...settings.eq],
    blank: BLANKER[settings.blanker],
    reductionDb: settings.reductionDb,
    notch: settings.notch,
    cwDecode: settings.cwDecode,
    digi: digi(),
    notches: settings.notches.map((n) => ({ offset: n.hz - centre(), width: n.width })),
    shape: shape(),
    scope: settings.scopeOpen
      ? { baud: settings.scopeBaud, order: settings.scopeSignal === 'fm' ? 0 : settings.scopeCarrier, fsk: settings.scopeSignal === 'fm' }
      : undefined,
  });

  function setCentre(hz: number): void {
    engine.stats[Stat.CentreHz] = hz;
    setCentreSignal(hz);
  }

  function setView(mid: number, span: number): void {
    const full = rate();
    span = Math.min(full, Math.max(MIN_SPAN, span));
    const room = (full - span) / 2;
    setViewSignal({ mid: Math.max(-room, Math.min(room, mid)), span });
  }

  /** Zooms in by `factor`, or out below 1. The dial stays in place if it is in view. */
  function zoom(factor: number): void {
    const { mid, span } = view();
    const next = Math.min(rate(), Math.max(MIN_SPAN, span / factor));
    const dial = settings.dialHz - centre();
    const anchor = Math.abs(dial - mid) <= span / 2 ? dial : mid;
    setView(anchor + (mid - anchor) * (next / span), next);
  }

  /** Dial range that keeps the passband inside the usable band. */
  function dialLimits(): [number, number] {
    const half = rate() * 0.48;
    const { lo, hi } = filter();
    return [centre() - half - Math.min(lo, 0), centre() + half - Math.max(hi, 0)];
  }

  function tune(hz: number): void {
    hz = Math.round(hz);
    if (radio && !custom()) hz = Math.max(TUNING_RANGE.min, Math.min(TUNING_RANGE.max, hz));
    const [min, max] = dialLimits();
    if (running() && (hz < min || hz > max)) {
      if (!radio) hz = Math.max(Math.ceil(min), Math.min(Math.floor(max), hz));
      else return retune(hz);
    }
    setSettings('dialHz', Math.max(0, hz));
  }

  /** Widest silence inside one signal, by what the mode expects. */
  const gap = () => {
    const { mode } = settings;
    // The voice leaves holes between its tones, and AM has a wide one on both sides of the carrier.
    return mode === 'data' ? digi().shift + 60 : mode === 'cw' ? 60 : sideband() ? 400 : 1000;
  };
  const findSignal = (hz: number, reach: number) => engine.find(hz, Math.max(20, reach), gap());
  const sideband = () => settings.mode === 'usb' || settings.mode === 'lsb';
  /** Where the dial belongs for a signal: on its carrier, or in the middle of one that has none. */
  const dialFor = (s: Signal) => (settings.mode === 'data' || settings.mode === 'nfm' ? (s.lo + s.hi) / 2 : s.hz);

  /** Tunes to a signal up to `reach` away, or to the nearest step if there is none. */
  async function tuneNear(hz: number, reach: number): Promise<void> {
    // Single sideband has no carrier to go to.
    const s = settings.snap && !sideband() ? await findSignal(hz, reach) : undefined;
    tune(s ? dialFor(s) : Math.round(hz / settings.step) * settings.step);
  }

  /** Puts the dial exactly on the signal in the passband. */
  async function zeroBeat(): Promise<void> {
    if (!running()) return;
    if (sideband()) return void setMessage('Zero beat needs a carrier or a definite middle, so it works in every mode except USB and LSB.');
    const { lo, hi } = filter();
    const s = await findSignal(settings.dialHz + (lo + hi) / 2, (hi - lo) / 2);
    if (s) tune(dialFor(s));
    setMessage(s ? '' : 'There is no clear signal in the passband.');
  }

  /** Measures the carrier nearest to the dial, to compare it with its true frequency. */
  async function measureCarrier(): Promise<void> {
    const { lo, hi } = filter();
    const s = await findSignal(settings.dialHz, Math.min(1000, Math.max(-lo, hi)));
    setCalibration(s && { hz: s.hz, centre: centre() });
    setMessage(s ? '' : 'There is no clear carrier near the dial. Tune to a station whose frequency you know.');
  }

  /** Sets the correction so that the measured carrier shows at `hz`. */
  function calibrate(hz: number): void {
    const c = calibration();
    setCalibration(undefined);
    if (!c) return;
    if (c.centre !== centre()) return void setMessage('The radio was tuned meanwhile. Measure the carrier again.');
    const ppm = ((c.centre + hz - c.hz) / (c.centre / corrected(1)) - 1) * 1e6;
    if (!(Math.abs(ppm) <= 500)) return void setMessage('That is more than 500 millionths away, so it is probably another station.');
    const dial = settings.dialHz + hz - c.hz;
    batch(() => {
      setCorrection(Math.round(ppm * 100) / 100);
      tune(dial);
    });
    setMessage('');
  }

  /** Adds a notch on the signal near a frequency, or removes the one that is there. */
  async function toggleNotch(hz: number, reach: number): Promise<void> {
    setPlacing(false);
    const near = settings.notches.findIndex((n) => Math.abs(n.hz - hz) <= Math.max(reach, n.width / 2));
    if (near >= 0) return removeNotch(near);
    if (settings.notches.length >= MAX_NOTCHES) return void setMessage(`There can be ${MAX_NOTCHES} notches at most.`);
    // A whistle is narrow, whatever the mode is.
    const s = await engine.find(hz, Math.max(20, reach), 0);
    setSettings('notches', (all) => [...all, { hz: s?.hz ?? hz, width: 50 }]);
  }
  const removeNotch = (k: number) => setSettings('notches', (all) => all.filter((_, j) => j !== k));

  /** Moves the hardware oscillator so that `hz` is on the radio's dial. */
  function retune(hz = settings.dialHz): void {
    radio?.setFrequency(hz);
    radioHz = hz;
    batch(() => {
      setSettings('dialHz', hz);
      // Bulk I/Q carries its own LO frequency, exact to the sample.
      if (running()?.kind !== 'bulk') setCentre(radioCentre(hz));
    });
  }

  function onRadio(e: RadioEvent): void {
    setRadioHeard(true);
    if (e.type === 'gain') setSettings('gainDb', e.db);
    if (e.type === 'route' && e.mode !== 'iq') setMessage('The radio was switched to demodulated audio. Set its MODE back to IQ.');
    if (e.type === 'frequency' && e.hz !== radioHz) {
      radioHz = e.hz;
      batch(() => {
        setSettings('dialHz', e.hz);
        setCentre(radioCentre(e.hz));
      });
    }
    if (e.type === 'frequency') setDialKnown(true);
  }

  const isPhasentPort = (p: SerialPort) => {
    const i = p.getInfo();
    return i.usbVendorId === PHASENT_USB.vendorId && i.usbProductId === PHASENT_USB.productId;
  };

  async function findPort(): Promise<SerialPort> {
    const known = await navigator.serial.getPorts();
    if (!custom())
      return known.find(isPhasentPort) ?? navigator.serial.requestPort({ filters: [{ usbVendorId: PHASENT_USB.vendorId, usbProductId: PHASENT_USB.productId }] });
    if (customPort) return customPort;
    const others = known.filter((p) => !isPhasentPort(p));
    // With several approved ports only the user knows which one it is.
    return (customPort = others.length === 1 ? others[0] : await navigator.serial.requestPort());
  }

  async function choosePort(): Promise<void> {
    if (!navigator.serial) {
      setMessage('This browser has no serial port access. Use Chrome, Edge or Chromium.');
      return;
    }
    try {
      customPort = await navigator.serial.requestPort();
    } catch {
      return; // Closed without choosing.
    }
    await reconnect();
  }

  /** Applies changed connection settings to a radio in use. */
  async function reconnect(): Promise<void> {
    if (running()?.kind !== 'audio') return;
    await stop();
    await connect();
  }

  async function setRadioKind(kind: RadioKind): Promise<void> {
    if (running()?.kind === 'audio' || running()?.kind === 'bulk') await stop();
    setMessage('');
    setSettings('radio', kind);
    if (!running()) setCentre(radioCentre(settings.dialHz));
  }

  async function setCustom(change: Partial<Settings>): Promise<void> {
    setSettings(change);
    if (!running()) setCentre(radioCentre(settings.dialHz));
    await reconnect();
  }

  /** Moves the scale, and with it the dial, which stays on the same signal. */
  function setCustomCentre(hz: number): void {
    const moved = hz - settings.customCentreHz;
    batch(() => {
      setSettings('customCentreHz', hz);
      if (!running()) setCentre(corrected(hz));
      if (running()?.kind !== 'audio') return;
      setCentre(corrected(hz));
      setSettings('dialHz', (dial) => Math.max(0, dial + moved));
    });
  }

  function setCustomOffset(hz: number): void {
    setSettings('customOffsetHz', hz);
    if (running()?.kind === 'audio' || !running()) setCentre(radioCentre(radioHz ?? settings.dialHz));
  }

  async function connectRadio(): Promise<void> {
    if (radio || !navigator.serial) return;
    radioHz = undefined;
    const port = await findPort();
    setRadioHeard(false);
    setDialKnown(false);
    radio = await Radio.open(port, onRadio, () => {
      radio = undefined;
      setRadioOn(false);
      setMessage('Lost the serial connection to the radio.');
    }, custom() ? 'cat' : 'phasent', custom() ? settings.customBaud : undefined);
    setRadioOn(true);
    await radio.initialise();
  }

  async function start(kind: SourceKind, label: string, begin: () => Promise<number>, centreAt?: () => number): Promise<void> {
    setBusy(true);
    setMessage('');
    try {
      const newRate = await begin();
      const at = centreAt?.();
      batch(() => {
        setRunning({ kind, label, rate: newRate });
        if (at !== undefined) setCentre(at);
        setView(0, newRate);
        const [min, max] = dialLimits();
        if (settings.dialHz < min || settings.dialHz > max) setSettings('dialHz', centre() + (at === undefined ? loOffset() : 0));
      });
    } catch (e) {
      setRunning(undefined);
      if (!(e instanceof DOMException && e.name === 'NotFoundError' && kind === 'bulk')) setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  }

  const demo = () => start('generator', 'Demo signals', () => engine.startGenerator(settings.outputDevice), () => GENERATOR_CENTRE);

  function openFile(file: File): Promise<void> {
    lastFile = file;
    let hz = centreFromName(file.name) ?? 0;
    return start(
      'file',
      file.name,
      async () => {
        const info = await readWavInfo(file);
        hz = info.centreHz ?? hz;
        info.startMs ??= startFromName(file.name);
        return engine.startFile(file, info, settings.swapIq, settings.outputDevice);
      },
      () => hz,
    );
  }

  async function connect(): Promise<void> {
    if (custom() && !settings.customInput) {
      setMessage('Choose the I/Q input of your radio first.');
      return;
    }
    let warning = '';
    try {
      // The serial prompt needs the click, so it comes first.
      if (!fixed()) await connectRadio();
    } catch (e) {
      warning = e instanceof DOMException && e.name === 'NotFoundError'
        ? 'Continuing without radio control: no serial port was chosen.'
        : `Continuing without radio control: ${explain(e)}`;
    }
    if (custom()) {
      const name = settings.customInput;
      const input: AudioInput = { name: `“${name}”`, matches: (label) => label === name, rate: settings.customRate, zerosAreLoss: false };
      await start('audio', 'Sound card', () => engine.startAudio(input, settings.swapIq, settings.outputDevice),
        radioHz === undefined || fixed() ? () => radioCentre(settings.dialHz) : undefined);
      if (warning && !message()) setMessage(warning);
      return;
    }
    const bulk = await engine.knownBulkDevice();
    if (bulk) await start('bulk', 'Bulk USB', () => engine.startBulk(bulk, settings.swapIq, settings.outputDevice));
    else await start('audio', 'USB audio', () => engine.startAudio(PHASENT_INPUT, settings.swapIq, settings.outputDevice));
    if (warning && !message()) setMessage(warning);
  }

  const connectBulk = () =>
    start('bulk', 'Bulk USB', async () =>
      engine.startBulk(await engine.requestBulkDevice(), settings.swapIq, settings.outputDevice));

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

  function addBookmark(name: string): void {
    const { dialHz: hz, mode } = settings;
    const b: Bookmark = { id: crypto.randomUUID(), name: name.trim().slice(0, 100) || `${(hz / 1000).toFixed(1)} ${MODE_NAMES[mode]}`, hz, mode, ...filter() };
    setSettings('bookmarks', (all) => [...all, b].sort((x, y) => x.hz - y.hz));
  }

  function recall(b: Bookmark): void {
    batch(() => {
      setSettings('filters', b.mode, { lo: b.lo, hi: b.hi });
      setMode(b.mode);
      tune(b.hz);
    });
    setMessage(settings.dialHz === b.hz ? '' : `“${b.name}” is outside the received band, and the radio is not under the app’s control.`);
  }

  const removeBookmark = (id: string) => setSettings('bookmarks', (all) => all.filter((b) => b.id !== id));
  const renameBookmark = (id: string, name: string) => {
    if (name.trim()) setSettings('bookmarks', (b) => b.id === id, 'name', name.trim().slice(0, 100));
  };

  async function chooseFolder(): Promise<FileSystemDirectoryHandle | undefined> {
    if (!window.showDirectoryPicker) {
      setMessage('This browser cannot record to disk. Use Chrome, Edge or Chromium.');
      return undefined;
    }
    try {
      const dir = await window.showDirectoryPicker({ id: 'recordings', mode: 'readwrite', startIn: 'music' });
      setFolder(dir);
      return dir;
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setMessage(explain(e));
      return undefined;
    }
  }

  async function record(what: RecordKind): Promise<void> {
    const dir = folder() ?? (await chooseFolder());
    // The source may have been stopped while the folder dialog was open.
    if (!dir || !running() || recording()) return;
    setRecorded('');
    setMessage('');
    setRecording({ what, seconds: 0, bytes: 0, lost: 0 });
    engine.startRecording(what, dir, { rate: rate(), bits: settings.recordBits, dialHz: settings.dialHz, mode: settings.mode });
  }

  /** Adds a theme and selects it. */
  function addTheme(t: Theme): void {
    const id = `own-${crypto.randomUUID()}`;
    batch(() => {
      setSettings('customThemes', id, structuredClone(unwrap(t)));
      setSettings('theme', id);
    });
  }

  function editTheme(change: (t: Theme) => Theme): void {
    if (!isPredefined(settings.theme)) setSettings('customThemes', settings.theme, change(structuredClone(unwrap(theme()))));
  }

  function removeTheme(): void {
    const id = settings.theme;
    if (isPredefined(id)) return;
    batch(() => {
      setSettings('theme', 'phasent');
      // In a Solid store, undefined deletes the key.
      setSettings('customThemes', id, undefined!);
    });
  }

  /** The dial keeps its frequency; the signals move to their true place. */
  function setCorrection(ppm: number): void {
    const before = corrected(1);
    setSettings('correctionPpm', ppm);
    const kind = running()?.kind;
    if (kind !== 'generator' && kind !== 'file') setCentre((centre() / before) * corrected(1));
  }

  function setAutoBalance(on: boolean): void {
    const { [Stat.BalanceGain]: gain, [Stat.BalancePhase]: phase } = engine.stats;
    batch(() => {
      // Manual adjustment starts from what the automatic one has found.
      if (!on && running() && gain > 0 && !settings.balanceGainDb && !settings.balancePhase) {
        const p = Math.atan(-phase);
        setSettings({
          balancePhase: Math.max(-15, Math.min(15, Math.round((p * 1800) / Math.PI) / 10)),
          balanceGainDb: Math.max(-3, Math.min(3, Math.round(2000 * Math.log10(gain * Math.cos(p))) / 100)),
        });
      }
      setSettings('autoBalance', on);
    });
  }

  function setDecoder(d: DataDecoder): void {
    const half = DATA_DECODERS[d].width / 2;
    batch(() => {
      setSettings('dataDecoder', d);
      if (d !== 'off') setSettings('filters', 'data', { lo: -half, hi: half });
    });
  }

  /** Which side of the carrier synchronous AM listens to. */
  const samSide = () => {
    const { lo, hi } = settings.filters.sam;
    return lo === -SAM_KEEP && hi > SAM_KEEP ? 'upper' : hi === SAM_KEEP && lo < -SAM_KEEP ? 'lower' : 'both';
  };
  type SamSide = ReturnType<typeof samSide>;
  const onSide = (width: number, side: SamSide) => ({ lo: side === 'upper' ? -SAM_KEEP : -width, hi: side === 'lower' ? SAM_KEEP : width });
  function setSamSide(side: SamSide): void {
    const { lo, hi } = settings.filters.sam;
    setSettings('filters', 'sam', onSide(Math.max(-lo, hi, 2 * SAM_KEEP), side));
  }
  /** Filter widths for the mode, on the chosen side in synchronous AM. */
  const presets = () => filterPresets(settings.mode).map((p) => (settings.mode === 'sam' ? { name: p.name, ...onSide(p.hi, samSide()) } : p));

  function applyPreset(p: { lo: number; hi: number }): void {
    setSettings('filters', settings.mode, { lo: p.lo, hi: p.hi });
  }

  /** The next wider preset, then the narrowest again. */
  function nextPreset(): void {
    const all = presets();
    const width = filter().hi - filter().lo;
    applyPreset(all.find((p) => p.hi - p.lo > width) ?? all[0]);
  }

  /** Bands with a button: those the chosen radio can reach, up to 6 m. */
  const bands = () => {
    const min = custom() ? 0 : TUNING_RANGE.min;
    return bandsIn(settings.bandRegion || 1, 0, 60e6).filter((b) => b.lo >= min);
  };
  const bandNow = () => bands().find((b) => settings.dialHz >= b.lo && settings.dialHz <= b.hi);

  function goBand(b: Band): void {
    const m = settings.bandMemory[b.name];
    const to = m && m.hz >= b.lo && m.hz <= b.hi ? { ...m } : b.start;
    batch(() => {
      setMode(to.mode);
      tune(to.hz);
    });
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
    const b = bandNow();
    if (b && radioOn() && dialKnown()) setSettings('bandMemory', b.name, { hz: settings.dialHz, mode: settings.mode });
  });
  createEffect(() => {
    const { mid, span } = view();
    engine.setView(centre() + mid - span / 2, centre() + mid + span / 2);
  });
  createEffect(() => {
    const t = theme();
    applyTheme(t);
    engine.setConfig({
      fftSize: settings.fftSize,
      rowsPerSecond: settings.rowsPerSecond,
      autoRange: settings.autoRange,
      min: settings.rangeMin,
      max: settings.rangeMax,
      averaging: settings.averaging,
      peakHold: settings.peakHold,
      traceHeight: traceHeight(),
      scaleHeight: scaleHeight(),
      gradient: gradientTexture(t.gradient),
      waterfallBackground: rgb(t.gradient[0]).map((v) => v / 255) as [number, number, number],
      background: rgb(t.ui.bg).map((v) => v / 255) as [number, number, number],
      trace: rgb(t.trace).map((v) => v / 255) as [number, number, number],
    });
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    JSON.stringify(settings); // Subscribes to every value.
    clearTimeout(timer);
    timer = setTimeout(() => save(unwrap(settings)), 300);
  });
  addEventListener('pagehide', () => save(unwrap(settings)));
  // A recording only becomes a file when it is closed.
  addEventListener('beforeunload', (e) => recording() && e.preventDefault());

  return {
    settings, setSettings, running, busy, message, setMessage, radioOn, radioHeard, text, cwWpm, locked, decoding, clearText: () => setText(''), muted, setMuted, centre, view, setView, zoom, engine,
    recording, recorded, folder, chooseFolder, record, stopRecording: () => engine.stopRecording(),
    addBookmark, recall, removeBookmark, renameBookmark, theme, addTheme, editTheme, removeTheme, scaleHeight, setPlotHeight, maxTrace, sharedHeight, traceHeight, setTraceHeight,
    rate, filter, filterDesign, tune, tuneNear, zeroBeat, findSignal, pointer, setPointer, placing, setPlacing, toggleNotch, removeNotch, calibration, setCalibration, measureCarrier, calibrate, setDecoder, samSide, setSamSide, presets, retune, setMode, setFilter, applyPreset, nextPreset, bands, bandNow, goBand, setCorrection, setAutoBalance, setGain, setSwap, replaceSettings, setRadioKind, setCustom, setCustomCentre, setCustomOffset, choosePort, custom, fixed, demo, openFile, connect, connectBulk, stop,
    /** Tells the app what the dial shows when there is no serial link. */
    setRadioDial: (hz: number) => batch(() => { setCentre(radioCentre(hz)); setSettings('dialHz', hz); }),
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
