/** A sound card SDR other than the PhasentRX, simulated: line input, and a CAT radio. */
import { expect, test, type Page } from '@playwright/test';

declare const phasent: import('../src/app').App;
declare const rig: { log: string[]; dial: number; baud: number; asked: unknown[]; allowed: boolean };

const errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const r = { log: [] as string[], dial: 14_050_000, baud: 0, asked: [] as unknown[], allowed: false };
    Object.assign(globalThis, { rig: r });
    // Names are hidden until audio input has been allowed, as in the browser.
    navigator.mediaDevices.enumerateDevices = async () =>
      ['Webcam microphone', 'Line In (USB Sound Card)'].map((label, k) => ({ kind: 'audioinput', label: r.allowed ? label : '', deviceId: r.allowed ? `id${k}` : '', groupId: '' })) as MediaDeviceInfo[];
    navigator.mediaDevices.getUserMedia = async (c) => {
      r.allowed = true;
      r.asked.push(c!.audio);
      const ctx = new AudioContext({ sampleRate: 48000 });
      // A tone 5 kHz above the centre, with silence in between: a quiet sound
      // card gives exact zeros, which must not count as lost samples.
      const buffer = ctx.createBuffer(2, 48000, 48000);
      for (const ch of [0, 1])
        buffer.getChannelData(ch).forEach((_, k, d) => (d[k] = k % 24000 < 12000 ? 0.1 * Math.cos((2 * Math.PI * 5000 * k) / 48000 - (ch * Math.PI) / 2) : 0));
      const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
      const dest = new MediaStreamAudioDestinationNode(ctx, { channelCount: 2 });
      src.connect(dest);
      src.start();
      await ctx.resume();
      return dest.stream;
    };
    // No echo, and no answer to a set command.
    let out: ReadableStreamDefaultController<Uint8Array>;
    let text = '';
    const port = {
      getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea60 }),
      open: async (o: { baudRate: number }) => {
        r.baud = o.baudRate;
        port.readable = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
        port.writable = new WritableStream<Uint8Array>({
          write: (bytes) => {
            text += new TextDecoder().decode(bytes);
            for (let m; (m = /^([^;]*);/.exec(text)); text = text.slice(m[0].length)) {
              r.log.push(m[1]);
              if (m[1].length > 2) r.dial = Number(m[1].slice(2));
              else out.enqueue(new TextEncoder().encode(`FA${String(r.dial).padStart(11, '0')};`));
            }
          },
        });
      },
      close: async () => {},
      readable: undefined as unknown,
      writable: undefined as unknown,
    };
    Object.defineProperty(navigator, 'serial', { value: { getPorts: async () => [port], requestPort: async () => port } });
  });
  await page.goto('/');
});
test.afterEach(() => expect(errors).toEqual([]));

const setup = (page: Page) => page.locator('.setup');
const light = (page: Page, name: string) => page.getByRole('contentinfo', { name: 'Status' }).locator('.light', { hasText: name });
async function custom(page: Page): Promise<void> {
  await setup(page).getByRole('combobox', { name: 'Radio' }).selectOption('Custom');
  await setup(page).getByRole('button', { name: 'List audio inputs' }).click();
  await setup(page).getByRole('combobox', { name: 'I/Q input' }).selectOption('Line In (USB Sound Card)');
}
/** Frequency of the strongest line in the spectrum. */
const strongest = async (page: Page) => {
  const png = (await page.locator('.waterfall').screenshot()).toString('base64');
  return page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
    c.drawImage(bmp, 0, 0);
    const sum = new Float64Array(bmp.width);
    const { data } = c.getImageData(0, phasent.traceHeight() + phasent.scaleHeight() + 8, bmp.width, 40);
    for (let k = 0; k < data.length / 4; k++) sum[k % bmp.width] += data[4 * k] + data[4 * k + 1] + data[4 * k + 2];
    const { mid, span } = phasent.view();
    return phasent.centre() + mid + ((sum.indexOf(Math.max(...sum)) + 0.5) / bmp.width - 0.5) * span;
  }, png);
};

