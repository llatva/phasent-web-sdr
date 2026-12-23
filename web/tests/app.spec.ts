import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { DEFAULTS } from '../src/settings/settings';
import { Stat } from '../src/shared/types';
import { GENERATOR_CENTRE as CENTRE, SIGNALS } from '../src/sources/generator';

type Phasent = import('../src/app').App;
declare const phasent: Phasent;

let problems: string[];
test.beforeEach(async ({ page }) => {
  problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await page.goto('/');
});
test.afterEach(async ({ page }) => {
  expect(problems).toEqual([]);
  expect(await page.evaluate(() => phasent.message())).toBe('');
});

const demo = async (page: Page) => {
  await page.getByRole('button', { name: 'Demo signals' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.waitForTimeout(2000);
};

/** Mean brightness of a waterfall column, averaged down the picture. */
async function columns(page: Page): Promise<number[]> {
  const png = (await page.locator('.waterfall').screenshot()).toString('base64');
  return page.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
    c.drawImage(bmp, 0, 0);
    const h = 30;
    const { data } = c.getImageData(0, phasent.traceHeight() + phasent.scaleHeight() + 8, bmp.width, h);
    return Array.from({ length: bmp.width }, (_, x) => {
      let s = 0;
      for (let y = 0; y < h; y++) for (let k = 0; k < 3; k++) s += data[4 * (y * bmp.width + x) + k];
      return s / h / 3;
    });
  }, png);
}

const peakNear = (c: number[], x: number, r = 6) => Math.max(...c.slice(Math.round(x) - r, Math.round(x) + r + 1));

test('draws signals at their frequency, also when zoomed', async ({ page }) => {
  await demo(page);
  await page.evaluate((hz) => phasent.tune(hz), CENTRE);
  await page.waitForTimeout(300);
  let c = await columns(page);
  const at = (hz: number) => ((hz - page_f0) / page_span) * c.length;
  let page_f0 = -93750 / 2;
  let page_span = 93750;
  const quiet = [...c].sort((a, b) => a - b)[c.length >> 1];
  expect(peakNear(c, at(SIGNALS.am), 2)).toBeGreaterThan(quiet + 60);
  // Its mirror image must be empty: the spectrum is not reversed.
  // 24.4 kHz is the lower AM sideband; -24.4 kHz lies between FM sidebands.
  expect(peakNear(c, at(SIGNALS.am - 600), 2)).toBeGreaterThan(quiet + 60);
  expect(peakNear(c, at(600 - SIGNALS.am), 2)).toBeLessThan(quiet + 25);

  await page.evaluate((mid) => phasent.setView(mid, 4000), SIGNALS.am + 500);
  await page.waitForTimeout(300);
  c = await columns(page);
  [page_f0, page_span] = [SIGNALS.am + 500 - 2000, 4000];
  for (const f of [-600, 0, 600]) expect(peakNear(c, at(SIGNALS.am + f), 3)).toBeGreaterThan(quiet + 40);
  expect(peakNear(c, at(SIGNALS.am + 300), 3)).toBeLessThan(quiet + 30);
});

/**
 * Clock correction may shift pitch by 0.6 % while a busy computer refills the
 * audio queue: 9 Hz at 1500 Hz, plus the 4 Hz steps of the search below.
 */
const PITCH_TOLERANCE = 14;

/** Plays for a while and returns the strongest frequency in the audio ring. */
const heard = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 1200));
    const ring = (phasent.engine as any).audioRing;
    const data = new Float32Array(ring.sab, 64);
    const n = 16384;
    const w = new Int32Array(ring.sab)[0];
    const x = Array.from({ length: n }, (_, k) => data[(w - n + k) & (ring.capacity - 1)]);
    const rate = phasent.engine.outputRate;
    let best = 0;
    let hz = 0;
    for (let f = 200; f < 3000; f += 4) {
      let re = 0;
      let im = 0;
      for (let k = 0; k < n; k++) {
        const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / n);
        re += x[k] * win * Math.cos((2 * Math.PI * f * k) / rate);
        im += x[k] * win * Math.sin((2 * Math.PI * f * k) / rate);
      }
      const p = re * re + im * im;
      if (p > best) [best, hz] = [p, f];
    }
    return { hz, amp: (4 * Math.sqrt(best)) / n };
  });

