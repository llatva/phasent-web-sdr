import { Show } from 'solid-js';
import type { App } from '../app';
import { formatBytes, formatTime } from './format';
import { Section, Select } from './controls';

export function RecordSection(props: { app: App }) {
  const app = props.app;
  const perHour = () => (app.rate() * 2 * app.settings.recordBits * 3600) / 8;
  return (
    <Section app={props.app} title="Record">
      <Show
        when={app.recording()}
        fallback={
          <div class="row">
            <button disabled={!app.running()} onClick={() => void app.record('iq')}>Record I/Q</button>
            <button disabled={!app.running()} onClick={() => void app.record('audio')}>Record audio</button>
          </div>
        }
      >
        {(r) => (
          <>
            <button onClick={() => void app.stopRecording()}>Stop recording</button>
            <p class="note" data-testid="recording">
              {formatTime(r().seconds)}, {formatBytes(r().bytes)}
              {r().lost ? `, ${r().lost} samples lost` : ''}
            </p>
          </>
        )}
      </Show>
      <Select label="I/Q format" value={app.settings.recordBits} onChange={(v) => app.setSettings('recordBits', v)}
        options={[[16, '16-bit'], [24, '24-bit']]} />
      <div class="row">
        <button disabled={!!app.recording()} onClick={() => void app.chooseFolder()}>{app.folder() ? 'Change folder…' : 'Choose folder…'}</button>
        <span class="note ellipsis">{app.folder()?.name}</span>
      </div>
      <p class="note">I/Q takes about {formatBytes(perHour())} an hour. Audio is recorded as you hear it, including volume and mute.</p>
      <p role="status" class="note wrap">{app.recorded()}</p>
    </Section>
  );
}