test('a radio tuned by hand works from any audio input', async ({ page }) => {
  await setup(page).getByRole('combobox', { name: 'Radio' }).selectOption('Custom');
  await page.getByRole('button', { name: 'Connect radio' }).click();
  await expect(page.getByText('Choose the I/Q input of your radio first.')).toBeVisible();
  await custom(page);
  await setup(page).getByRole('combobox', { name: 'Sample rate' }).selectOption('96 kHz');
  await setup(page).getByRole('textbox', { name: 'Centre' }).fill('7055.5');
  await setup(page).getByRole('textbox', { name: 'Centre' }).press('Enter');
  await page.getByRole('button', { name: 'Connect radio' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  expect(await page.evaluate(() => rig.asked.at(-1))).toMatchObject({ deviceId: { exact: 'id1' }, sampleRate: { ideal: 96000 }, channelCount: 2, echoCancellation: false });
  expect(await page.evaluate(() => rig.log)).toEqual([]);
  await expect(page.getByText('The browser delivers 48 kHz instead of 96 kHz')).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(light(page, 'IQ')).toHaveAttribute('data-state', 'ok');
  await expect(light(page, 'CTRL')).toHaveText(/Not used/);
  expect(Math.abs((await strongest(page)) - 7_060_500)).toBeLessThan(100);
  await page.screenshot({ path: 'test-results/custom.png' });

  // The dial stays inside the band, and a new centre moves the scale.
  await page.evaluate(() => phasent.tune(14_000_000));
  expect(await page.evaluate(() => phasent.settings.dialHz)).toBeLessThan(7_055_500 + 24_000);
  await page.evaluate(() => phasent.tune(7_060_000));
  await page.evaluate(() => phasent.setCustomCentre(3_600_000));
  expect(await page.evaluate(() => [phasent.centre(), phasent.settings.dialHz])).toEqual([3_600_000, 3_604_500]);

  // Remembered, with the input's name.
  await page.waitForTimeout(500);
  await page.reload();
  await expect(setup(page).getByRole('combobox', { name: 'I/Q input' })).toHaveValue('Line In (USB Sound Card)');
  await page.getByRole('button', { name: 'Connect radio' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  expect(await page.evaluate(() => phasent.centre())).toBe(3_600_000);
});

test('a radio with CAT is tuned and followed', async ({ page }) => {
  await custom(page);
  await setup(page).getByRole('combobox', { name: 'Tuning' }).selectOption('CAT, serial');
  await setup(page).getByRole('combobox', { name: 'Baud rate' }).selectOption('9600');
  await setup(page).getByRole('textbox', { name: 'Dial − LO' }).fill('-8');
  await setup(page).getByRole('textbox', { name: 'Dial − LO' }).press('Enter');
  await page.screenshot({ path: 'test-results/custom-start.png' });
  await page.getByRole('button', { name: 'Connect radio' }).click();
  await expect(light(page, 'CTRL')).toHaveText(/Connected/);
  const state = () => page.evaluate(() => [phasent.settings.dialHz, phasent.centre(), rig.dial, phasent.message()]);
  await expect.poll(state).toEqual([14_050_000, 14_058_000, 14_050_000, '']);
  expect(await page.evaluate(() => rig.baud)).toBe(9600);

  // Turned on the radio, there and back again.
  await page.evaluate(() => (rig.dial = 14_060_000));
  await expect.poll(state).toEqual([14_060_000, 14_068_000, 14_060_000, '']);
  await page.evaluate(() => (rig.dial = 14_050_000));
  await expect.poll(state).toEqual([14_050_000, 14_058_000, 14_050_000, '']);

  // Tuned in the app: inside the band only the display moves, outside it the radio.
  await page.evaluate(() => phasent.tune(14_055_000));
  await page.waitForTimeout(1200);
  expect(await state()).toEqual([14_055_000, 14_058_000, 14_050_000, '']);
  for (let k = 1; k <= 20; k++) await page.evaluate((hz) => phasent.tune(hz), 7_000_000 + k * 30_000);
  await page.waitForTimeout(1500);
  expect(await state()).toEqual([7_600_000, 7_608_000, 7_600_000, '']);
  expect(await page.evaluate(() => rig.log.some((l) => l === 'FA00007600000'))).toBe(true);
  // Nothing meant for the PhasentRX only.
  expect(await page.evaluate(() => rig.log.every((l) => /^FA(\d{11})?$/.test(l)))).toBe(true);
});

test('the correction is calibrated from a known carrier', async ({ page }) => {
  await custom(page);
  await setup(page).getByRole('textbox', { name: 'Centre' }).fill('7055');
  await setup(page).getByRole('textbox', { name: 'Centre' }).press('Enter');
  const button = page.getByRole('button', { name: 'Calibrate to a carrier…' });
  await page.evaluate(() => phasent.setSettings('openSections', (list) => [...list, 'Radio' as const]));
  await expect(button).toBeDisabled();
  await page.getByRole('button', { name: 'Connect radio' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  // The carrier shows at 7060.000 kHz. Say that it is really at 7060.1.
  await page.evaluate(() => (phasent.setMode('cw'), phasent.tune(7_060_030)));
  await page.waitForTimeout(2500);
  await button.click();
  const form = page.getByRole('form', { name: 'Calibration' });
  await expect(form).toContainText(/carrier shows at 70(60\.000|59\.999)\d kHz/);
  const field = form.getByRole('textbox', { name: 'True frequency in kHz' });
  await expect(field).toHaveValue('7060');
  await field.fill('7060.1');
  await page.screenshot({ path: 'test-results/calibration.png' });
  await field.press('Enter');
  await expect(form).toHaveCount(0);
  // 100 Hz in 7.055 MHz; the dial stays on the signal.
  const { ppm, dial, centre } = await page.evaluate(() => ({ ppm: phasent.settings.correctionPpm, dial: phasent.settings.dialHz, centre: phasent.centre() }));
  expect(ppm).toBeCloseTo(100 / 7.055, 1);
  expect(centre).toBeCloseTo(7_055_100, 0);
  expect(Math.abs(dial - 7_060_130)).toBeLessThan(2);
  // Again: now it is right.
  await page.waitForTimeout(2500);
  await button.click();
  await expect(form).toContainText(/carrier shows at 7060\.(100|099)\d kHz/);
  await field.fill('7500');
  await field.press('Enter');
  await expect(page.getByText('probably another station')).toBeVisible();
  expect(await page.evaluate(() => phasent.settings.correctionPpm)).toBe(ppm);
});