test('zooms with buttons, keys and Shift + drag', async ({ page }) => {
  await demo(page);
  const at = () => page.evaluate(() => ({ ...phasent.view(), dial: phasent.settings.dialHz - phasent.centre() }));
  await page.evaluate((hz) => phasent.tune(hz), CENTRE + 25_000);
  const zoom = page.getByRole('group', { name: 'Zoom' });
  const place = (v: { mid: number; span: number; dial: number }) => (v.dial - v.mid) / v.span;
  const before = await at();
  await expect(zoom.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
  await zoom.getByRole('button', { name: 'Zoom in' }).click();
  await zoom.getByRole('button', { name: 'Zoom in' }).click();
  let v = await at();
  expect(v.span).toBeCloseTo(93750 / 4);
  expect(place(v)).toBeCloseTo(place(before));
  await zoom.getByRole('button', { name: 'Zoom out' }).click();
  expect((await at()).span).toBeCloseTo(93750 / 2);
  await zoom.getByRole('button', { name: 'Full' }).click();
  expect(await at()).toEqual(before);
  await page.keyboard.press('+');
  expect((await at()).span).toBeCloseTo(93750 / 1.5);
  await page.keyboard.press('0');
  expect(await at()).toEqual(before);
  for (let k = 0; k < 9; k++) await page.keyboard.press('+');
  await page.keyboard.press('0');

  const box = (await page.locator('.waterfall').boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, box.y + 400);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + 400);
  await page.mouse.move(box.x + box.width * 0.75, box.y + 400);
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'test-results/zoom.png' });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  v = await at();
  expect(v.span).toBeCloseTo(93750 / 4, -2);
  expect(v.mid).toBeCloseTo(93750 / 8, -2);
  expect(v.dial).toBe(before.dial);
});

test('demodulates AM, SAM and FM to the right tone', async ({ page }) => {
  await demo(page);
  for (const [mode, at, tone] of [
    ['am', SIGNALS.am, 600],
    ['sam', SIGNALS.am, 600],
    ['nfm', SIGNALS.nfm, 1000],
  ] as const) {
    await page.evaluate(([m, hz]) => (phasent.setMode(m), phasent.tune(hz)), [mode, CENTRE + at] as const);
    const got = await heard(page);
    expect(Math.abs(got.hz - tone), `${mode}: ${JSON.stringify(got)}`).toBeLessThan(PITCH_TOLERANCE);
    expect(got.amp).toBeGreaterThan(0.01);
  }
  await page.evaluate((hz) => (phasent.setMode('usb'), phasent.tune(hz)), CENTRE + SIGNALS.am - 1500);
  expect(Math.abs((await heard(page)).hz - 1500)).toBeLessThan(PITCH_TOLERANCE);
  await expect(page.locator('.smeter')).toContainText('S9');
});

