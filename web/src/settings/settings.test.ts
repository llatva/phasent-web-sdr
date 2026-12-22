import { describe, expect, it } from 'vitest';
import { DEFAULTS, fromJson, toJson, type Settings } from './settings';
import { gradientTexture, THEMES } from './themes';

const changed: Settings = { ...structuredClone(DEFAULTS), mode: 'cw', eq: [1, -2, 3, 0, 15], theme: 'night', dialHz: 7_030_000 };

describe('settings file', () => {
  it('round-trips', () => {
    expect(fromJson(toJson(changed))).toEqual(changed);
  });

  it('fills in settings added later', () => {
    const file = JSON.parse(toJson(changed));
    delete file.settings.peakHold;
    expect(fromJson(JSON.stringify(file)).peakHold).toBe(DEFAULTS.peakHold);
  });

  it('rejects bad files and names the problem', () => {
    const edit = (f: (o: any) => void) => {
      const o = JSON.parse(toJson(changed));
      f(o);
      return () => fromJson(JSON.stringify(o));
    };
    expect(() => fromJson('{')).toThrow('not valid JSON');
    expect(() => fromJson('{"a":1}')).toThrow('not a PhasentRX');
    expect(edit((o) => (o.version = 99))).toThrow('newer version');
    expect(edit((o) => (o.settings.fftSize = 1000))).toThrow('fftSize');
    expect(edit((o) => (o.settings.volume = null))).toThrow('volume');
    expect(edit((o) => (o.settings.filters.usb.hi = -9e9))).toThrow('filters');
    expect(edit((o) => (o.settings.rangeMax = o.settings.rangeMin))).toThrow('rangeMax');
  });
});

describe('themes', () => {
  it('have valid colours and full gradients', () => {
    for (const t of Object.values(THEMES)) {
      for (const c of [...Object.values(t.ui), t.trace, ...t.gradient]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      const g = gradientTexture(t.gradient);
      expect(g.length).toBe(1024);
    }
  });
});
