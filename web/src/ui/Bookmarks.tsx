import { createMemo, createSignal, For, Show } from 'solid-js';
import type { App } from '../app';
import { formatHz, MODE_NAMES } from './format';
import { Section } from './controls';

export function Bookmarks(props: { app: App }) {
  const app = props.app;
  const [name, setName] = createSignal('');
  const [search, setSearch] = createSignal('');
  const [editing, setEditing] = createSignal<string>();
  const shown = createMemo(() => {
    const q = search().trim().toLowerCase();
    return q ? app.settings.bookmarks.filter((b) => `${b.name} ${b.hz} ${MODE_NAMES[b.mode]}`.toLowerCase().includes(q)) : app.settings.bookmarks;
  });

  return (
    <Section app={props.app} title="Bookmarks">
      <form
        class="row"
        onSubmit={(e) => {
          e.preventDefault();
          app.addBookmark(name());
          setName('');
        }}
      >
        <input class="grow" placeholder="Name" aria-label="Name of the new bookmark" maxLength={100} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        <button title="Key B">Add</button>
      </form>
      <Show when={app.settings.bookmarks.length > 8}>
        <input type="search" placeholder="Search" aria-label="Search bookmarks" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
      </Show>
      <Show when={app.settings.bookmarks.length} fallback={<p class="note">Saves the current frequency, mode and filter.</p>}>
        <ul class="bookmarks">
          <For each={shown()}>
            {(b) => (
              <li classList={{ current: b.hz === app.settings.dialHz && b.mode === app.settings.mode }}>
                <Show
                  when={editing() === b.id}
                  fallback={
                    <button class="recall" title="Double-click to rename" onClick={() => app.recall(b)} onDblClick={() => setEditing(b.id)}>
                      <span>{b.name}</span>
                      <small>{formatHz(b.hz)} {MODE_NAMES[b.mode]}</small>
                    </button>
                  }
                >
                  <input
                    class="grow"
                    aria-label="Bookmark name"
                    maxLength={100}
                    value={b.name}
                    ref={(el) => queueMicrotask(() => el.select())}
                    onBlur={(e) => {
                      if (editing() === b.id) app.renameBookmark(b.id, e.currentTarget.value);
                      setEditing(undefined);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') setEditing(undefined);
                    }}
                  />
                </Show>
                <button class="icon" aria-label={`Rename ${b.name}`} title="Rename" onClick={() => setEditing(b.id)}>✎</button>
                <button class="icon" aria-label={`Delete ${b.name}`} title="Delete" onClick={() => app.removeBookmark(b.id)}>×</button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Section>
  );
}
