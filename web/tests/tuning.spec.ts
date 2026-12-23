/** Finding signals: snapping, zero beat, measuring; notches, the time scale, one-sided SAM and digital text. */
import { expect, test, type Page } from '@playwright/test';
import { Stat, type Mode } from '../src/shared/types';
import { DIGITAL_TEXT, GENERATOR_CENTRE as CENTRE, SIGNALS } from '../src/sources/generator';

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

const dial = (page: Page) => page.evaluate(() => phasent.settings.dialHz);
const use = (page: Page, mode: Mode, hz: number) => page.evaluate(([m, hz]) => (phasent.setMode(m), phasent.tune(hz)), [mode, hz] as const);
/** Position on the plot of a frequency relative to the centre. */
const place = async (page: Page, hz: number, y = 420) => {
  const box = (await page.locator('.waterfall').boundingBox())!;
  const v = await page.evaluate(() => phasent.view());
  return [box.x + ((hz - v.mid) / v.span + 0.5) * box.width, box.y + y] as const;
};
const level = (page: Page) => page.evaluate((k) => phasent.engine.stats[k], Stat.LevelDbfs);

test('a click snaps to the signal, and Z does the same for the one in the passband', async ({ page }) => {
  await page.waitForTimeout(1500);
  for (const [mode, signal] of [['cw', 'cw'], ['am', 'am'], ['sam', 'am'], ['data', 'fsk']] as const) {
    await use(page, mode, CENTRE + 5000);
    if (mode === 'data') await page.evaluate(() => phasent.setDecoder('rtty45'));
    const [x, y] = await place(page, SIGNALS[signal] + 500);
    await page.mouse.click(x, y);
    await expect.poll(async () => Math.abs((await dial(page)) - CENTRE - SIGNALS[signal]), { message: mode }).toBeLessThan(mode === 'data' ? 12 : 3);
  }
  // Nothing there, or no carrier to go to: the nearest step.
  await use(page, 'cw', CENTRE);
  await page.mouse.click(...(await place(page, -40_000)));
  await expect.poll(() => dial(page)).toBeLessThan(CENTRE - 39_000);
  expect((await dial(page)) % 100).toBe(0);
  await use(page, 'usb', CENTRE);
  await page.mouse.click(...(await place(page, SIGNALS.am + 300)));
  await expect.poll(() => dial(page)).toBeGreaterThan(CENTRE + 24_000);
  expect((await dial(page)) % 100).toBe(0);
  await page.evaluate(() => phasent.setSettings('snap', false));
  await use(page, 'am', CENTRE);
  await page.mouse.click(...(await place(page, SIGNALS.am + 500)));
  await expect.poll(() => dial(page)).toBeGreaterThan(CENTRE + 25_200);

  await use(page, 'cw', CENTRE + SIGNALS.cw - 143);
  await page.keyboard.press('z');
  await expect.poll(async () => Math.abs((await dial(page)) - CENTRE - SIGNALS.cw)).toBeLessThan(2);
  await use(page, 'cw', CENTRE - 40_000);
  await page.getByRole('button', { name: 'Zero beat' }).click();
  await expect(page.getByText('There is no clear signal in the passband.')).toBeVisible();
  expect(await dial(page)).toBe(CENTRE - 40_000);
});

test('measures the signal at the pointer', async ({ page }) => {
  await page.waitForTimeout(1500);
  await use(page, 'am', CENTRE);
  const found = await page.evaluate((hz) => phasent.findSignal(hz, 200), CENTRE + SIGNALS.am + 50);
  // An AM carrier of -34 dBFS with sidebands 600 Hz away.
  expect(Math.abs(found!.hz - CENTRE - SIGNALS.am)).toBeLessThan(0.5);
  expect(found!.level).toBeGreaterThan(-35);
  expect(found!.level).toBeLessThan(-32);
  expect(found!.hi - found!.lo).toBeGreaterThan(1150);
  expect(found!.hi - found!.lo).toBeLessThan(1300);
  // The generator's noise is 3e-4 rms per channel: -83 dBFS in 2.5 kHz. Dropouts on a busy computer add some.
  expect(found!.snr).toBeGreaterThan(44);
  expect(found!.snr).toBeLessThan(51);
  await page.mouse.move(...(await place(page, SIGNALS.am + 60)));
  await page.waitForTimeout(900);
  await page.screenshot({ path: 'test-results/measure.png' });
  expect(await page.evaluate(() => phasent.pointer())).toBeCloseTo(CENTRE + SIGNALS.am + 60, -3);
});

