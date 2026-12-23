/** The 3D view: the spectrum over time as a landscape. */
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_ORBIT } from '../src/render/camera';
import { GENERATOR_CENTRE as CENTRE } from '../src/sources/generator';

declare const phasent: import('../src/app').App;

let problems: string[];
test.beforeEach(async ({ page }) => {
  problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo signals' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
});
test.afterEach(() => expect(problems).toEqual([]));

const button = (page: Page, name: string) => page.getByRole('group', { name: 'Zoom' }).getByRole('button', { name, exact: true });
const state = (page: Page) =>
  page.evaluate(() => ({ yaw: phasent.settings.orbitYaw, pitch: phasent.settings.orbitPitch, dial: phasent.settings.dialHz, ...phasent.view() }));
const place = async (page: Page) => {
  const b = (await page.locator('.waterfall').boundingBox())!;
  return { ...b, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
};
/** Share of the drawn pixels that differ clearly from the background, in a band of the plot's height. */
const drawn = async (page: Page, from: number, to: number) => {
  const shot = (await page.locator('.waterfall canvas').first().screenshot()).toString('base64');
  return page.evaluate(async ([shot, from, to]) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
    const c = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    c.drawImage(image, 0, 0);
    const { data } = c.getImageData(0, Math.round(from * image.height), image.width, Math.round((to - from) * image.height));
    let n = 0;
    for (let k = 0; k < data.length; k += 4) if (Math.max(data[k], data[k + 1], data[k + 2]) > 60) n++;
    return n / (data.length / 4);
  }, [shot, from, to] as const);
};

test('the 3D button becomes 2D and the landscape takes the whole area', async ({ page }) => {
  const size = await place(page);
  await button(page, '3D').click();
  await expect(button(page, '3D')).toHaveCount(0);
  await expect(button(page, '2D')).toBeVisible();
  await expect(page.getByRole('img', { name: /^3D view/ })).toBeVisible();
  expect(await place(page)).toEqual(size);
  // It covers the place of the scale, which lies across the middle in the flat view.
  // It grows with the history, which takes longer on a busy computer.
  await expect.poll(() => drawn(page, 0.48, 0.55), { timeout: 15_000 }).toBeGreaterThan(0.15);
  await expect.poll(() => drawn(page, 0.75, 0.9)).toBeGreaterThan(0.15);
  await page.screenshot({ path: 'test-results/view3d.png' });

  await page.reload();
  await page.getByRole('button', { name: 'Demo signals' }).click();
  await button(page, '2D').click();
  await expect(button(page, '3D')).toBeVisible();
  await expect(page.getByRole('img', { name: /^Spectrum and waterfall/ })).toBeVisible();
  await page.keyboard.press('d');
  await expect(button(page, '2D')).toBeVisible();
});

test('the right button rotates, and only in the 3D view', async ({ page }) => {
  await page.evaluate(() => addEventListener('contextmenu', (e) => {
    document.body.dataset.menu = e.defaultPrevented ? 'suppressed' : 'shown';
    e.preventDefault();
  }));
  const menu = () => page.evaluate(() => document.body.dataset.menu);
  const { cx, cy } = await place(page);
  const before = await state(page);
  const rotate = async (dx: number, dy: number) => {
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(cx + dx / 2, cy + dy / 2);
    await page.mouse.move(cx + dx, cy + dy);
    await page.mouse.up({ button: 'right' });
  };
  await rotate(100, 50);
  expect(await state(page)).toEqual(before);
  expect(await menu()).toBe('shown');

  await button(page, '3D').click();
  await rotate(100, 50);
  const turned = await state(page);
  expect(turned.yaw).toBeCloseTo(before.yaw + 35, 5);
  expect(turned.pitch).toBeCloseTo(before.pitch + 15, 5);
  expect({ ...turned, yaw: 0, pitch: 0 }, 'neither tunes nor pans').toEqual({ ...before, yaw: 0, pitch: 0 });
  expect(await menu()).toBe('suppressed');
  await rotate(0, 400);
  expect((await state(page)).pitch).toBe(90);

  await page.keyboard.down('Control');
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 100, cy - 100, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up('Control');
  expect((await state(page)).yaw).toBeCloseTo(before.yaw, 5);
  expect((await state(page)).pitch).toBeCloseTo(60, 5);

  await rotate(60, 0);
  await page.mouse.dblclick(cx, cy, { button: 'right' });
  expect(await state(page)).toMatchObject({ ...DEFAULT_ORBIT, dial: before.dial });
});

test('a short guide shows the controls until it is closed', async ({ page }) => {
  const guide = page.getByRole('note', { name: '3D view controls' });
  await expect(guide).toHaveCount(0);
  await button(page, '3D').click();
  await expect(guide).toContainText('Right-drag');
  // The view below it still reacts.
  const b = (await guide.boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + 20);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await state(page)).span).toBeLessThan(60_000);
  await page.screenshot({ path: 'test-results/hint3d.png' });
  await guide.getByRole('button', { name: 'Close the guide' }).click();
  await expect(guide).toHaveCount(0);
  await button(page, '2D').click();
  await button(page, '3D').click();
  await expect(guide).toHaveCount(0);
});

test('tunes, pans and zooms in the 3D view', async ({ page }) => {
  await button(page, '3D').click();
  await page.evaluate(() => phasent.setSettings({ orbitYaw: 0, orbitPitch: 60 }));
  const { cx, cy } = await place(page);
  await page.mouse.click(cx, cy);
  const tuned = await state(page);
  expect(Math.abs(tuned.dial - CENTRE)).toBeLessThan(300);

  // The frequency under the pointer stays there.
  await page.mouse.move(cx + 150, cy);
  await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await state(page)).span).toBeLessThan(50_000);
  const zoomed = await state(page);
  expect(zoomed.mid).toBeGreaterThan(3000);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 50, cy);
  await page.mouse.move(cx + 100, cy);
  await page.mouse.up();
  const panned = await state(page);
  expect(panned.mid).toBeLessThan(zoomed.mid - 1000);
  expect(panned).toMatchObject({ dial: tuned.dial, yaw: 0, pitch: 60 });

  // Beside the landscape there is no frequency to tune to.
  await page.mouse.click(cx - 0.49 * (await place(page)).width, cy);
  expect((await state(page)).dial).toBe(tuned.dial);
});