test('tunes with mouse, wheel and keyboard', async ({ page }) => {
  await demo(page);
  const dial = () => page.evaluate(() => phasent.settings.dialHz);
  const box = (await page.locator('.waterfall').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + 400);
  expect(Math.abs((await dial()) - CENTRE)).toBeLessThanOrEqual(100);
  const before = await dial();
  await page.keyboard.press('ArrowRight');
  expect(await dial()).toBe(before + 100);
  await page.locator('.dial b').nth(4).hover();
  await page.mouse.wheel(0, -100);
  expect(await dial()).toBe(before + 1100);

  // Direct entry, limited to the band because the demo cannot be retuned.
  await page.locator('.dial').focus();
  await page.keyboard.type('14090');
  await page.keyboard.press('Enter');
  expect(await dial()).toBe(14_090_000);

  // Drag the upper filter edge.
  await page.evaluate(() => phasent.setView(-10_000, 10_000));
  const px = box.width / 10_000;
  const edge = box.x + box.width / 2 + 2800 * px;
  await page.mouse.move(edge, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(edge - 500 * px, box.y + 60, { steps: 5 });
  await page.mouse.up();
  expect(Math.abs((await page.evaluate(() => phasent.filter().hi)) - 2300)).toBeLessThanOrEqual(20);
  expect(await dial()).toBe(14_090_000);
});

test('keeps settings and moves them between browsers as a file', async ({ page }, info) => {
  await page.getByRole('radio', { name: 'CW' }).click();
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('Night red');
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.getByRole('radio', { name: 'CW' })).toHaveAttribute('aria-checked', 'true');

  await page.getByText('Settings file').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  const path = info.outputPath('settings.json');
  await download.saveAs(path);
  await page.evaluate(() => (phasent.setMode('am'), phasent.setSettings('theme', 'light')));
  await page.getByTestId('settings-file').setInputFiles(path);
  await expect(page.getByText('Settings imported.')).toBeVisible();
  expect(await page.evaluate(() => [phasent.settings.mode, phasent.settings.theme])).toEqual(['cw', 'night']);

  const bad = JSON.parse(readFileSync(path, 'utf8'));
  bad.settings = { ...DEFAULTS, fftSize: 7 };
  writeFileSync(path, JSON.stringify(bad));
  await page.getByTestId('settings-file').setInputFiles(path);
  await expect(page.getByText('Nothing was changed. These settings have invalid values: fftSize.')).toBeVisible();
  expect(await page.evaluate(() => phasent.settings.mode)).toBe('cw');
});

test('plays a recording at its centre frequency', async ({ page }) => {
  const rate = 48000;
  const wav = Buffer.alloc(44 + rate * 4);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + rate * 4, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(rate * 4, 40);
  for (let k = 0; k < rate; k++) {
    const p = (2 * Math.PI * 6000 * k) / rate;
    wav.writeInt16LE(Math.round(3000 * Math.cos(p)), 44 + 4 * k);
    wav.writeInt16LE(Math.round(3000 * Math.sin(p)), 46 + 4 * k);
  }
  await page.getByTestId('iq-file').setInputFiles({ name: 'test_7050000Hz.wav', mimeType: 'audio/wav', buffer: wav });
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.evaluate(() => phasent.tune(7_050_000 + 5000));
  const got = await heard(page);
  expect(Math.abs(got.hz - 1000)).toBeLessThan(PITCH_TOLERANCE);
});

/** Records into the browser's private storage instead of a folder dialog. */
const useTestFolder = (page: Page) =>
  page.evaluate(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('rec', { create: true });
  });

const recordings = (page: Page) =>
  page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('rec');
    const out: { name: string; size: number; head: number[] }[] = [];
    for await (const h of (dir as any).values()) {
      const f: File = await h.getFile();
      out.push({ name: f.name, size: f.size, head: [...new Uint8Array(await f.slice(0, 44).arrayBuffer())] });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  });

test('records I/Q that plays back with the same signals', async ({ page }) => {
  await demo(page);
  await useTestFolder(page);
  await page.getByText('Record', { exact: true }).click();
  await page.getByRole('button', { name: 'Record I/Q' }).click();
  await page.waitForTimeout(3000);
  await expect(page.getByTestId('recording')).toContainText('00:0');
  // Stopping the source must also finish the file.
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText(/^Saved phasent_/)).toBeVisible();
  const [file] = await recordings(page);
  expect(file.name).toMatch(/^phasent_\d{8}_\d{6}Z_14100000Hz_IQ\.wav$/);
  const seconds = (file.size - 216) / 4 / 93750;
  expect(seconds).toBeGreaterThan(2.5);
  expect(seconds).toBeLessThan(4);

  await page.evaluate(async (name) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('rec');
    // A name without the frequency: it must come from inside the file.
    await phasent.openFile(new File([await (await dir.getFileHandle(name)).getFile()], 'x.wav'));
    phasent.setMode('am');
    phasent.tune(14_125_000);
  }, file.name);
  expect(await page.evaluate(() => phasent.centre())).toBe(CENTRE);
  const got = await heard(page);
  expect(Math.abs(got.hz - 600)).toBeLessThan(PITCH_TOLERANCE);
});

