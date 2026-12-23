import { For } from 'solid-js';

const KEYS: [string, string][] = [
  ['← →', 'Tune one step; with Shift ten steps'],
  ['0–9', 'With the frequency selected: type it in kHz'],
  ['1–7', 'Mode: USB, LSB, CW, AM, SAM, FM, DATA'],
  ['Z', 'Zero beat: tune exactly to the signal in the passband'],
  ['F', 'Next wider filter'],
  ['N', 'Add or remove a notch at the pointer'],
  ['M', 'Mute'],
  ['+ −', 'Zoom in or out'],
  ['0', 'Show the whole band'],
  ['D', '3D view, and back to 2D'],
  ['S', 'Signal view: constellation, phasor, eye'],
  ['B', 'Add a bookmark'],
  ['R', 'Receiver panel (left)'],
  ['V', 'View panel (right)'],
  ['P', 'Both panels'],
  ['?', 'This list'],
];
const MOUSE: [string, string][] = [
  ['Click', 'Tune; snaps to a signal except in USB and LSB'],
  ['Alt + click', 'Add or remove a notch'],
  ['Drag', 'Pan when zoomed in; on a filter edge, a notch or a border, move it'],
  ['Scroll', 'Zoom; with Shift, tune'],
  ['Shift + drag', 'Zoom to a range'],
  ['Right drag', 'In the 3D view: rotate; also Ctrl + drag'],
  ['Right double-click', 'In the 3D view: reset the direction'],
  ['Double-click', 'On a border: reset its position'],
];

const List = (props: { title: string; rows: [string, string][] }) => (
  <>
    <h3>{props.title}</h3>
    <dl>
      <For each={props.rows}>{([key, what]) => <><dt><kbd>{key}</kbd></dt><dd>{what}</dd></>}</For>
    </dl>
  </>
);

export function Shortcuts(props: { ref: (el: HTMLDialogElement) => void }) {
  let dialog!: HTMLDialogElement;
  return (
    <dialog class="shortcuts" aria-label="Shortcuts" ref={(el) => props.ref((dialog = el))}
      // The dialog itself is hit only outside its contents.
      onClick={(e) => e.target === dialog && dialog.close()}>
      <div>
        <List title="Keyboard" rows={KEYS} />
        <List title="Mouse, on the spectrum and waterfall" rows={MOUSE} />
        <button onClick={() => dialog.close()}>Close</button>
      </div>
    </dialog>
  );
}
