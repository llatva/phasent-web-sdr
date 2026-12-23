import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import type { App } from '../app';
import { DATA_DECODERS, DEFAULTS, EDGE_LIMIT, FFT_SIZES, fromJson, SQUELCH_OFF, STEPS, toJson, NOTCH_WIDTHS, type AgcSpeed, type BlankerLevel, type DataDecoder } from '../settings/settings';
import { Bookmarks } from './Bookmarks';
import { Check, download, FileButton, Section, Select, Slider } from './controls';
import { FilterDesign } from './FilterDesign';
import { RadioSetup } from './RadioSetup';
import { RecordSection } from './RecordSection';
import { ThemeSection } from './ThemeSection';
import { Stat } from '../shared/types';
import { formatHz, parseKhz } from './format';

const EQ_LABELS = ['120', '350', '900', '1.8k', '3.2k'];

/** Everything that affects what you hear. */
export function ReceiverPanel(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const set = app.setSettings;
  const noAutoNotch = () => s.mode === 'cw' || s.mode === 'data' || s.mode === 'nfm';

  return (
    <aside class="panel left" style={{ '--width': `${s.leftWidth}px` }} aria-label="Receiver settings">
      <Section app={props.app} title="Filter">
        <Slider label="Low edge" min={-EDGE_LIMIT[s.mode]} max={EDGE_LIMIT[s.mode]} step={10} value={app.filter().lo} text={`${app.filter().lo} Hz`}
          onInput={(v) => app.setFilter(v, app.filter().hi, 'lo')} />
        <Slider label="High edge" min={-EDGE_LIMIT[s.mode]} max={EDGE_LIMIT[s.mode]} step={10} value={app.filter().hi} text={`${app.filter().hi} Hz`}
          onInput={(v) => app.setFilter(app.filter().lo, v, 'hi')} />
        <Show when={s.mode === 'data'}>
          <Select label="Decoder" value={s.dataDecoder} onChange={app.setDecoder}
            options={(Object.keys(DATA_DECODERS) as DataDecoder[]).map((d) => [d, DATA_DECODERS[d].name] as const)} />
          <Show when={DATA_DECODERS[s.dataDecoder].kind === 2}>
            <Check label="Reverse (mark and space)" checked={s.dataReverse} onChange={(v) => set('dataReverse', v)} />
          </Show>
        </Show>
        <Show when={s.mode === 'sam'}>
          <div class="row">
            <span>Sideband</span>
            <div class="joined" role="group" aria-label="Sideband">
              <For each={['lower', 'both', 'upper'] as const}>
                {(side) => (
                  <button aria-pressed={app.samSide() === side} title={side === 'both' ? 'Both sides of the carrier' : `Only the ${side} side, to avoid interference on the other`}
                    onClick={() => app.setSamSide(side)}>{side[0].toUpperCase() + side.slice(1)}</button>
                )}
              </For>
            </div>
          </div>
        </Show>
        <Show when={s.mode === 'cw' || s.mode === 'data'}>
          <Slider label="Pitch" min={300} max={1200} step={10} value={s.cwPitch} text={`${s.cwPitch} Hz`} reset={DEFAULTS.cwPitch}
            onInput={(v) => set('cwPitch', v)} />
        </Show>
        <div class="row">
          <div class="joined" role="group" aria-label="Filter width">
            <For each={app.presets()}>
              {(p) => (
                <button aria-pressed={app.filter().lo === p.lo && app.filter().hi === p.hi} title={`${p.lo} to ${p.hi} Hz. Key F: next width`} onClick={() => app.applyPreset(p)}>
                  {p.name}
                </button>
              )}
            </For>
          </div>
          <Show when={s.mode !== 'usb' && s.mode !== 'lsb'}>
            <button disabled={!app.running()} title="Tune exactly to the signal in the passband (key Z)" onClick={() => void app.zeroBeat()}>Zero beat</button>
          </Show>
        </div>
        <Show when={s.mode === 'cw'}>
          <Check label="Decode Morse" checked={s.cwDecode} onChange={(v) => set('cwDecode', v)} />
        </Show>
      </Section>

      <FilterDesign app={app} />

      <Section app={props.app} title="Audio">
        <Select label="AGC" value={s.agc} onChange={(v: AgcSpeed) => set('agc', v)}
          options={[['fast', 'Fast'], ['medium', 'Medium'], ['slow', 'Slow'], ['off', 'Manual gain']]} />
        <Show when={s.agc === 'off'}>
          <Slider label="Gain" min={0} max={100} value={s.manualGainDb} text={`${s.manualGainDb} dB`} onInput={(v) => set('manualGainDb', v)} />
        </Show>
        <Slider label="Squelch" min={SQUELCH_OFF} max={-20} value={s.squelch} reset={SQUELCH_OFF}
          text={s.squelch <= SQUELCH_OFF ? 'Off' : `${s.squelch} dBFS`} onInput={(v) => set('squelch', v)} />
        <fieldset class="eq">
          <legend>Equaliser</legend>
          <For each={EQ_LABELS}>
            {(label, k) => (
              <label title="Double-click to reset">
                <output>{s.eq[k()] > 0 ? '+' : ''}{s.eq[k()]}</output>
                <input type="range" min={-15} max={15} step={1} value={s.eq[k()]} aria-label={`${label} Hz`}
                  onInput={(e) => set('eq', k(), e.currentTarget.valueAsNumber)} onDblClick={() => set('eq', k(), 0)} />
                <span>{label}</span>
              </label>
            )}
          </For>
        </fieldset>
        <Outputs app={app} />
      </Section>

      <Section app={props.app} title="Noise">
        <Slider label="Noise reduction" min={0} max={30} value={s.reductionDb} reset={0} text={s.reductionDb ? `${s.reductionDb} dB` : 'Off'}
          onInput={(v) => set('reductionDb', v)} />
        <Select label="Noise blanker" value={s.blanker} onChange={(v: BlankerLevel) => set('blanker', v)}
          options={[['off', 'Off'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]} />
        <div class="split">
          <Check label="Automatic notch" checked={s.notch} disabled={noAutoNotch()} onChange={(v) => set('notch', v)}
            title={noAutoNotch() ? 'Not in CW, DATA and FM: it would remove the signal itself' : 'Removes whistles by itself'} />
          <button aria-pressed={app.placing()} disabled={!app.running()} title="Then click a whistle in the spectrum (key N, or Alt + click)" onClick={() => app.setPlacing((v) => !v)}>
            {app.placing() ? 'Click a whistle…' : 'Add notch'}
          </button>
        </div>
        <For each={s.notches}>
          {(n, k) => (
            <div class="notch" role="group" aria-label={`Notch at ${formatHz(n.hz)}`}>
              <span>{formatHz(n.hz)}</span>
              <select aria-label="Width" onChange={(e) => set('notches', k(), 'width', NOTCH_WIDTHS[e.currentTarget.selectedIndex])}>
                <For each={NOTCH_WIDTHS}>{(w) => <option selected={w === n.width}>{w} Hz</option>}</For>
              </select>
              <button class="icon" aria-label="Remove notch" title="Remove" onClick={() => app.removeNotch(k())}>✕</button>
            </div>
          )}
        </For>
      </Section>

      <Section app={props.app} title="Radio">
        <RadioSetup app={app} />
        <Select label="Tuning step" value={s.step} onChange={(v) => set('step', v)}
          options={STEPS.map((n) => [n, n < 1000 ? `${n} Hz` : `${n / 1000} kHz`] as const)} />
        <Check label="Snap clicks to signals" checked={s.snap} onChange={(v) => set('snap', v)} />
        <Show when={app.radioOn()}
          fallback={
            <Show when={!app.custom()}>
            <label class="select">
              <span>Radio’s dial (kHz)</span>
              <input inputMode="decimal" placeholder="e.g. 14100" title="Without serial control, enter what the radio shows"
                onChange={(e) => {
                  const hz = parseKhz(e.currentTarget.value);
                  if (hz) app.setRadioDial(hz);
                }} />
            </label>
            </Show>
          }>
          <Show when={!app.custom()}>
            <Slider label="ADC gain" min={0} max={24} step={3} value={s.gainDb} text={`${s.gainDb} dB`} onInput={app.setGain} />
          </Show>
          <button onClick={() => app.retune()}>Centre the radio here</button>
        </Show>
        <Slider label="S-meter calibration" min={-150} max={150} value={s.smeterOffset} text={`${s.smeterOffset} dB`} reset={0}
          onInput={(v) => set('smeterOffset', v)} />
        <Check label="Correct I/Q balance automatically" checked={s.autoBalance} onChange={app.setAutoBalance} />
        <Show when={!s.autoBalance}>
          <Slider label="Q level" min={-3} max={3} step={0.01} value={s.balanceGainDb} text={`${s.balanceGainDb.toFixed(2)} dB`} reset={0}
            onInput={(v) => set('balanceGainDb', v)} />
          <Slider label="Q phase" min={-15} max={15} step={0.1} value={s.balancePhase} text={`${s.balancePhase.toFixed(1)}°`} reset={0}
            onInput={(v) => set('balancePhase', v)} />
        </Show>
        <label class="select">
          <span>Correction (ppm)</span>
          <input inputMode="decimal" value={s.correctionPpm} title="Error of the radio's oscillator. Tune to a station of known frequency and raise this if its signal shows too low."
            onChange={(e) => {
              const ppm = Number(e.currentTarget.value.trim().replace(',', '.').replace('−', '-'));
              if (Math.abs(ppm) <= 500) app.setCorrection(ppm);
              e.currentTarget.value = String(s.correctionPpm);
            }} />
        </label>
        <Calibration app={app} />
        <Check label="Swap I and Q" checked={s.swapIq} onChange={app.setSwap} />
      </Section>

      <Bookmarks app={app} />
      <RecordSection app={app} />
    </aside>
  );
}

/** Everything that affects what you see, then the app itself. */
export function ViewPanel(props: { app: App }) {
  const app = props.app;
  const sharePercent = () => Math.round((100 * app.traceHeight()) / app.sharedHeight());
  const s = app.settings;
  const set = app.setSettings;

  return (
    <aside class="panel right" style={{ '--width': `${s.rightWidth}px` }} aria-label="View settings">
      <Section app={props.app} title="Display">
        <Check label="Automatic level" checked={s.autoRange} onChange={(v) => set('autoRange', v)} />
        <Show when={s.autoRange}
          fallback={
            <>
              <Slider label="Darkest" min={-160} max={-20} value={s.rangeMin} text={`${s.rangeMin} dBFS`}
                onInput={(v) => set('rangeMin', Math.min(v, s.rangeMax - 10))} />
              <Slider label="Brightest" min={-140} max={0} value={s.rangeMax} text={`${s.rangeMax} dBFS`}
                onInput={(v) => set('rangeMax', Math.max(v, s.rangeMin + 10))} />
            </>
          }>
          <Slider label="Contrast range" min={20} max={110} value={s.rangeMax - s.rangeMin} text={`${s.rangeMax - s.rangeMin} dB`}
            onInput={(v) => set({ rangeMin: -130, rangeMax: -130 + v })} />
        </Show>
        <Select label="FFT size" value={s.fftSize} onChange={(v) => set('fftSize', v)}
          options={FFT_SIZES.map((n) => [n, `${n} (${(app.rate() / n).toFixed(1)} Hz)`] as const)} />
        <Slider label="Speed" min={5} max={60} value={s.rowsPerSecond} text={`${s.rowsPerSecond} rows/s`} onInput={(v) => set('rowsPerSecond', v)} />
        <Slider label="Spectrum height" min={0} max={Math.floor((100 * app.maxTrace()) / app.sharedHeight())} value={sharePercent()}
          text={sharePercent() ? `${sharePercent()} %` : 'Off'} reset={50} onInput={(v) => app.setTraceHeight((v / 100) * app.sharedHeight())} />
        <Slider label="Spectrum smoothing" min={0} max={0.98} step={0.02} value={1 - s.averaging} text={`${Math.round((1 - s.averaging) * 100)} %`}
          onInput={(v) => set('averaging', 1 - v)} />
        <Check label="Peak hold" checked={s.peakHold} onChange={(v) => set('peakHold', v)} />
        <Select label="Amateur bands" value={s.bandRegion} onChange={(v) => set('bandRegion', v)}
          options={[[0, 'Hidden'], [1, 'Region 1'], [2, 'Region 2'], [3, 'Region 3']]} />
        <Check label="Time scale" checked={s.timeScale} onChange={(v) => set('timeScale', v)} />
        <Check label="Measure the signal at the pointer" checked={s.measure} onChange={(v) => set('measure', v)} />
      </Section>

      <ThemeSection app={app} />

      <SettingsFile app={app} />
      <Diagnostics app={app} />
    </aside>
  );
}

/** Sets the frequency correction from a station whose frequency is known. */
function Calibration(props: { app: App }) {
  const app = props.app;
  // The radio's oscillator matters, so there must be a radio.
  const live = () => app.running()?.kind === 'audio' || app.running()?.kind === 'bulk';
  return (
    <Show when={app.calibration()} fallback={
      <button disabled={!live()} title={live() ? 'Tune to a station of known frequency first, for example a time signal' : 'Needs a connected radio'}
        onClick={() => void app.measureCarrier()}>Calibrate to a carrier…</button>
    }>
      {(c) => {
        let field!: HTMLInputElement;
        return (
          <form class="calibration" aria-label="Calibration" onSubmit={(e) => {
            e.preventDefault();
            const hz = parseKhz(field.value);
            if (hz) app.calibrate(hz);
          }}>
            <p class="note">The carrier shows at {(c().hz / 1000).toFixed(4)} kHz. Enter its true frequency:</p>
            <div class="row">
              {/* Broadcast and time stations are on whole kilohertz. */}
              <input ref={field} inputMode="decimal" aria-label="True frequency in kHz" value={Math.round(c().hz / 1000)} />
              <button type="submit">Set</button>
              <button type="button" onClick={() => app.setCalibration(undefined)}>Cancel</button>
            </div>
          </form>
        );
      }}
    </Show>
  );
}

function Outputs(props: { app: App }) {
  const [devices, setDevices] = createSignal<MediaDeviceInfo[]>([]);
  const refresh = async () =>
    setDevices((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default'));
  createEffect(() => {
    props.app.running(); // Names appear once a device has been allowed.
    void refresh();
  });
  navigator.mediaDevices.addEventListener('devicechange', refresh);
  onCleanup(() => navigator.mediaDevices.removeEventListener('devicechange', refresh));
  return (
    <Select label="Output" value={props.app.settings.outputDevice}
      options={[['', 'System default'], ...devices().map((d, k) => [d.deviceId, d.label || `Output ${k + 1}`] as const)]}
      onChange={(id) => {
        props.app.setSettings('outputDevice', id);
        void props.app.engine.setOutput(id);
      }} />
  );
}

function SettingsFile(props: { app: App }) {
  const [note, setNote] = createSignal('');

  async function upload(file: File): Promise<void> {
    try {
      props.app.replaceSettings(fromJson(await file.text()));
      setNote('Settings imported.');
    } catch (e) {
      setNote(`Nothing was changed. ${(e as Error).message}`);
    }
  }

  return (
    <Section app={props.app} title="Settings file">
      <div class="row">
        <button onClick={() => download(`phasent-web-sdr-${new Date().toISOString().slice(0, 10)}.json`, toJson(props.app.settings))}>Download</button>
        <FileButton testId="settings-file" onFile={upload}>Import…</FileButton>
      </div>
      <p role="status" class="note">{note()}</p>
    </Section>
  );
}

function Diagnostics(props: { app: App }) {
  const [rows, setRows] = createSignal<[string, string][]>([]);
  const timer = setInterval(() => {
    const v = props.app.engine.stats;
    const rate = props.app.rate();
    setRows(
      props.app.running()
        ? [
            ['Stream rate', `${rate} Hz`],
            ['Samples received', `${Math.round(v[Stat.InputRate])} /s`],
            ['Lost by the radio link', `${v[Stat.SourceGaps]}`],
            ['Lost in the app', `${v[Stat.LostFrames]}`],
            ['DSP load', `${(v[Stat.DspLoad] * 100).toFixed(1)} % of a core`],
            ['Waterfall row', `${v[Stat.RowMs].toFixed(2)} ms`],
            ['Display', `${v[Stat.Fps].toFixed(0)} fps`],
            ['Audio queue', `${v[Stat.AudioFillMs].toFixed(0)} ms`],
            ['Clock correction', `${((v[Stat.Trim] - 1) * 1e6).toFixed(0)} ppm`],
            ['Audio dropouts', `${v[Stat.Underruns]}`],
          ]
        : [],
    );
  }, 1000);
  onCleanup(() => clearInterval(timer));
  return (
    <Section app={props.app} title="Diagnostics">
      <Show when={rows().length} fallback={<p class="note">Start a source to see measurements.</p>}>
        <dl data-testid="diagnostics">
          <For each={rows()}>{([k, v]) => (<><dt>{k}</dt><dd>{v}</dd></>)}</For>
        </dl>
      </Show>
    </Section>
  );
}
