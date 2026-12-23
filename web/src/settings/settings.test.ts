import { describe, expect, it } from 'vitest';
import { DEFAULTS, filterPresets, fromJson, toJson, validFilter, type Settings } from './settings';
import { MODES } from '../shared/types';
import { bandMhz, bandsIn } from './bands';
import { contrast, gradientTexture, isTheme, THEMES, themeFromJson, themeToJson, type Theme, waterfallMarks } from './themes';

const changed: Settings = { ...structuredClone(DEFAULTS), mode: 'cw', eq: [1, -2, 3, 0, 15], theme: 'night', view3d: true, orbitYaw: -120.5, orbitPitch: 90, dialHz: 7_030_000 };

describe('settings file', () => {
  it('round-trips', () => {
    expect(fromJson(toJson(changed))).toEqual(changed);
  });

  it('round-trips bookmarks and custom themes', () => {
    const own: Theme = { ...structuredClone(THEMES.light as Theme), name: 'Mine' };
    const s: Settings = {
      ...structuredClone(DEFAULTS),
      bookmarks: [{ id: 'a', name: 'FT8', hz: 14_074_000, mode: 'usb', lo: 100, hi: 3000 }],
      customThemes: { 'own-1': own },
      theme: 'own-1',
    };
    expect(fromJson(toJson(s))).toEqual(s);
    expect(() => fromJson(toJson({ ...s, customThemes: {} }))).toThrow('theme');
    expect(() => fromJson(toJson({ ...s, bookmarks: [...s.bookmarks, ...s.bookmarks] }))).toThrow('bookmarks');
    expect(() => fromJson(toJson({ ...s, bookmarks: [{ ...s.bookmarks[0], hi: 1e9 }] }))).toThrow('bookmarks');
  });

  it('fills in settings added later', () => {
    const file = JSON.parse(toJson(changed));
    delete file.settings.peakHold;
    expect(fromJson(JSON.stringify(file)).peakHold).toBe(DEFAULTS.peakHold);
  });

  it('gives older files the filter of modes added later', () => {
    const file = JSON.parse(toJson(changed));
    delete file.settings.filters.data;
    file.settings.filters.cw = { lo: -100, hi: 100 };
    expect(fromJson(JSON.stringify(file)).filters).toEqual({ ...DEFAULTS.filters, cw: { lo: -100, hi: 100 } });
  });

  it('checks the notches', () => {
    const notches = [{ hz: 14_100_123.4, width: 50 }];
    expect(fromJson(toJson({ ...changed, notches })).notches).toEqual(notches);
    expect(() => fromJson(toJson({ ...changed, notches: [{ hz: 1, width: 51 }] }))).toThrow('notches');
  });

  it('keeps both panels closed when the single panel was closed', () => {
    const file = JSON.parse(toJson(changed));
    delete file.settings.leftOpen;
    delete file.settings.rightOpen;
    file.settings.panelOpen = false;
    expect(fromJson(JSON.stringify(file))).toMatchObject({ leftOpen: false, rightOpen: false });
    file.settings.panelOpen = true;
    expect(fromJson(JSON.stringify(file))).toMatchObject({ leftOpen: true, rightOpen: true });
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
    expect(edit((o) => (o.settings.openSections = ['Audio', 'Nope']))).toThrow('openSections');
    expect(edit((o) => (o.settings.volume = null))).toThrow('volume');
    expect(edit((o) => (o.settings.filters.usb.hi = -9e9))).toThrow('filters');
    expect(edit((o) => (o.settings.rangeMax = o.settings.rangeMin))).toThrow('rangeMax');
  });
});

it('keeps a hidden spectrum from settings with a height in pixels', () => {
  const old = (traceHeight: number) => {
    const file = JSON.parse(toJson(DEFAULTS)) as { settings: Record<string, unknown> };
    delete file.settings.traceShare;
    file.settings.traceHeight = traceHeight;
    return fromJson(JSON.stringify(file));
  };
  expect(old(0)).toMatchObject({ traceShare: 0 });
  expect(old(160)).toMatchObject({ traceShare: null });
});