test('records audio as mono WAV and never overwrites', async ({ page }) => {
  await demo(page);
  await useTestFolder(page);
  for (let k = 0; k < 2; k++) {
    await page.evaluate(() => phasent.record('audio'));
    await page.waitForTimeout(700);
    await page.evaluate(() => phasent.stopRecording());
  }
  const files = await recordings(page);
  expect(files.length).toBe(2);
  expect(files[0].head[22]).toBe(1);
  for (const f of files) expect(f.size).toBeGreaterThan(20_000);
});

test('noise controls change what is heard', async ({ page }) => {
  await demo(page);
  const loudness = (reductionDb: number, notch: boolean, hz: number) =>
    page.evaluate(
      async ([db, n, f]) => {
        phasent.setSettings({ reductionDb: db as number, notch: n as boolean, agc: 'off', manualGainDb: 40 });
        phasent.setMode('usb');
        phasent.tune(f as number);
        await new Promise((r) => setTimeout(r, 2500));
        const ring = (phasent.engine as any).audioRing;
        const d = new Float32Array(ring.sab, 64);
        const w = new Int32Array(ring.sab)[0];
        let s = 0;
        for (let k = 1; k <= 24000; k++) s += d[(w - k) & (ring.capacity - 1)] ** 2;
        return 10 * Math.log10(s / 24000);
      },
      [reductionDb, notch, hz] as const,
    );
  const empty = CENTRE + 2000;
  expect(await loudness(20, false, empty)).toBeLessThan((await loudness(0, false, empty)) - 12);
  // The AM carrier, heard in USB, is a steady whistle.
  const whistle = CENTRE + SIGNALS.am - 1500;
  expect(await loudness(0, true, whistle)).toBeLessThan((await loudness(0, false, whistle)) - 15);
});

test('bookmarks are saved, shown and recalled', async ({ page }) => {
  await demo(page);
  await page.evaluate((hz) => (phasent.setMode('cw'), phasent.tune(hz)), CENTRE + SIGNALS.cw);
  await page.getByText('Bookmarks', { exact: true }).click();
  await page.getByLabel('Name of the new bookmark').fill('Beacon');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await page.evaluate((hz) => (phasent.setMode('usb'), phasent.tune(hz)), CENTRE + 5000);
  const state = () => page.evaluate(() => [phasent.settings.mode, phasent.settings.dialHz]);

  // Click the label in the spectrum.
  const box = (await page.locator('.waterfall').boundingBox())!;
  await page.mouse.click(box.x + (0.5 + SIGNALS.cw / 93750) * box.width + 10, box.y + 12);
  expect(await state()).toEqual(['cw', CENTRE + SIGNALS.cw]);

  await page.getByRole('button', { name: 'Rename Beacon' }).click();
  await page.getByLabel('Bookmark name').fill('CW beacon');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.getByText('CW beacon')).toBeVisible();
  await page.getByRole('button', { name: 'Delete CW beacon' }).click();
  await expect(page.getByText('CW beacon')).toHaveCount(0);
});

