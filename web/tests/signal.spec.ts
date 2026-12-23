/** Filter design, and the constellation, phasor and eye views of the filtered signal. */
import { expect, test, type Page } from '@playwright/test';
import { Stat, type Mode } from '../src/shared/types';
import { DIGITAL, GENERATOR_CENTRE as CENTRE, SIGNALS } from '../src/sources/generator';
import type { Settings } from '../src/settings/settings';

declare const phasent: import('../src/app').App;

let problems: string[];
test.beforeEach(async ({ page }) => {
  problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo signals' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
});
test.afterEach(() => expect(problems).toEqual([]));

/** Tunes so that the passband of this mode has `hz` in its middle. */
const listen = (page: Page, mode: Mode, width: number, hz: number, set: Partial<Settings>) =>
  page.evaluate(([mode, width, hz, set]) => {
    phasent.setMode(mode);
    const mid = mode === 'usb' ? 1500 : 0;
    phasent.setSettings('filters', mode, { lo: mid - width / 2, hi: mid + width / 2 });
    phasent.tune(hz - mid);
    phasent.setSettings({ scopeOpen: true, ...set });
  }, [mode, width, hz, set] as const);
const stat = (page: Page, k: number) => page.evaluate((k) => phasent.engine.stats[k], k);

test('the filter is designed to the chosen specification', async ({ page }) => {
  await page.getByText('Filter design', { exact: true }).click();
  const info = page.getByTestId('filter-info');
  await expect(info).toHaveText('511 taps, 22 ms delay');
  await expect(page.getByRole('img', { name: /Frequency response/ })).toBeVisible();
  const transition = page.getByRole('textbox', { name: 'Transition (Hz)' });
  await transition.fill('100');
  await transition.press('Enter');
  await expect(info).toHaveText('589 taps, 25 ms delay');
  await page.getByRole('slider', { name: 'Stopband' }).fill('40');
  await expect(info).toHaveText('263 taps, 11 ms delay');
  await page.getByRole('combobox', { name: 'Window' }).selectOption({ label: 'Hann, −44 dB' });
  await expect(page.getByRole('slider', { name: 'Stopband' })).toHaveCount(0);
  await expect(info).toHaveText('365 taps, 16 ms delay');
  await page.screenshot({ path: 'test-results/filter.png' });
  await transition.fill('');
  await transition.press('Enter');
  await expect(info).toHaveText('511 taps, 22 ms delay');
  await transition.fill('1');
  await transition.press('Enter');
  await expect(transition).toHaveValue('10');
});

test('the window decides how much of a strong neighbour is heard', async ({ page }) => {
  // The AM carrier is 3 kHz below the passband.
  await listen(page, 'usb', 2000, CENTRE + SIGNALS.am + 4000, { scopeOpen: false, filterWindow: 'blackman', filterTransition: 1000 });
  await page.waitForTimeout(3000);
  const good = await stat(page, Stat.LevelDbfs);
  await page.evaluate(() => phasent.setSettings('filterWindow', 'rectangular'));
  await page.waitForTimeout(3000);
  expect(await stat(page, Stat.LevelDbfs)).toBeGreaterThan(good + 8);
});

test('constellation, phasor and eye of the digital demo signals', async ({ page }) => {
  await page.getByRole('button', { name: 'Signal view' }).click();
  const view = page.getByRole('region', { name: 'Signal view' });
  const info = view.getByTestId('scope-info');
  await listen(page, 'usb', 1600, CENTRE + SIGNALS.qpsk + 6, { scopeBaud: DIGITAL.qpsk, scopeCarrier: 4 });
  await expect(info).toHaveText(/Locked, −[56]\.\d Hz/, { timeout: 10_000 });
  await expect.poll(() => stat(page, Stat.ScopeLock)).toBeGreaterThan(0.95);
  await page.waitForTimeout(1500);
  // Four clusters on the diagonals, and nothing on the axes.
  const share = await view.locator('canvas').evaluate((el: HTMLCanvasElement) => {
    const { width: w, height: h } = el;
    const unit = ((Math.min(w, h) / 2 - 14 * devicePixelRatio) / 1.8) * Math.SQRT1_2;
    const { data } = el.getContext('2d')!.getImageData(0, 0, w, h);
    let [near, all] = [0, 0];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const [r, g, b, a] = data.subarray(4 * (y * w + x));
        if (a < 60 || b < 150 || b - r < 80 || g < 60) continue; // Not the accent colour.
        all++;
        const [dx, dy] = [Math.abs(x - w / 2) / unit, Math.abs(y - h / 2) / unit];
        if (Math.hypot(dx - 1.15, dy - 1.15) < 0.45) near++;
      }
    return all > 100 ? near / all : 0;
  });
  expect(share).toBeGreaterThan(0.95);
  await page.screenshot({ path: 'test-results/scope-constellation.png' });
  await view.getByRole('button', { name: 'Phasor' }).click();
  await expect(info).toHaveText(/∠ −?-?\d+° · Locked/);
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test-results/scope-phasor.png' });
  await view.getByRole('button', { name: 'Eye' }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test-results/scope-eye.png' });

  // Too narrow a filter is pointed out.
  await listen(page, 'cw', 300, CENTRE + SIGNALS.qpsk, {});
  await expect(view.getByText('narrower than the signal')).toBeVisible();

  await listen(page, 'cw', 100, CENTRE + SIGNALS.bpsk + 1, { scopeBaud: DIGITAL.bpsk, scopeCarrier: 2 });
  await expect(info).toHaveText(/Locked, −(0\.[89]|1\.[0-2]) Hz/, { timeout: 15_000 });

  await listen(page, 'cw', 400, CENTRE + SIGNALS.fsk, { scopeBaud: DIGITAL.fsk });
  await view.getByRole('combobox', { name: 'Signal' }).selectOption({ label: 'Frequency (FSK)' });
  await expect(view.getByRole('combobox', { name: 'Carrier recovery' })).toHaveCount(0);
  await page.waitForTimeout(3500);
  await page.screenshot({ path: 'test-results/scope-fsk.png' });

  await page.keyboard.press('s');
  await expect(view).toHaveCount(0);
});

test('settings changed while the receiver starts are not lost', async ({ page }) => {
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.evaluate(async ([hz, baud]) => {
    phasent.setSettings({ scopeOpen: false, scopeBaud: baud, scopeCarrier: 4 });
    // At once, while the audio output is still opening.
    const started = phasent.demo();
    phasent.tune(hz);
    phasent.setSettings('scopeOpen', true);
    await started;
  }, [CENTRE + SIGNALS.qpsk - 1500, DIGITAL.qpsk] as const);
  await expect(page.getByTestId('scope-info')).toHaveText(/Locked/, { timeout: 8000 });
});

test('noise does not count as a lock', async ({ page }) => {
  await listen(page, 'cw', 500, CENTRE - 40_000, { scopeBaud: 125, scopeCarrier: 4 });
  await page.waitForTimeout(3000);
  await expect(page.getByTestId('scope-info')).toHaveText(/No lock/);
});

test('fits on a phone', async ({ page }) => {
  for (const [width, height] of [[390, 844], [320, 568], [740, 360]]) {
    await page.setViewportSize({ width, height });
    await listen(page, 'usb', 1600, CENTRE + SIGNALS.qpsk, { scopeBaud: DIGITAL.qpsk, scopeCarrier: 4 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `test-results/scope-${width}.png` });
    const outside = await page.evaluate(() => [...document.querySelectorAll('main button, main input, main select, main canvas')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.left < -0.5 || r.right > innerWidth + 0.5;
    }).length);
    expect(outside, `${width}`).toBe(0);
  }
});
