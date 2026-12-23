import { For, type JSX } from 'solid-js';
import type { App } from '../app';
import type { SectionTitle } from '../settings/settings';

export function Slider(props: {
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
        // The label belongs to its first field, which is the output.
        aria-label={props.label}
        aria-valuetext={props.text}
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

export function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <label class="check" classList={{ dim: props.disabled }} title={props.title}>
      <input type="checkbox" disabled={props.disabled} checked={props.checked} onChange={(e) => props.onChange(e.currentTarget.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

export function Select<T extends string | number>(props: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <label class="select">
      <span>{props.label}</span>
      <select onChange={(e) => props.onChange(props.options[e.currentTarget.selectedIndex][0])}>
        <For each={props.options}>{([v, text]) => <option selected={v === props.value}>{text}</option>}</For>
      </select>
    </label>
  );
}

/** A collapsible group. Whether it is open is remembered. */
export function Section(props: { app: App; title: SectionTitle; children: JSX.Element }) {
  const open = () => props.app.settings.openSections.includes(props.title);
  return (
    <details open={open()}
      onToggle={(e) => {
        const now = e.currentTarget.open;
        if (now !== open()) props.app.setSettings('openSections', (list) => (now ? [...list, props.title] : list.filter((t) => t !== props.title)));
      }}>
      <summary>{props.title}</summary>
      <div class="section">{props.children}</div>
    </details>
  );
}

/** A button that opens a file dialog for a JSON file. */
export function FileButton(props: { testId: string; onFile: (f: File) => void; children: JSX.Element }) {
  let picker!: HTMLInputElement;
  return (
    <>
      <button onClick={() => picker.click()}>{props.children}</button>
      <input ref={picker} type="file" accept=".json,application/json" hidden data-testid={props.testId}
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = ''; // The same file can be chosen again.
          if (f) props.onFile(f);
        }} />
    </>
  );
}

export function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
