import { createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '../app';
import { Stat } from '../shared/types';

type State = 'ok' | 'warn' | 'off';
interface Item {
  state: State;
  text: string;
}

/** Without new samples for this long, the stream counts as stopped. */
const STALL_MS = 1500;
/** Measurements need this long to settle after a start. */
const SETTLE_MS = 3000;
/** How long a new loss stays highlighted. */
const RECENT_MS = 10_000;

const kHz = (hz: number) => (hz / 1000).toFixed(1);

/** The few measurements that tell whether reception works. Details are under Diagnostics. */
export function StatusBar(props: { app: App; onShortcuts: () => void }) {
  const app = props.app;
  const { stats } = app.engine;
  const [now, setNow] = createSignal(read());

  function read() {
    return {
      at: performance.now(),
      received: app.engine.received(),
      rate: stats[Stat.InputRate],
      lost: stats[Stat.SourceGaps] + stats[Stat.LostFrames],
      dropouts: stats[Stat.Underruns],
      load: stats[Stat.DspLoad],
    };
  }

  let source: unknown;
  const [since, setSince] = createSignal({ start: 0, data: 0, lost: -Infinity, dropouts: -Infinity });
  const timer = setInterval(() => {
    const old = now();
    const next = read();
    const at = next.at;
    if (app.running() !== source) {
      source = app.running();
      setSince({ start: at, data: at, lost: -Infinity, dropouts: -Infinity });
    } else {
      const settled = at - since().start > SETTLE_MS;
      setSince((s) => ({
        start: s.start,
        data: next.received !== old.received ? at : s.data,
        lost: settled && next.lost > old.lost ? at : s.lost,
        dropouts: settled && next.dropouts > old.dropouts ? at : s.dropouts,
      }));
    }
    setNow(next);
  }, 500);
  onCleanup(() => clearInterval(timer));

  const iq = (): Item => {
    const r = app.running();
    if (!r) return { state: 'off', text: 'Not connected' };
    const { at, rate } = now();
    const settling = at - since().start < SETTLE_MS;
    if (at - since().data > STALL_MS) return { state: 'warn', text: 'No data' };
    if (r.kind === 'generator') return { state: 'off', text: 'Demo' };
    if (r.kind === 'file') return { state: 'off', text: 'Recording' };
    if (rate <= 0) return settling ? { state: 'off', text: 'Starting' } : { state: 'warn', text: 'No data' };
    if (rate < r.rate * 0.97) return { state: 'warn', text: `${kHz(rate)} of ${kHz(r.rate)} kHz` };
    return { state: 'ok', text: `${kHz(r.rate)} kHz` };
  };

  const ctrl = (): Item => {
    if (app.radioOn()) return app.radioHeard() ? { state: 'ok', text: 'Connected' } : { state: 'warn', text: 'No reply' };
    const kind = app.running()?.kind;
    if (app.fixed()) return { state: 'off', text: 'Not used' };
    return { state: kind === 'audio' || kind === 'bulk' ? 'warn' : 'off', text: 'Not connected' };
  };

  const count = (n: number, last: number): Item => ({ state: now().at - last < RECENT_MS ? 'warn' : 'off', text: n.toLocaleString('en') });

  return (
    <footer class="status" aria-label="Status">
      <Light name="IQ" item={iq()} title="Samples from the radio" />
      <Light name="CTRL" item={ctrl()} title="Serial control of the radio" />
      <Show when={app.running()}>
        <Value name="Lost samples" item={count(now().lost, since().lost)} title="Since the start, on the radio link and in the app" />
        <Value name="Audio dropouts" item={count(now().dropouts, since().dropouts)} title="Since the start" />
        <Value name="DSP load" item={{ state: now().load > 0.7 ? 'warn' : 'off', text: `${Math.round(now().load * 100)} %` }} title="Share of one processor core" />
      </Show>
      <button title="Keyboard and mouse (key ?)" onClick={() => props.onShortcuts()}>Shortcuts</button>
    </footer>
  );
}

function Light(props: { name: string; item: Item; title: string }) {
  return (
    <span class="light" data-state={props.item.state} title={props.title}>
      <i /> <b>{props.name}</b> <span>{props.item.text}</span>
    </span>
  );
}

function Value(props: { name: string; item: Item; title: string }) {
  return (
    <span data-state={props.item.state} title={props.title}>
      {props.name} <span>{props.item.text}</span>
    </span>
  );
}
