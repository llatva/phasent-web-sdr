import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { DEFAULTS } from '../src/settings/settings';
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
    const { data } = c.getImageData(0, 190, bmp.width, h);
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

test('demodulates AM, SAM and FM to the right tone', async ({ page }) => {
  await demo(page);
  for (const [mode, at, tone] of [
    ['am', SIGNALS.am, 600],
    ['sam', SIGNALS.am, 600],
    ['nfm', SIGNALS.nfm, 1000],
  ] as const) {
    await page.evaluate(([m, hz]) => (phasent.setMode(m), phasent.tune(hz)), [mode, CENTRE + at] as const);
    const got = await heard(page);
    expect(Math.abs(got.hz - tone), `${mode}: ${JSON.stringify(got)}`).toBeLessThan(8);
    expect(got.amp).toBeGreaterThan(0.01);
  }
  await page.evaluate((hz) => (phasent.setMode('usb'), phasent.tune(hz)), CENTRE + SIGNALS.am - 1500);
  expect(Math.abs((await heard(page)).hz - 1500)).toBeLessThan(8);
  await expect(page.locator('.smeter')).toContainText('S9');
});

test('runs without losing samples or audio', async ({ page }) => {
  await demo(page);
  await page.getByText('Diagnostics').click();
  await page.evaluate(() => (phasent.engine.stats[5] = 0)); // start-up is not counted
  await page.waitForTimeout(8000);
  const d = page.getByTestId('diagnostics');
  const text = await d.innerText();
  console.log(text.replace(/\n+/g, ' | '));
  const v = await page.evaluate(() => [...phasent.engine.stats]);
  expect(v[5], 'audio dropouts').toBe(0);
  expect(v[6], 'lost frames').toBe(0);
  expect(v[4]).toBeGreaterThan(20);
  expect(v[4]).toBeLessThan(120);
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
  await page.getByLabel('Theme').selectOption('Night red');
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
  expect(Math.abs(got.hz - 1000)).toBeLessThan(8);
});

test('screenshots', async ({ page }) => {
  await page.screenshot({ path: 'test-results/start.png' });
  await demo(page);
  await page.waitForTimeout(6000);
  await page.screenshot({ path: 'test-results/demo.png' });
  await page.evaluate(() => {
    phasent.setSettings({ theme: 'light', peakHold: true });
    phasent.setView(-12_000, 12_000);
  });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: 'test-results/light.png' });
});