describe('presets', () => {
  it('are valid, get wider, and include the default filter', () => {
    for (const mode of MODES) {
      const all = filterPresets(mode);
      expect(all.every((p) => validFilter(mode, p.lo, p.hi)), mode).toBe(true);
      expect(all.some((p) => p.lo === DEFAULTS.filters[mode].lo && p.hi === DEFAULTS.filters[mode].hi), mode).toBe(true);
      all.reduce((a, b) => (expect(b.hi - b.lo).toBeGreaterThan(a.hi - a.lo), b));
    }
  });

  it('have the usual names in MHz', () => {
    expect(([1, 2, 3] as const).map((r) => bandsIn(r, 0, 60e6).map(bandMhz).join(' '))).toEqual(Array(3).fill('1.8 3.5 5 7 10 14 18 21 24 28 50'));
  });

  it('start inside every band of every region', () => {
    for (const region of [1, 2, 3] as const)
      for (const b of bandsIn(region, 0, 2e9)) expect(b.start.hz > b.lo && b.start.hz < b.hi, `${b.name} ${region}`).toBe(true);
  });
});

describe('themes', () => {
  it('keep their font, and need none', () => {
    const retro = THEMES.retro as Theme;
    expect(themeFromJson(themeToJson(retro))).toEqual(retro);
    expect(themeFromJson(themeToJson(THEMES.night as Theme))).not.toHaveProperty('font');
    expect(isTheme({ ...retro, font: 'url(x)' })).toBe(false);
  });

  it('have valid colours and full gradients', () => {
    for (const t of Object.values(THEMES)) {
      for (const c of [...Object.values(t.ui), t.trace, ...t.gradient]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      const g = gradientTexture(t.gradient);
      expect(g.length).toBe(1024);
      expect(isTheme(t)).toBe(true);
      // Predefined themes meet the contrast the editor asks of custom ones.
      for (const [a, b] of [[t.ui.text, t.ui.surface], [t.ui.dim, t.ui.surface], [t.ui.text, t.ui.raised], [t.ui.onAccent, t.ui.accent]])
        expect(contrast(a, b), `${t.name}: ${a} on ${b}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('light and high contrast themes are well above the minimum', () => {
    for (const { ui } of [THEMES.light, THEMES.contrast, THEMES.contrastOrange, THEMES.contrastGreen, THEMES.retroBlack])
      for (const [a, b] of [[ui.text, ui.surface], [ui.dim, ui.surface], [ui.text, ui.raised], [ui.onAccent, ui.accent], [ui.accent, ui.surface]])
        expect(contrast(a, b)).toBeGreaterThanOrEqual(6.5);
  });

  it('keep lines visible over the waterfall', () => {
    for (const t of Object.values(THEMES) as Theme[]) {
      const m = waterfallMarks(t);
      expect(contrast(m.dial, t.gradient[1]), t.name).toBeGreaterThanOrEqual(3);
      expect(contrast(m.plain, t.gradient[1]), t.name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('are shared as files', () => {
    const t = THEMES.night as Theme;
    expect(themeFromJson(themeToJson(t))).toEqual(t);
    expect(() => themeFromJson(themeToJson({ ...t, gradient: ['#000000'] }))).toThrow('invalid values');
    expect(() => themeFromJson(toJson(DEFAULTS))).toThrow('not a PhasentRX Web SDR theme');
  });
});

describe('band plan', () => {
  it('depends on the region', () => {
    const at = (r: 0 | 1 | 2) => bandsIn(r, 7_250_000, 7_350_000).map((b) => b.name);
    expect([at(0), at(1), at(2)]).toEqual([[], [], ['40 m']]);
    expect(bandsIn(1, 13_950_000, 14_050_000)).toMatchObject([{ name: '20 m', lo: 14_000_000, hi: 14_350_000 }]);
  });
});