test('custom themes can be made, shared and deleted', async ({ page }, info) => {
  await page.getByRole('button', { name: 'Customise' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Forest');
  await page.keyboard.press('Tab');
  await page.getByLabel('Text', { exact: true }).fill('#112211');
  await expect(page.getByText(/^Hard to read: Text on panels/)).toBeVisible();
  await page.getByLabel('Text', { exact: true }).fill('#ccffcc');
  await expect(page.getByText(/^Hard to read/)).toHaveCount(0);
  await page.getByLabel('Waterfall colour 1', { exact: true }).fill('#002200');
  await page.getByRole('button', { name: 'Add a colour at the strong end' }).click();
  expect(await page.evaluate(() => getComputedStyle(document.body).color)).toBe('rgb(204, 255, 204)');

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.section', { hasText: 'Style of controls' }).getByRole('button', { name: 'Download' }).click()]);
  expect(download.suggestedFilename()).toBe('Forest.theme.json');
  const path = info.outputPath('t.json');
  await download.saveAs(path);
  await page.waitForTimeout(500);
  await page.reload();
  expect(await page.evaluate(() => phasent.theme().name)).toBe('Forest');
  await page.getByRole('button', { name: 'Delete this theme' }).click();
  expect(await page.evaluate(() => [phasent.settings.theme, Object.keys(phasent.settings.customThemes).length])).toEqual(['phasent', 0]);
  await page.getByTestId('theme-file').setInputFiles(path);
  await expect.poll(() => page.evaluate(() => phasent.theme().gradient[0])).toBe('#002200');
});

test('the status row reports losses for a while, then calms down', async ({ page }) => {
  const status = page.getByRole('contentinfo', { name: 'Status' });
  await expect(status).toHaveText(/IQ\s*Not connected\s*CTRL\s*Not connected\s*Shortcuts$/);
  await demo(page);
  await expect(status).toHaveText(/IQ\s*Demo/);
  await expect(status).toHaveText(/DSP load\s*\d+ %/);
  await page.waitForTimeout(2000);
  await page.evaluate((k) => (phasent.engine.stats[k] += 1234), Stat.SourceGaps);
  const lost = status.locator('[data-state]', { hasText: 'Lost samples' });
  await expect(lost).toHaveText(/1,234/);
  await expect(lost).toHaveAttribute('data-state', 'warn');
  await expect(lost).toHaveAttribute('data-state', 'off', { timeout: 12_000 });
});

// DejaVu Sans is the widest usual system font, for example on Ubuntu servers.
for (const font of ['system-ui', "'DejaVu Sans', Verdana"]) test(`the top row shows name and version without wrapping in ${font}`, async ({ page }) => {
  await page.evaluate((f) => document.documentElement.style.setProperty('--sans', f), font);
  const title = page.locator('.title');
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  await expect(title).toHaveText(`Phasent web-browser SDR v${version}`);
  const height = async () => (await page.locator('.bar').boundingBox())!.height;
  const before = await height();
  await demo(page);
  expect(await height()).toBe(before);
  expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

for (const name of ['Retro terminal', 'Retro color', 'Retro black']) test(`${name} uses the retro font and fits like the others`, async ({ page }) => {
  await page.getByRole('combobox', { name: 'Theme' }).selectOption(name);
  await demo(page);
  await page.evaluate((hz) => {
    phasent.setMode('cw');
    phasent.tune(hz);
    phasent.addBookmark('Beacon');
    phasent.setSettings({ agc: 'off', notch: true, autoRange: false, rangeMin: -115, rangeMax: -50 });
  }, CENTRE + SIGNALS.cw);
  expect(await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replaceAll('"', '')))).toEqual(['Phasent Retro']);
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `test-results/${name}.png` });
  for (const sel of ['.left', '.right']) expect(await page.locator(sel).evaluate((el) => el.scrollHeight - el.clientHeight), sel).toBe(0);
  expect((await page.locator('.bar').boundingBox())!.height).toBeLessThan(50);
  expect(await page.locator('.title').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  // The arrow of a drop-down takes about 20 px.
  const clipped = await page.evaluate(() => [...document.querySelectorAll('select')].filter((s) => {
    const c = document.createElement('canvas').getContext('2d')!;
    const style = getComputedStyle(s);
    c.font = `${style.fontSize} ${style.fontFamily}`;
    return c.measureText(s.selectedOptions[0].text).width + parseFloat(style.paddingLeft) * 2 + 20 > s.clientWidth;
  }).map((s) => s.selectedOptions[0].text));
  expect(clipped).toEqual([]);

  await page.getByRole('button', { name: 'Customise' }).click();
  await page.getByRole('combobox', { name: 'Font' }).selectOption('Normal');
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain('system-ui');
});

test('both panels fit without scrolling, collapse separately and are remembered', async ({ page }) => {
  const left = page.getByRole('complementary', { name: 'Receiver settings' });
  const right = page.getByRole('complementary', { name: 'View settings' });
  const width = async () => (await page.locator('main').boundingBox())!.width;
  for (const panel of [left, right]) expect(await panel.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  // The most the open sections can show: CW pitch, manual gain and manual levels.
  await page.evaluate(() => {
    phasent.setMode('cw');
    phasent.setSettings({ agc: 'off', notch: true, autoRange: false });
  });
  await expect(left.getByText('Pitch')).toBeVisible();
  for (const panel of [left, right]) expect(await panel.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);

  expect(await width()).toBe(1400 - 560);
  await page.getByRole('button', { name: 'Receiver', exact: true }).click();
  await expect(left).toHaveCount(0);
  await expect(right).toBeVisible();
  expect(await width()).toBe(1400 - 280);
  await right.getByText('Diagnostics', { exact: true }).click();
  await right.getByText('Display', { exact: true }).click();
  await page.waitForTimeout(500);
  await page.reload();
  await expect(right).toBeVisible();
  await expect(left).toHaveCount(0);
  await expect(right.getByText('Start a source to see measurements.')).toBeVisible();
  await expect(right.getByText('FFT size')).toBeHidden();

  await page.keyboard.press('p');
  await expect(right).toHaveCount(0);
  expect(await width()).toBe(1400);
  await page.keyboard.press('p');
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  await page.keyboard.press('v');
  await expect(right).toHaveCount(0);
});

test('decodes Morse to text above the status row', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await demo(page);
  const cw = page.getByRole('region', { name: 'Decoded Morse' });
  await expect(cw).toHaveCount(0);
  await page.evaluate((hz) => {
    phasent.setMode('cw');
    phasent.tune(hz);
  }, CENTRE + SIGNALS.cw + 30);
  await expect(cw).toContainText('Listening for Morse');
  await expect(cw).toContainText('CQ CQ DE PHASENT', { timeout: 20_000 });
  await expect(cw).toContainText('20 WPM');
  const [box, status] = [(await cw.boundingBox())!, (await page.getByRole('contentinfo').boundingBox())!];
  expect(box.y + box.height).toBe(status.y);
  await page.screenshot({ path: 'test-results/cw.png' });

  await cw.getByRole('button', { name: 'Copy' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('CQ CQ DE PHASENT');
  await cw.getByRole('button', { name: 'Clear' }).click();
  await expect(cw).not.toContainText('PHASENT');

  await page.getByLabel('Decode Morse').uncheck();
  await expect(cw).toHaveCount(0);
});

test('filter widths are one click or key away', async ({ page }) => {
  const group = page.getByRole('group', { name: 'Filter width' });
  const filter = () => page.evaluate(() => ({ ...phasent.filter() }));
  await expect(group.getByRole('button', { name: '2.6k' })).toHaveAttribute('aria-pressed', 'true');
  await group.getByRole('button', { name: '1.8k' }).click();
  expect(await filter()).toEqual({ lo: 400, hi: 2200 });
  await page.keyboard.press('f');
  expect(await filter()).toEqual({ lo: 300, hi: 2500 });
  for (let k = 0; k < 3; k++) await page.keyboard.press('f');
  expect(await filter()).toEqual({ lo: 400, hi: 2200 });
  await page.evaluate(() => phasent.setMode('lsb'));
  await group.getByRole('button', { name: '1.8k' }).click();
  expect(await filter()).toEqual({ lo: -2200, hi: -400 });
  await page.evaluate(() => phasent.setMode('cw'));
  await expect(group.getByRole('button', { name: '500' })).toHaveAttribute('aria-pressed', 'true');
});

test('the I/Q balance set by hand is seen in the waterfall', async ({ page }) => {
  await demo(page);
  // The times would cover the place to look at.
  await page.evaluate((hz) => (phasent.setSettings('timeScale', false), phasent.tune(hz)), CENTRE);
  // Where the mirror image of the drifting signal would be, which is empty.
  const mirror = async () => {
    const c = await columns(page);
    const at = (hz: number) => Math.round((hz / 93750 + 0.5) * c.length);
    return Math.max(...c.slice(at(-SIGNALS.drift - 3500), at(-SIGNALS.drift + 1500)));
  };
  const clean = await mirror();
  await page.evaluate(() => phasent.setAutoBalance(false));
  // A good signal needs next to no correction.
  expect(Math.abs(await page.evaluate(() => phasent.settings.balancePhase))).toBeLessThanOrEqual(0.2);
  await page.evaluate(() => phasent.setSettings('balancePhase', 12));
  await page.waitForTimeout(2000);
  expect(await mirror()).toBeGreaterThan(clean + 40);
  await page.evaluate(() => phasent.setSettings('balancePhase', 0));
  await page.waitForTimeout(2000);
  expect(await mirror()).toBeLessThan(clean + 20);
});

test('starts and works without a network, with all licences', async ({ page, context }) => {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r));
  });
  await context.setOffline(true);
  await page.reload();
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await page.evaluate(() => phasent.setSettings('theme', 'retroColor'));
  await demo(page);
  expect(await page.evaluate((k) => phasent.engine.stats[k], Stat.DspLoad)).toBeGreaterThan(0);
  const text = (f: string) => page.evaluate(async (u) => (await fetch(u)).text(), f);
  expect(await text('LICENSE.txt')).toContain('GNU GENERAL PUBLIC LICENSE');
  const notices = await text('THIRD-PARTY-NOTICES.txt');
  for (const name of ['solid-js', 'rustfft', 'transpose', 'VT323', 'Rust standard library']) expect(notices).toContain(name);
  const icons = await page.evaluate(async () => (await (await fetch('manifest.webmanifest')).json()).icons.map((i: { src: string }) => i.src));
  for (const src of icons) expect(await page.evaluate(async (u) => (await fetch(u)).ok, src)).toBe(true);
  await context.setOffline(false);
});

