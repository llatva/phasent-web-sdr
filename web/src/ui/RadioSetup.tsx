import { createEffect, createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '../app';
import { BAUD_RATES, INPUT_RATES, type RadioControl, type RadioKind } from '../settings/settings';
import { allowInputs, inputNames } from '../sources/audio-input';
import { Select } from './controls';
import { parseKhz } from './format';

/** Which radio is connected and, for a custom one, how. */
export function RadioSetup(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  return (
    <>
      <Select label="Radio" value={s.radio} onChange={(v: RadioKind) => void app.setRadioKind(v)}
        options={[['phasent', 'PhasentRX'], ['custom', 'Custom']]} />
      <Show when={s.radio === 'custom'}>
        <Custom app={app} />
      </Show>
    </>
  );
}

function Custom(props: { app: App }) {
  const app = props.app;
  const s = app.settings;
  const [names, setNames] = createSignal<string[]>([]);
  const refresh = async () => setNames(await inputNames());
  createEffect(() => {
    app.running(); // Connecting may have revealed the names.
    void refresh();
  });
  navigator.mediaDevices.addEventListener('devicechange', refresh);
  onCleanup(() => navigator.mediaDevices.removeEventListener('devicechange', refresh));

  async function allow(): Promise<void> {
    try {
      await allowInputs();
      await refresh();
    } catch {
      app.setMessage('Audio input was not allowed, so the inputs cannot be listed.');
    }
  }
  const missing = () => s.customInput && !names().includes(s.customInput);

  return (
    <>
      <Show when={names().length || s.customInput}>
        <Select label="I/Q input" value={s.customInput} onChange={(v) => void app.setCustom({ customInput: v })}
          options={[
            ...(s.customInput ? [] : [['', 'Choose…'] as const]),
            ...(missing() ? [[s.customInput, names().length ? `${s.customInput} (not found)` : s.customInput] as const] : []),
            ...names().map((n) => [n, n] as const),
          ]} />
      </Show>
      <Show when={!names().length}>
        <button onClick={() => void allow()}>List audio inputs…</button>
      </Show>
      <Select label="Sample rate" value={s.customRate} onChange={(v) => void app.setCustom({ customRate: v })}
        options={INPUT_RATES.map((r) => [r, r ? `${r / 1000} kHz` : 'Automatic'] as const)} />
      <Select label="Tuning" value={s.customControl} onChange={(v: RadioControl) => void app.setCustom({ customControl: v })}
        options={[['none', 'Set by hand'], ['cat', 'CAT, serial']]} />
      <Show when={s.customControl === 'cat'}
        fallback={
          <label class="select">
            <span>Centre (kHz)</span>
            <input inputMode="decimal" value={s.customCentreHz / 1000} title="Frequency of the radio's local oscillator, in the middle of the display"
              onChange={(e) => {
                const hz = parseKhz(e.currentTarget.value);
                if (hz) app.setCustomCentre(hz);
                e.currentTarget.value = String(s.customCentreHz / 1000);
              }} />
          </label>
        }>
        <Select label="Baud rate" value={s.customBaud} onChange={(v) => void app.setCustom({ customBaud: v })}
          options={BAUD_RATES.map((b) => [b, String(b)] as const)} />
        <label class="select">
          <span>Dial − LO (kHz)</span>
          <input inputMode="decimal" value={s.customOffsetHz / 1000} title="How far the radio's dial is above the middle of its I/Q signal; often 0"
            onChange={(e) => {
              const khz = Number(e.currentTarget.value.trim().replace(',', '.').replace('−', '-'));
              if (Math.abs(khz) <= 100) app.setCustomOffset(Math.round(khz * 1000));
              e.currentTarget.value = String(s.customOffsetHz / 1000);
            }} />
        </label>
        <button onClick={() => void app.choosePort()}>Choose serial port…</button>
      </Show>
    </>
  );
}
