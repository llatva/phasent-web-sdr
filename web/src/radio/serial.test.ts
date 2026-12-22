import { describe, expect, it } from 'vitest';
import { RadioParser } from './serial';

const LOG =
  'FA7100000;\r\nFA00007100000;\r\nCLI: event=radio freq_hz=7100500 mode=am demod_volume_pct=50\r\nphasent> ' +
  '\r\nCLI: event=iq_gain adc_pga_db=12\r\nphasent> \r\nCLI: event=audio_route mode=demod\r\n';

describe('radio serial parser', () => {
  it('gives the same events however the text is split', () => {
    for (const size of [1, 5, 64, 1000]) {
      const p = new RadioParser();
      const events = [];
      for (let k = 0; k < LOG.length; k += size) events.push(...p.push(LOG.slice(k, k + size)));
      expect(events).toEqual([
        { type: 'frequency', hz: 7_100_000, reply: true }, // the reply, not the echo before it
        { type: 'frequency', hz: 7_100_500 },
        { type: 'gain', db: 12 },
        { type: 'route', mode: 'demod' },
      ]);
    }
  });

  it('reads other radios, and learns the length of their frequencies', () => {
    const p = new RadioParser('cat');
    expect(p.push('?;FA0000705')).toEqual([]);
    expect(p.push('0000;MD3;')).toEqual([{ type: 'frequency', hz: 7_050_000, reply: true }]);
    expect(p.digits).toBe(11);
    expect(p.push('FA014074000;')).toEqual([{ type: 'frequency', hz: 14_074_000, reply: true }]);
    expect(p.digits).toBe(9);
  });
});