test('panels and spectrum are resized by dragging, snap closed and are remembered', async ({ page }) => {
  await demo(page);
  const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + dy / 2);
    await page.mouse.move(x + dx, y + dy);
    await page.mouse.up();
  };
  const trace = () => page.evaluate(() => phasent.traceHeight());

  await drag(283, 400, 100, 0);
  expect((await box('.left')).width).toBe(380);
  await drag(1117, 400, 1000, 0); // Past the window edge.
  await expect(page.locator('.right')).toHaveCount(0);
  await drag(1397, 400, -330, 0);
  expect((await box('.right')).width).toBe(330);
  await drag(1067, 400, -900, 0); // Not more than 40 % of the window.
  expect((await box('.right')).width).toBe(560);
  expect((await box('main')).width).toBe(1400 - 380 - 560);

  // The spectrum: the border moves with the pointer and does not tune.
  const top = (await box('.plot')).y;
  // Half each at first, also after a change of the window's height.
  const half = async () => Math.round(((await box('.plot')).height - 38) / 2);
  const start = await half();
  expect(await trace()).toBe(start);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await expect.poll(trace).toBe(start + 100);
  await page.setViewportSize({ width: 1400, height: 800 });
  await expect.poll(trace).toBe(start);
  const dial = await page.evaluate(() => phasent.settings.dialHz);
  await drag(600, top + start + 2, 0, -70);
  expect(await trace()).toBe(start - 70);
  await page.screenshot({ path: 'test-results/resized.png' });
  await drag(600, top + start - 70, 0, 75 - start);
  expect(await trace()).toBe(0);
  await drag(600, top + 1, 0, 200);
  expect(await trace()).toBe(200);
  await drag(600, top + 200, 0, 2000);
  expect(await trace()).toBe(Math.floor((await box('.plot')).height - 38 - 100));
  const dragged = await trace();
  await page.setViewportSize({ width: 1400, height: 600 });
  await expect.poll(trace).toBeLessThan(dragged - 100);
  expect(await trace()).toBeLessThanOrEqual((await box('.plot')).height - 138);
  await page.setViewportSize({ width: 1400, height: 800 });
  await expect.poll(trace).toBe(dragged);
  await page.mouse.dblclick(600, top + (await trace()));
  expect(await trace()).toBe(start);
  expect(await page.evaluate(() => phasent.settings.dialHz)).toBe(dial);

  // With the keyboard, and without tuning.
  await page.getByRole('separator', { name: 'Width of the receiver panel' }).focus();
  await page.keyboard.press('ArrowLeft');
  expect((await box('.left')).width).toBe(360);
  expect(await page.evaluate(() => phasent.settings.dialHz)).toBe(dial);

  await page.waitForTimeout(500);
  await page.reload();
  expect((await box('.left')).width).toBe(360);
  await page.locator('.right-edge').dblclick();
  expect((await box('.right')).width).toBe(280);
});