test('a notch by hand removes a whistle, can be moved and removed', async ({ page }) => {
  // The AM carrier is a whistle at 1500 Hz here.
  await use(page, 'usb', CENTRE + SIGNALS.am - 1500);
  await page.waitForTimeout(1500);
  const before = await level(page);
  await page.getByRole('button', { name: 'Add notch' }).click();
  await page.mouse.click(...(await place(page, SIGNALS.am + 200)));
  const item = page.getByRole('group', { name: /^Notch at 14\.125\.000/ });
  await expect(item).toBeVisible();
  expect(await dial(page), 'does not tune').toBe(CENTRE + SIGNALS.am - 1500);
  // The sidebands stay: they are 10 dB weaker and more.
  await expect.poll(() => level(page)).toBeLessThan(before - 7);
  await page.screenshot({ path: 'test-results/notch.png' });
  await item.getByRole('combobox', { name: 'Width' }).selectOption('200 Hz');
  expect(await page.evaluate(() => phasent.settings.notches[0].width)).toBe(200);

  await page.evaluate((mid) => phasent.setView(mid, 8000), SIGNALS.am);
  await page.mouse.move(...(await place(page, SIGNALS.am)));
  await page.mouse.down();
  await page.mouse.move(...(await place(page, SIGNALS.am + 500)));
  await page.mouse.move(...(await place(page, SIGNALS.am + 1000)));
  await page.mouse.up();
  expect(await page.evaluate(() => phasent.settings.notches[0].hz)).toBeCloseTo(CENTRE + SIGNALS.am + 1000, -2);
  await expect.poll(() => level(page)).toBeGreaterThan(before - 2);

  await page.keyboard.press('n');
  await expect(page.getByRole('group', { name: /^Notch at/ })).toHaveCount(0);
  await page.keyboard.down('Alt');
  await page.mouse.click(...(await place(page, SIGNALS.am + 20)));
  await page.keyboard.up('Alt');
  await expect(item).toBeVisible();
  await item.getByRole('button', { name: 'Remove notch' }).click();
  await expect(item).toHaveCount(0);
});

test('the time scale follows the clock', async ({ page }) => {
  await page.waitForTimeout(3500);
  const [time, now] = await page.evaluate((k) => [phasent.engine.timeline.at(phasent.engine.stats[k]), Date.now()], Stat.Rows);
  expect(Math.abs(time! - now)).toBeLessThan(400);
  /** Opaque pixels of the canvas with the times. */
  const ink = () => page.locator('.waterfall canvas').nth(1).evaluate((el: HTMLCanvasElement) => {
    const { data } = el.getContext('2d')!.getImageData(0, 0, el.width, el.height);
    let n = 0;
    for (let k = 3; k < data.length; k += 4) n += +(data[k] > 0);
    return n;
  });
  await expect.poll(ink, { timeout: 15_000 }).toBeGreaterThan(500);
  await page.keyboard.press('d');
  await page.waitForTimeout(3000);
  // A busy computer draws fewer rows per second, and then has labels further apart in time.
  await expect.poll(ink, { timeout: 15_000 }).toBeGreaterThan(300);
  await page.screenshot({ path: 'test-results/time3d.png' });
  await page.getByLabel('Time scale').uncheck();
  await expect.poll(ink).toBe(0);
});

test('synchronous AM on one side', async ({ page }) => {
  await use(page, 'sam', CENTRE + SIGNALS.am);
  const side = page.getByRole('group', { name: 'Sideband' });
  const button = (name: string) => side.getByRole('button', { name, exact: true });
  await expect(button('Both')).toHaveAttribute('aria-pressed', 'true');
  await button('Upper').click();
  const filter = () => page.evaluate(() => ({ ...phasent.filter() }));
  expect(await filter()).toEqual({ lo: -100, hi: 4500 });
  await expect(button('Upper')).toHaveAttribute('aria-pressed', 'true');
  // Bit 1: locked to the carrier.
  await expect.poll(() => page.evaluate((k) => phasent.engine.stats[k] & 2, Stat.Flags)).toBe(2);
  await page.getByRole('group', { name: 'Filter width' }).getByRole('button', { name: '6k' }).click();
  expect(await filter()).toEqual({ lo: -100, hi: 3000 });
  await button('Lower').click();
  expect(await filter()).toEqual({ lo: -3000, hi: 100 });
  await button('Both').click();
  expect(await filter()).toEqual({ lo: -3000, hi: 3000 });
});

for (const [decoder, signal, name] of [['psk31', 'bpsk', 'PSK31'], ['rtty45', 'fsk', 'RTTY']] as const)
  test(`decodes ${name}`, async ({ page }) => {
    await page.keyboard.press('7');
    await page.getByRole('combobox', { name: 'Decoder' }).selectOption({ index: decoder === 'psk31' ? 0 : 2 });
    await use(page, 'data', CENTRE + SIGNALS[signal] + 9);
    const text = page.getByRole('region', { name: `Decoded ${name}` });
    await expect(text).toContainText(DIGITAL_TEXT.repeat(2).trim(), { timeout: 20_000 });
    await expect(text).toContainText('locked');
    await page.screenshot({ path: `test-results/${decoder}.png` });
    // Every character after the first few is right.
    const got = (await page.evaluate(() => phasent.text())).slice(4);
    expect(DIGITAL_TEXT.repeat(20)).toContain(got);
    await page.evaluate((hz) => phasent.tune(hz), CENTRE - 40_000);
    await expect(text).toContainText('searching');
  });
