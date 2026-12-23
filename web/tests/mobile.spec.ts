/** The layout and the touch controls on a phone. */
import { expect, test, type Page } from '@playwright/test';
import { GENERATOR_CENTRE as CENTRE } from '../src/sources/generator';

declare const phasent: import('../src/app').App;

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

let problems: string[];
test.beforeEach(async ({ page }) => {
  problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto('/');
});
test.afterEach(() => expect(problems).toEqual([]));

const demo = async (page: Page) => {
  await page.getByRole('button', { name: 'Demo signals' }).tap();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
};
/** Buttons and lists that stick out of the window. */
const outside = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll('.shell button, .shell select, .shell input:not([hidden])')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && (r.left < -0.5 || r.right > innerWidth + 0.5);
  }).map((el) => el.outerHTML.slice(0, 80)));

test('panels start closed, open one at a time and leave the desktop layout alone', async ({ page }) => {
  const left = page.getByRole('complementary', { name: 'Receiver settings' });
  const right = page.getByRole('complementary', { name: 'View settings' });
  const receiver = page.getByRole('button', { name: 'Receiver', exact: true });
  await expect(left).toHaveCount(0);
  await expect(right).toHaveCount(0);
  await page.screenshot({ path: 'test-results/mobile-start.png' });
  await receiver.tap();
  await expect(left).toBeVisible();
  await page.screenshot({ path: 'test-results/mobile-left.png' });
  expect(await outside(page)).toEqual([]);
  await page.getByRole('button', { name: 'View', exact: true }).tap();
  await expect(left).toHaveCount(0);
  await expect(right).toBeVisible();
  expect(await outside(page)).toEqual([]);
  await page.touchscreen.tap(15, 500); // Beside the panel.
  await expect(right).toHaveCount(0);
  expect(await page.evaluate(() => [phasent.settings.leftOpen, phasent.settings.rightOpen])).toEqual([true, true]);

  await page.setViewportSize({ width: 1400, height: 800 });
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Mode' })).toBeVisible();
});

for (const theme of ['Phasent', 'Retro color'])
  for (const [width, height, plot] of [[390, 844, 550], [320, 568, 250], [844, 390, 200]])
    test(`${theme} fits on ${width} × ${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.evaluate((t) => phasent.setSettings('theme', t === 'Phasent' ? 'phasent' : 'retroColor'), theme);
      expect(await outside(page), 'start page').toEqual([]);
      await demo(page);
      const mode = page.getByRole('combobox', { name: 'Mode' });
      await mode.selectOption('CW');
      expect(await page.evaluate(() => phasent.settings.mode)).toBe('cw');
      await page.evaluate(() => phasent.setMode('lsb'));
      await expect(mode).toHaveValue('lsb');
      await expect(page.getByRole('radiogroup', { name: 'Mode' })).toHaveCount(0);
      // The demo cannot be tuned to another band.
      await expect(page.getByRole('combobox', { name: 'Band' })).toBeDisabled();
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `test-results/mobile-${theme}-${width}.png` });
      expect(await outside(page), 'receiving').toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      // The frequency stays between the panel buttons, and a phone on its side needs one row only.
      const middle = async (name: string) => {
        const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
        return b.y + b.height / 2;
      };
      expect(await middle('View')).toBeCloseTo(await middle('Receiver'), 0);
      if (width > height) expect(await middle('Stop')).toBeCloseTo(await middle('Receiver'), 0);
      expect((await page.locator('.plot').boundingBox())!.height).toBeGreaterThan(plot);
    });

test('tap tunes, drag pans, two fingers zoom', async ({ page, context }) => {
  await demo(page);
  const box = (await page.locator('.waterfall').boundingBox())!;
  const view = () => page.evaluate(() => ({ ...phasent.view(), rate: phasent.rate(), centre: phasent.centre(), dial: phasent.settings.dialHz }));
  const y = box.y + 350;
  await page.touchscreen.tap(box.x + box.width * 0.75, y);
  const tuned = await view();
  expect(Math.abs(tuned.dial - CENTRE - tuned.rate / 4)).toBeLessThan(300);

  const cdp = await context.newCDPSession(page);
  const touch = (type: string, ...xs: number[]) =>
    cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: xs.map((x, id) => ({ x, y, id })) });
  const mid = box.x + box.width / 2;
  await touch('touchStart', mid - 40);
  await touch('touchStart', mid - 40, mid + 40);
  await touch('touchMove', mid - 100, mid + 100);
  await touch('touchMove', mid - 160, mid + 160);
  await touch('touchEnd', mid - 160);
  await touch('touchMove', mid - 100);
  await touch('touchEnd');
  const zoomed = await view();
  expect(zoomed.span / zoomed.rate).toBeCloseTo(0.25, 2);
  expect(Math.abs(zoomed.mid)).toBeLessThan(zoomed.span * 0.02);
  expect(zoomed.dial, 'zooming does not tune').toBe(tuned.dial);

  await touch('touchStart', mid);
  await touch('touchMove', mid - 50);
  await touch('touchMove', mid - 100);
  await touch('touchEnd');
  const panned = await view();
  expect(panned.mid).toBeCloseTo(zoomed.mid + (100 / box.width) * zoomed.span, -2);
  expect(panned.dial).toBe(tuned.dial);
});

test('two fingers rotate and zoom the 3D view', async ({ page, context }) => {
  await demo(page);
  await page.getByRole('button', { name: '3D', exact: true }).tap();
  await expect(page.getByRole('note', { name: '3D view controls' })).toContainText('Two fingers');
  expect(await outside(page)).toEqual([]);
  const box = (await page.locator('.waterfall').boundingBox())!;
  const view = () => page.evaluate(() => ({ ...phasent.view(), yaw: phasent.settings.orbitYaw, pitch: phasent.settings.orbitPitch, dial: phasent.settings.dialHz }));
  const before = await view();
  const cdp = await context.newCDPSession(page);
  const [x, y] = [box.x + box.width / 2, box.y + 300];
  const touch = (type: string, half: number, dx: number, dy: number) =>
    cdp.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints: half ? [-half, half].map((v, id) => ({ x: x + v + dx, y: y + dy, id })) : [] });
  await touch('touchStart', 40, 0, 0);
  await touch('touchMove', 60, 30, 20);
  await touch('touchMove', 80, 60, 40);
  await touch('touchEnd', 0, 0, 0);
  const after = await view();
  expect(after.yaw).toBeCloseTo(before.yaw + 21, 0);
  expect(after.pitch).toBeCloseTo(before.pitch + 12, 0);
  expect(after.span / before.span).toBeCloseTo(0.5, 2);
  expect(after.dial).toBe(before.dial);
  await page.screenshot({ path: 'test-results/mobile-3d.png' });
});

test('a tap on the frequency opens the entry in kHz', async ({ page }) => {
  await demo(page);
  await page.locator('.dial b').nth(4).tap();
  const entry = page.getByRole('textbox', { name: 'Frequency in kilohertz' });
  await entry.fill('14125');
  await entry.press('Enter');
  expect(await page.evaluate(() => phasent.settings.dialHz)).toBe(14_125_000);
});