test('screenshots', async ({ page }) => {
  await page.screenshot({ path: 'test-results/start.png' });
  await demo(page);
  await page.evaluate((c) => {
    for (const [name, hz, mode] of [['Beacon', c - 12000, 'cw'], ['Net', c + 10000, 'usb'], ['Broadcast', c + 25000, 'am'], ['Repeater', c - 30000, 'nfm'], ['Second net', c + 11000, 'usb']] as const) {
      phasent.setMode(mode);
      phasent.tune(hz);
      phasent.addBookmark(name);
    }
    phasent.addTheme(phasent.theme());
  }, CENTRE);
  await page.getByText('Bookmarks', { exact: true }).first().click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'test-results/demo.png' });
  await page.keyboard.press('r');
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test-results/one-panel.png' });
  await page.keyboard.press('v');
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test-results/no-panels.png' });
  await page.keyboard.press('p');
  await page.evaluate(() => {
    phasent.setSettings({ theme: 'light', peakHold: true });
    phasent.setView(-12_000, 12_000);
  });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: 'test-results/light.png' });
  for (const theme of ['contrastOrange', 'contrastGreen']) {
    await page.evaluate((t) => phasent.setSettings('theme', t), theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `test-results/${theme}.png` });
  }
});

test('mode tooltips, panel arrows and the list of shortcuts', async ({ page }) => {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Phasent web-browser SDR by OH3HZB\s*Version \d+\.\d+\.\d+/);
  const sam = page.getByRole('radio', { name: 'SAM', exact: true });
  const tip = sam.locator('.tip');
  await expect(tip).toBeHidden();
  await sam.hover();
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(/Synchronous AM\s*5\s*AM with less distortion/);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'test-results/tooltip.png' });

  const receiver = page.getByRole('button', { name: 'Receiver', exact: true });
  const view = page.getByRole('button', { name: 'View', exact: true });
  await expect(receiver).toHaveText('« Receiver');
  await expect(view).toHaveText('View »');
  await page.keyboard.press('p');
  await expect(receiver).toHaveText('Receiver »');
  await expect(view).toHaveText('« View');

  await page.keyboard.press('?');
  const list = page.getByRole('dialog', { name: 'Shortcuts' });
  await expect(list).toBeVisible();
  await page.screenshot({ path: 'test-results/shortcuts.png' });
  await page.keyboard.press('r'); // Not while the list is open.
  await expect(receiver).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await page.getByRole('button', { name: 'Shortcuts' }).click();
  await list.getByRole('button', { name: 'Close' }).click();
  await expect(list).toBeHidden();

  await demo(page);
  await expect(page).toHaveTitle('14.110.000 USB – Phasent web-browser SDR');
});
