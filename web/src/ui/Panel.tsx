import { createEffect, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import type { App } from '../app';
import { DEFAULTS, EDGE_LIMIT, FFT_SIZES, fromJson, SQUELCH_OFF, STEPS, toJson, type AgcSpeed } from '../settings/settings';
import { THEMES, type ThemeId } from '../settings/themes';
import { Stat } from '../shared/types';
import { parseKhz } from './format';

function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  text: string;
  reset?: number;
  onInput: (v: number) => void;
}) {
  return (
    <label class="slider">
      <span>{props.label}</span>
      <output>{props.text}</output>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.valueAsNumber)}
        onDblClick={() => props.reset !== undefined && props.onInput(props.reset)}
      />
    </label>
  );
}

function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="check">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.currentTarget.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

function Select<T extends string | number>(props: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <label class="select">
      <span>{props.label}</span>
      <select onChange={(e) => props.onChange(props.options[e.currentTarget.selectedIndex][0])}>
        <For each={props.options}>{([v, text]) => <option selected={v === props.value}>{text}</option>}</For>
      </select>
    </label>
  );
}

function Section(props: { title: string; open?: boolean; children: JSX.Element }) {
  return (
    <details open={props.open}>
      <summary>{props.title}</summary>
      <div class="section">{props.children}</div>
    </details>
  );
}

const EQ_LABELS = ['120', '350', '900', '1.8k', '3.2k'];

export function Panel(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const set = app.setSettings;

  return (
    <aside class="panel" aria-label="Receiver settings">
      <Section title="Filter" open>
        <Slider label="Low edge" min={-EDGE_LIMIT[s.mode]} max={EDGE_LIMIT[s.mode]} step={10} value={app.filter().lo} text={`${app.filter().lo} Hz`}
          onInput={(v) => app.setFilter(v, app.filter().hi, 'lo')} />
        <Slider label="High edge" min={-EDGE_LIMIT[s.mode]} max={EDGE_LIMIT[s.mode]} step={10} value={app.filter().hi} text={`${app.filter().hi} Hz`}
          onInput={(v) => app.setFilter(app.filter().lo, v, 'hi')} />
        <Show when={s.mode === 'cw'}>
          <Slider label="Pitch" min={300} max={1200} step={10} value={s.cwPitch} text={`${s.cwPitch} Hz`} reset={DEFAULTS.cwPitch}
            onInput={(v) => set('cwPitch', v)} />
        </Show>
        <button onClick={() => set('filters', s.mode, { ...DEFAULTS.filters[s.mode] })}>Reset filter</button>
      </Section>

      <Section title="Audio" open>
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

      <Section title="Display" open>
        <Select label="Theme" value={s.theme} onChange={(v: ThemeId) => set('theme', v)}
          options={Object.entries(THEMES).map(([id, t]) => [id as ThemeId, t.name] as const)} />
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
        <Slider label="Trace height" min={0} max={400} step={10} value={s.traceHeight} text={s.traceHeight ? `${s.traceHeight} px` : 'Off'}
          onInput={(v) => set('traceHeight', v)} />
        <Slider label="Trace smoothing" min={0} max={0.98} step={0.02} value={1 - s.averaging} text={`${Math.round((1 - s.averaging) * 100)} %`}
          onInput={(v) => set('averaging', 1 - v)} />
        <Check label="Peak hold" checked={s.peakHold} onChange={(v) => set('peakHold', v)} />
      </Section>

      <Section title="Radio">
        <Select label="Tuning step" value={s.step} onChange={(v) => set('step', v)}
          options={STEPS.map((n) => [n, n < 1000 ? `${n} Hz` : `${n / 1000} kHz`] as const)} />
        <Show when={app.radioOn()}
          fallback={
            <label class="select">
              <span>Radio’s dial (kHz)</span>
              <input inputMode="decimal" placeholder="e.g. 14100" title="Without serial control, enter what the radio shows"
                onChange={(e) => {
                  const hz = parseKhz(e.currentTarget.value);
                  if (hz) app.setRadioDial(hz);
                }} />
            </label>
          }>
          <Slider label="ADC gain" min={0} max={24} step={3} value={s.gainDb} text={`${s.gainDb} dB`} onInput={app.setGain} />
          <button onClick={() => app.retune()}>Centre the radio here</button>
        </Show>
        <Slider label="S-meter calibration" min={-150} max={150} value={s.smeterOffset} text={`${s.smeterOffset} dB`} reset={0}
          onInput={(v) => set('smeterOffset', v)} />
        <Check label="Correct I/Q balance automatically" checked={s.autoBalance} onChange={(v) => set('autoBalance', v)} />
        <Check label="Swap I and Q" checked={s.swapIq} onChange={app.setSwap} />
      </Section>

      <SettingsFile app={app} />
      <Diagnostics app={app} />
    </aside>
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
  let picker!: HTMLInputElement;
  const [note, setNote] = createSignal('');

  function download(): void {
    const url = URL.createObjectURL(new Blob([toJson(props.app.settings)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `phasent-web-sdr-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function upload(file: File): Promise<void> {
    try {
      props.app.replaceSettings(fromJson(await file.text()));
      setNote('Settings imported.');
    } catch (e) {
      setNote(`Nothing was changed. ${(e as Error).message}`);
    }
  }

  return (
    <Section title="Settings file">
      <div class="row">
        <button onClick={download}>Download</button>
        <button onClick={() => picker.click()}>Import…</button>
      </div>
      <input ref={picker} type="file" accept=".json,application/json" hidden data-testid="settings-file"
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) void upload(f);
        }} />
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
    <Section title="Diagnostics">
      <Show when={rows().length} fallback={<p class="note">Start a source to see measurements.</p>}>
        <dl data-testid="diagnostics">
          <For each={rows()}>{([k, v]) => (<><dt>{k}</dt><dd>{v}</dd></>)}</For>
        </dl>
      </Show>
    </Section>
  );
}
