import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { MIN_SPAN, type App } from '../app';
import { MODES, Stat, type Mode } from '../shared/types';
import { DecodedText } from './DecodedText';
import { Dial } from './Dial';
import { formatHz, formatTime, MODE_HELP, MODE_NAMES, sUnits } from './format';
import { ReceiverPanel, ViewPanel } from './Panel';
import { bandMhz } from '../settings/bands';
import { canInstall, install, update, updateReady } from '../offline';
import { narrow } from './narrow';
import { RadioSetup } from './RadioSetup';
import { Scope } from './Scope';
import { Shortcuts } from './Shortcuts';
import { Splitter } from './Splitter';
import { StatusBar } from './StatusBar';
import { Waterfall } from './Waterfall';

/** From package.json, filled in by Vite. */
declare const __VERSION__: string;
const NAME = 'Phasent web-browser SDR';

export function Shell(props: { app: App }) {
  const app = props.app;
  /** On a phone one panel at a time covers the waterfall. Not saved, so it starts closed. */
  const [drawer, setDrawer] = createSignal<'left' | 'right'>();
  const isOpen = (side: 'left' | 'right') => (narrow() ? drawer() === side : app.settings[`${side}Open`]);
  function toggle(side: 'left' | 'right'): void {
    if (narrow()) setDrawer((d) => (d === side ? undefined : side));
    else app.setSettings(`${side}Open`, (v) => !v);
  }

  let shortcuts!: HTMLDialogElement;
  createEffect(() => {
    document.title = app.running() ? `${formatHz(app.settings.dialHz)} ${MODE_NAMES[app.settings.mode]} – ${NAME}` : NAME;
  });

  function key(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (e.key === 'Escape') {
      app.setPlacing(false);
      if (narrow()) setDrawer(undefined);
    }
    if (e.ctrlKey || e.metaKey || e.altKey || t.closest('input, select, textarea') || shortcuts.open) return;
    const { step, dialHz } = app.settings;
    const actions: Record<string, () => void> = {
      ArrowRight: () => app.tune(dialHz + step * (e.shiftKey ? 10 : 1)),
      ArrowLeft: () => app.tune(dialHz - step * (e.shiftKey ? 10 : 1)),
      '+': () => app.zoom(1.5),
      '-': () => app.zoom(1 / 1.5),
      '0': () => app.setView(0, app.rate()),
      b: () => app.addBookmark(''),
      f: app.nextPreset,
      d: () => app.running() && app.setSettings('view3d', (v) => !v),
      s: () => app.setSettings('scopeOpen', (v) => !v),
      z: () => void app.zeroBeat(),
      n: () => {
        const at = app.pointer();
        if (at !== undefined) void app.toggleNotch(at, (8 * app.view().span) / innerWidth);
        else if (app.running()) app.setPlacing((v) => !v);
      },
      '?': () => shortcuts.showModal(),
      m: () => app.setMuted(!app.muted()),
      r: () => toggle('left'),
      v: () => toggle('right'),
      p: () => {
        if (narrow()) return void setDrawer((d) => (d ? undefined : 'left'));
        const open = !(app.settings.leftOpen || app.settings.rightOpen);
        app.setSettings({ leftOpen: open, rightOpen: open });
      },
    };
    MODES.forEach((m, k) => (actions[k + 1] = () => app.setMode(m)));
    const action = actions[e.key];
    if (!action) return;
    e.preventDefault();
    action();
  }
  addEventListener('keydown', key);
  onCleanup(() => removeEventListener('keydown', key));

  return (
    <div class="shell">
      <header class="bar">
        <button class="toggle" aria-expanded={isOpen('left')} title={`${isOpen('left') ? 'Hide' : 'Show'} the receiver panel (key R)`} onClick={() => toggle('left')}>
          <Show when={isOpen('left')}><span aria-hidden="true">{'« '}</span></Show>Receiver<Show when={!isOpen('left')}><span aria-hidden="true">{' »'}</span></Show>
        </button>
        <Dial app={app} />
        <Show when={!narrow()} fallback={<BandAndMode app={app} />}>
          <div class="modes" role="radiogroup" aria-label="Mode">
            <For each={MODES}>
              {(m, k) => (
                <button role="radio" aria-checked={app.settings.mode === m} aria-label={MODE_NAMES[m]}
                  aria-description={`${MODE_HELP[m].name}. ${MODE_HELP[m].use}. Key ${k() + 1}`} onClick={() => app.setMode(m)}>
                  {MODE_NAMES[m]}
                  <span class="tip" aria-hidden="true">
                    <b>{MODE_HELP[m].name}</b> <kbd>{k() + 1}</kbd>
                    <br />
                    {MODE_HELP[m].use}
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
        <SMeter app={app} />
        <div class="volume">
          <button aria-pressed={app.muted()} title="Key M" onClick={() => app.setMuted(!app.muted())}>{app.muted() ? 'Muted' : 'Mute'}</button>
          <input type="range" aria-label="Volume" min={0} max={1} step={0.01} value={app.settings.volume}
            onInput={(e) => app.setSettings('volume', e.currentTarget.valueAsNumber)} />
        </div>
        <Show when={!narrow()}>
          <Title />
        </Show>
        <Show when={app.recording()}>
          {(r) => (
            <button class="recording" onClick={() => void app.stopRecording()}>
              Stop recording {r().what === 'iq' ? 'I/Q' : 'audio'} <span>{formatTime(r().seconds)}</span>
            </button>
          )}
        </Show>
        <Show when={app.running()}>
          {(r) => (
            <div class="source">
              <span title={r().label}>{r().label}</span>
              <button onClick={() => void app.stop()}>Stop</button>
            </div>
          )}
        </Show>
        <button class="toggle" aria-expanded={isOpen('right')} title={`${isOpen('right') ? 'Hide' : 'Show'} the view panel (key V)`} onClick={() => toggle('right')}>
          <Show when={!isOpen('right')}><span aria-hidden="true">{'« '}</span></Show>View<Show when={isOpen('right')}><span aria-hidden="true">{' »'}</span></Show>
        </button>
      </header>
      <Show when={isOpen('left')}>
        <ReceiverPanel app={app} />
      </Show>
      <main>
        <Show when={!narrow()}>
          <div class="bands" role="group" aria-label="Band">
            <For each={app.bands()}>
              {(b) => (
                <button aria-label={`${bandMhz(b)} MHz, ${b.name}`} aria-pressed={app.bandNow()?.name === b.name} disabled={!app.radioOn()}
                  title={app.radioOn() ? `${b.name}: returns to your last frequency` : `${b.name}: connect a radio that the app can tune`}
                  onClick={() => app.goBand(b)}>{bandMhz(b)}</button>
              )}
            </For>
            <span>MHz</span>
          </div>
        </Show>
        <div class="views">
          <div class="plot">
            <Waterfall app={app} />
            <Show when={!app.running()}>
              <Start app={app} />
            </Show>
            <Show when={app.running() && app.settings.view3d && app.settings.hint3d}>
              <Hint3d app={app} />
            </Show>
            <div class="bottom">
              <Show when={app.running()}>
                <Zoom app={app} />
              </Show>
              <Notices app={app} />
              <Show when={app.running() && app.decoding()}>
                <DecodedText app={app} />
              </Show>
            </div>
          </div>
          <Show when={app.running() && app.settings.scopeOpen}>
            <Scope app={app} />
          </Show>
        </div>
      </main>
      <Show when={!narrow()} fallback={<Show when={drawer()}><div class="backdrop" onClick={() => setDrawer(undefined)} /></Show>}>
        <Splitter app={app} side="left" />
        <Splitter app={app} side="right" />
      </Show>
      <Show when={isOpen('right')}>
        <ViewPanel app={app} />
      </Show>
      <StatusBar app={app} onShortcuts={() => shortcuts.showModal()} />
      <Shortcuts ref={(el) => (shortcuts = el)} />
    </div>
  );
}

function Title() {
  return (
    <div class="title" title={`Phasent web-browser SDR (by OH3HZB) v${__VERSION__}`}>
      <span>
      Phasent web-browser SDR <small>v{__VERSION__}</small>
      </span>
    </div>
  );
}

/** Drop-downs in place of the two rows of buttons, for small screens. */
function BandAndMode(props: { app: App }) {
  const app = props.app;
  return (
    <>
      <select aria-label="Band" disabled={!app.radioOn()} title={app.radioOn() ? 'Returns to your last frequency on the band' : 'Connect a radio that the app can tune'}
        onChange={(e) => {
          const b = app.bands().find((x) => x.name === e.currentTarget.value);
          if (b) app.goBand(b);
        }}>
        <option value="" disabled hidden selected={!app.bandNow()}>Band</option>
        <For each={app.bands()}>{(b) => <option value={b.name} selected={app.bandNow()?.name === b.name}>{bandMhz(b)} MHz</option>}</For>
      </select>
      <select aria-label="Mode" title={MODE_HELP[app.settings.mode].name} onChange={(e) => app.setMode(e.currentTarget.value as Mode)}>
        <For each={MODES}>{(m) => <option value={m} selected={app.settings.mode === m}>{MODE_NAMES[m]}</option>}</For>
      </select>
    </>
  );
}

/** How to move in the 3D view. Zooming comes first: at full width there is nothing to pan to. */
function Hint3d(props: { app: App }) {
  const touch = matchMedia('(pointer: coarse)').matches;
  const rows = touch
    ? [['Pinch', 'zoom in'], ['Drag', 'pan when zoomed in'], ['Two fingers', 'rotate'], ['Tap', 'tune']]
    : [['Scroll', 'zoom in at the pointer'], ['Drag', 'pan when zoomed in'], ['Right-drag', 'rotate'], ['Click', 'tune']];
  return (
    <div class="hint" role="note" aria-label="3D view controls">
      <dl>
        <For each={rows}>{([how, what]) => <><dt>{how}</dt><dd>{what}</dd></>}</For>
      </dl>
      <button class="icon" aria-label="Close the guide" title="Close. The list stays under Shortcuts (key ?)" onClick={() => props.app.setSettings('hint3d', false)}>✕</button>
    </div>
  );
}

function Zoom(props: { app: App }) {
  const app = props.app;
  const full = () => app.view().span >= app.rate();
  return (
    <div class="zoom" role="group" aria-label="Zoom and views">
      <button aria-label="Zoom out" title="Zoom out (key -)" disabled={full()} onClick={() => app.zoom(1 / 2)}>−</button>
      <button aria-label="Zoom in" title="Zoom in (key +). Shift + drag zooms to a range." disabled={app.view().span <= MIN_SPAN} onClick={() => app.zoom(2)}>+</button>
      <button title="Show the whole band (key 0)" disabled={full()} onClick={() => app.setView(0, app.rate())}>Full</button>
      <button title={app.settings.view3d ? 'Back to the spectrum and waterfall (key D)' : 'Show the spectrum over time as a landscape (key D)'}
        onClick={() => app.setSettings('view3d', (v) => !v)}>{app.settings.view3d ? '2D' : '3D'}</button>
      <button aria-pressed={app.settings.scopeOpen} title="Constellation, phasor and eye diagram of the filtered signal (key S)"
        onClick={() => app.setSettings('scopeOpen', (v) => !v)}>Signal view</button>
    </div>
  );
}

function SMeter(props: { app: App }) {
  const [v, setV] = createSignal({ dbm: -200, flags: 0 });
  const timer = setInterval(() => {
    const st = props.app.engine.stats;
    const { smeterOffset, gainDb } = props.app.settings;
    setV({ dbm: props.app.running() ? st[Stat.LevelDbfs] + smeterOffset - (props.app.custom() ? 0 : gainDb) : -200, flags: st[Stat.Flags] });
  }, 80);
  onCleanup(() => clearInterval(timer));
  // S0 to S9 takes 60 % of the bar, S9+60 the rest.
  const fill = () => {
    const d = v().dbm + 73;
    return Math.max(0, Math.min(1, d < 0 ? 0.6 * (1 + d / 54) : 0.6 + (0.4 * d) / 60));
  };
  const calibrated = () => props.app.settings.smeterOffset !== 0;
  return (
    <div class="smeter" title={calibrated() ? 'Signal level' : 'Signal level, not calibrated: set S-meter calibration under Radio'}>
      <div class="smeter-bar"><i style={{ transform: `scaleX(${fill()})` }} /></div>
      <span>{props.app.running() ? sUnits(v().dbm) : '–'}</span>
      <span class="dim">{props.app.running() ? `${Math.round(v().dbm)} ${calibrated() ? 'dBm' : 'dBFS'}` : ''}</span>
      <span class="flag">
        {!props.app.running() ? '' : !(v().flags & 1) ? 'Squelched' : props.app.settings.mode === 'sam' ? (v().flags & 2 ? 'Locked' : 'No lock') : ''}
      </span>
    </div>
  );
}

function Start(props: { app: App }) {
  let picker!: HTMLInputElement;
  return (
    <div class="start">
      <div class="logo" role="img" aria-label="Phasent logo" />
      <h1 class="name">
        {NAME} <small>by OH3HZB</small>
        <span>Version {__VERSION__}</span>
      </h1>
      <div class="section setup">
        <RadioSetup app={props.app} />
      </div>
      <button class="primary" disabled={props.app.busy()} onClick={() => void props.app.connect()}>
        {props.app.busy() ? 'Connecting…' : props.app.custom() ? 'Connect radio' : 'Connect PhasentRX'}
      </button>
      <div class="row">
        <button disabled={props.app.busy()} onClick={() => void props.app.demo()}>Demo signals</button>
        <button disabled={props.app.busy()} onClick={() => picker.click()}>Open I/Q recording…</button>
        <Show when={canInstall()}>
          <button title="Opens in its own window and works without a network" onClick={() => void install()}>Install app…</button>
        </Show>
        <Show when={navigator.usb && !props.app.custom()}>
          <button disabled={props.app.busy()} title="Needs firmware with the bulk I/Q interface" onClick={() => void props.app.connectBulk()}>
            Bulk USB…
          </button>
        </Show>
      </div>
      <input ref={picker} type="file" accept=".wav,audio/wav" hidden data-testid="iq-file"
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) void props.app.openFile(f);
        }} />
      <p class="legal">
        <a href="LICENSE.txt" target="_blank">GPL licence</a>
        <a href="THIRD-PARTY-NOTICES.txt" target="_blank">Third-party licences</a>
        <a href="https://github.com/llatva/phasent-web-sdr" target="_blank" rel="noreferrer">Source code</a>
      </p>
    </div>
  );
}

