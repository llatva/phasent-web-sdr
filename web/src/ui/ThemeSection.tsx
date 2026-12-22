import { createSignal, For, Index, Show } from 'solid-js';
import { unwrap } from 'solid-js/store';
import type { App } from '../app';
import { contrast, GRADIENT_STOPS, isPredefined, themeFromJson, THEMES, themeToJson, type Theme } from '../settings/themes';
import { download, FileButton, Section, Select } from './controls';

const COLOURS: [keyof Theme['ui'], string][] = [
  ['bg', 'Background'],
  ['surface', 'Panels'],
  ['raised', 'Buttons'],
  ['line', 'Borders'],
  ['text', 'Text'],
  ['dim', 'Secondary text'],
  ['accent', 'Accent'],
  ['onAccent', 'Text on accent'],
  ['warn', 'Warnings, bookmarks'],
];

export function ThemeSection(props: { app: App }) {
  const app = props.app;
  const [note, setNote] = createSignal('');
  const own = () => !isPredefined(app.settings.theme);

  function copy(): void {
    const t = structuredClone(unwrap(app.theme())) as Theme;
    app.addTheme({ ...t, name: `${t.name} copy`.slice(0, 60) });
  }

  async function upload(file: File): Promise<void> {
    try {
      app.addTheme(themeFromJson(await file.text()));
      setNote('');
    } catch (e) {
      setNote((e as Error).message);
    }
  }

  return (
    <Section app={props.app} title="Theme">
      <Select label="Theme" value={app.settings.theme} onChange={(v) => app.setSettings('theme', v)}
        options={[...Object.entries(THEMES), ...Object.entries(app.settings.customThemes)].map(([id, t]) => [id, t.name] as const)} />
      <div class="gradient" aria-hidden="true" style={{ background: `linear-gradient(90deg, ${app.theme().gradient.join(', ')})` }} />
      <div class="row">
        <button onClick={copy}>{own() ? 'Duplicate' : 'Customise'}</button>
        <FileButton testId="theme-file" onFile={upload}>Import…</FileButton>
        <Show when={own()}>
          <button onClick={() => download(`${app.theme().name.replace(/[^\p{L}\p{N}]+/gu, '-')}.theme.json`, themeToJson(app.theme()))}>Download</button>
        </Show>
      </div>
      <p role="status" class="note">{note()}</p>
      <Show when={own()}>
        <Editor app={app} />
      </Show>
    </Section>
  );
}

function Editor(props: { app: App }) {
  const theme = () => props.app.theme();
  const edit = props.app.editTheme;
  const gradient = (change: (g: string[]) => void) =>
    edit((t) => {
      const g = [...t.gradient];
      change(g);
      return { ...t, gradient: g };
    });
  const weak = () => {
    const u = theme().ui;
    const pairs = [
      ['Text on panels', u.text, u.surface],
      ['Secondary text on panels', u.dim, u.surface],
      ['Text on buttons', u.text, u.raised],
      ['Text on accent', u.onAccent, u.accent],
    ] as const;
    return pairs.filter(([, a, b]) => contrast(a, b) < 4.5).map(([name]) => name);
  };

  return (
    <div class="editor">
      <label class="select">
        <span>Name</span>
        <input value={theme().name} maxLength={60}
          onChange={(e) => {
            const name = e.currentTarget.value.trim();
            if (name) edit((t) => ({ ...t, name }));
            else e.currentTarget.value = theme().name;
          }} />
      </label>
      <Select label="Style of controls" value={theme().scheme} onChange={(scheme) => edit((t) => ({ ...t, scheme }))}
        options={[['dark', 'Dark'], ['light', 'Light']]} />
      <Select label="Font" value={theme().font ?? 'normal'} onChange={(font) => edit((t) => ({ ...t, font }))}
        options={[['normal', 'Normal'], ['retro', 'Retro']]} />
      <div class="colours">
        <For each={COLOURS}>
          {([key, label]) => (
            <label>
              <input type="color" value={theme().ui[key]} onInput={(e) => edit((t) => ({ ...t, ui: { ...t.ui, [key]: e.currentTarget.value } }))} />
              <span>{label}</span>
            </label>
          )}
        </For>
        <label>
          <input type="color" value={theme().trace} onInput={(e) => edit((t) => ({ ...t, trace: e.currentTarget.value }))} />
          <span>Spectrum trace</span>
        </label>
      </div>
      <fieldset class="stops">
        <legend>Waterfall, weak to strong</legend>
        <Index each={theme().gradient}>
          {(colour, k) => (
            <input type="color" aria-label={`Waterfall colour ${k + 1}`} value={colour()} onInput={(e) => gradient((g) => (g[k] = e.currentTarget.value))} />
          )}
        </Index>
        <button class="icon" aria-label="Add a colour at the strong end" title="Add" disabled={theme().gradient.length >= GRADIENT_STOPS.max}
          onClick={() => gradient((g) => g.push(g[g.length - 1]))}>+</button>
        <button class="icon" aria-label="Remove the strongest colour" title="Remove" disabled={theme().gradient.length <= GRADIENT_STOPS.min}
          onClick={() => gradient((g) => g.pop())}>−</button>
      </fieldset>
      <Show when={weak().length}>
        <p class="note warn">Hard to read: {weak().join(', ')}. More difference in brightness helps.</p>
      </Show>
      <button onClick={props.app.removeTheme}>Delete this theme</button>
    </div>
  );
}