function Notices(props: { app: App }) {
  const [short, setShort] = createSignal(0);
  const timer = setInterval(() => {
    const r = props.app.running();
    const got = props.app.engine.stats[Stat.InputRate];
    setShort(r?.kind === 'audio' && got > 0 && got < r.rate * 0.97 ? got / r.rate : 0);
  }, 1000);
  onCleanup(() => clearInterval(timer));
  return (
    <div class="notices" role="status">
      <Show when={updateReady()}>
        <p class="quiet">
          A new version is ready. <button onClick={update}>Restart now</button>
        </p>
      </Show>
      <Show when={props.app.message()}>
        <p>
          {props.app.message()} <button onClick={() => props.app.setMessage('')}>Dismiss</button>
        </p>
      </Show>
      <Show when={short()}>
        <p>
          Only {Math.round(short() * 100)} % of the samples arrive from the radio, so reception is distorted. This needs a firmware fix (PLAN.md, section 1).
        </p>
      </Show>
      <Show when={props.app.running()?.kind === 'audio' && props.app.custom() && props.app.rate() < props.app.settings.customRate}>
        <p class="quiet">The browser delivers {props.app.rate() / 1000} kHz instead of {props.app.settings.customRate / 1000} kHz, so less of the band is visible.</p>
      </Show>
      <Show when={props.app.running()?.kind === 'audio' && !props.app.custom() && props.app.rate() < 90_000}>
        <p class="quiet">The browser limits USB audio to {props.app.rate() / 1000} kHz, about half of the receiver’s bandwidth.</p>
      </Show>
    </div>
  );
}
