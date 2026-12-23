/** The app against a simulated PhasentRX: USB audio input plus serial port. */
import { expect, test } from '@playwright/test';

declare const phasent: import('../src/app').App;
declare const radio: { log: string[]; dial: number; waiting: number; overlaps: number; say(text: string): void; unplug(): void };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let audio: AudioContext;
    // Audio: a tone 11 kHz above the LO, that is 1 kHz above the dial.
    navigator.mediaDevices.enumerateDevices = async () =>
      [{ kind: 'audioinput', label: 'PhasentRX Analogue Stereo', deviceId: 'phasent', groupId: '' }] as MediaDeviceInfo[];
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = (audio = new AudioContext({ sampleRate: 48000 }));
      const buffer = ctx.createBuffer(2, 48000, 48000);
      for (const c of [0, 1])
        buffer.getChannelData(c).forEach((_, k, d) => (d[k] = 0.1 * Math.cos((2 * Math.PI * 11000 * k) / 48000 - (c * Math.PI) / 2)));
      const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
      const dest = new MediaStreamAudioDestinationNode(ctx, { channelCount: 2 });
      src.connect(dest);
      src.start();
      await ctx.resume();
      return dest.stream;
    };

    // Serial: echoes input and runs a line when it ends, like the firmware.
    const enc = new TextEncoder();
    let out: ReadableStreamDefaultController<Uint8Array>;
    let line = '';
    const r = { log: [] as string[], dial: 7_100_000, waiting: 0, overlaps: 0, say: (t: string) => out.enqueue(enc.encode(t)), unplug: () => (out.close(), void audio.suspend()) };
    const run = (l: string) => {
      if (!l) return;
      r.log.push(l);
      const fa = /^FA(\d*);$/.exec(l);
      if (fa?.[1]) r.dial = Number(fa[1]);
      if (fa?.[1] && ++r.waiting > 1) r.overlaps++;
      const reply = () => {
        if (fa?.[1]) r.waiting--;
        r.say(fa ? `\r\nFA${String(r.dial).padStart(11, '0')};` : '\r\nok\r\nphasentRX> ');
      };
      setTimeout(reply, fa?.[1] ? 15 : 0);
    };
    const port = {
      getInfo: () => ({ usbVendorId: 0xcafe, usbProductId: 0x400b }),
      open: async () => {},
      close: async () => {},
      readable: new ReadableStream<Uint8Array>({ start: (c) => void (out = c) }),
      writable: new WritableStream<Uint8Array>({
        write: (bytes) => {
          for (const ch of new TextDecoder().decode(bytes)) {
            if (ch === '\r') (run(line), (line = ''));
            else (r.say(ch), (line += ch));
          }
        },
      }),
    };
    Object.defineProperty(navigator, 'serial', { value: { getPorts: async () => [port], requestPort: async () => port } });
    Object.assign(globalThis, { radio: r });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect PhasentRX' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.waitForTimeout(1000);
});

const state = (page: import('@playwright/test').Page) =>
  page.evaluate(() => ({ dial: phasent.settings.dialHz, centre: phasent.centre(), radio: radio.dial, message: phasent.message() }));

test('takes the frequency from the radio and shows its signal', async ({ page }) => {
  expect(await state(page)).toEqual({ dial: 7_100_000, centre: 7_090_000, radio: 7_100_000, message: '' });
  expect(await page.evaluate(() => radio.log.slice(0, 2))).toEqual(['mode iq', 'FA;']);

  // The tone must be visible where the scale says 7101 kHz.
  const png = (await page.locator('.waterfall').screenshot()).toString('base64');
  const at = await page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d')!;
    c.drawImage(bmp, 0, 0);
    const d = c.getImageData(0, phasent.traceHeight() + phasent.scaleHeight() + 8, bmp.width, 1).data;
    let best = 0;
    for (let x = 0; x < bmp.width; x++) if (d[4 * x] + d[4 * x + 1] + d[4 * x + 2] > d[4 * best] + d[4 * best + 1] + d[4 * best + 2]) best = x;
    return 7_090_000 + ((best + 0.5) / bmp.width - 0.5) * 48000;
  }, png);
  expect(Math.abs(at - 7_101_000)).toBeLessThan(100);
});

test('retunes the radio only when needed, and does not jump back', async ({ page }) => {
  await page.evaluate(() => phasent.tune(7_095_000));
  await page.waitForTimeout(100);
  expect(await state(page)).toMatchObject({ dial: 7_095_000, centre: 7_090_000, radio: 7_100_000 });

  // Fast tuning far away: many requests while the radio is still answering.
  await page.evaluate(async () => {
    for (let k = 0; k <= 40; k++) {
      phasent.retune(14_000_000 + k * 1000);
      await new Promise((r) => setTimeout(r, 3));
    }
  });
  await page.waitForTimeout(200);
  expect(await state(page)).toMatchObject({ dial: 14_040_000, centre: 14_030_000, radio: 14_040_000 });
  // Each command waits for the answer to the one before, however slow the
  // computer is, so the radio is never flooded.
  const { sent, overlaps } = await page.evaluate(() => ({ sent: radio.log.length, overlaps: radio.overlaps }));
  console.log(`${sent} commands for 41 requests`);
  expect(overlaps).toBe(0);
});

test('follows the encoder and menus on the radio', async ({ page }) => {
  await page.evaluate(() => radio.say('\r\nCLI: event=radio freq_hz=21200000 mode=usb\r\nphasentRX> \r\nCLI: event=iq_gain adc_pga_db=9\r\n'));
  await page.waitForTimeout(100);
  expect(await state(page)).toMatchObject({ dial: 21_200_000, centre: 21_190_000 });
  expect(await page.evaluate(() => phasent.settings.gainDb)).toBe(9);
  await page.evaluate(() => phasent.setGain(12));
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => radio.log.at(-1))).toBe('codec micgain 12');
});

test('starts a new I/Q file after a retune', async ({ page }) => {
  const names = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('rec', { create: true });
    window.showDirectoryPicker = async () => dir;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await phasent.record('iq');
    await wait(800);
    phasent.retune(14_200_000);
    await wait(1500);
    await phasent.stopRecording();
    const out: string[] = [];
    for await (const n of (dir as any).keys()) out.push(n);
    return out.sort();
  });
  expect(names.map((n) => /_(\d+)Hz/.exec(n)![1]).sort()).toEqual(['14190000', '7090000']);
});

test('the status row shows the radio links, and notices when they are lost', async ({ page }) => {
  const status = page.getByRole('contentinfo', { name: 'Status' });
  const light = (name: string) => status.locator('.light', { hasText: name });
  await expect(light('IQ')).toHaveText(/48\.0 kHz/);
  await expect(light('IQ')).toHaveAttribute('data-state', 'ok');
  await expect(light('CTRL')).toHaveText(/Connected/);
  await expect(light('CTRL')).toHaveAttribute('data-state', 'ok');

  await page.evaluate(() => radio.unplug());
  await expect(light('IQ')).toHaveText(/No data/);
  await expect(light('IQ')).toHaveAttribute('data-state', 'warn');
  await expect(light('CTRL')).toHaveText(/Not connected/);
  await expect(light('CTRL')).toHaveAttribute('data-state', 'warn');

  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(light('IQ')).toHaveText(/Not connected/);
  await expect(light('IQ')).toHaveAttribute('data-state', 'off');
});

test('band buttons tune the radio and return to the last frequency', async ({ page }) => {
  const band = page.getByRole('group', { name: 'Band' });
  const now = () => page.evaluate(() => [radio.dial, phasent.settings.dialHz, phasent.settings.mode]);
  // The PhasentRX does not reach 160 and 80 m.
  await expect(band.getByRole('button')).toHaveText(['5', '7', '10', '14', '18', '21', '24', '28', '50']);
  await expect(band.getByRole('button', { name: '7 MHz' })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => (phasent.setMode('cw'), phasent.tune(7_012_000)));
  await page.waitForTimeout(400);
  await band.getByRole('button', { name: '14 MHz' }).click();
  await expect.poll(now).toEqual([14_200_000, 14_200_000, 'usb']);
  await page.evaluate(() => phasent.tune(14_300_000));
  await page.waitForTimeout(400);
  await band.getByRole('button', { name: '7 MHz' }).click();
  await expect.poll(now).toEqual([7_012_000, 7_012_000, 'cw']);
  await band.getByRole('button', { name: '14 MHz' }).click();
  await expect.poll(now).toEqual([14_300_000, 14_300_000, 'usb']);
  await page.screenshot({ path: 'test-results/bands.png' });
  for (const sel of ['.left', '.right']) expect(await page.locator(sel).evaluate((el) => el.scrollHeight - el.clientHeight), sel).toBe(0);
  await page.getByRole('button', { name: 'Stop' }).click();
  // Without a radio to tune, the buttons only show the bands.
  await expect.poll(() => band.getByRole('button').evaluateAll((all) => all.every((b) => (b as HTMLButtonElement).disabled))).toBe(true);
  await page.evaluate(() => phasent.setRadioKind('custom'));
  await expect(band.getByRole('button')).toHaveText(['1.8', '3.5', '5', '7', '10', '14', '18', '21', '24', '28', '50']);
});

test('the frequency correction moves the signals, not the dial', async ({ page }) => {
  await page.evaluate(() => phasent.setCorrection(20));
  expect(await state(page)).toMatchObject({ dial: 7_100_000, radio: 7_100_000 });
  expect(await page.evaluate(() => phasent.centre())).toBeCloseTo(7_090_000 * 1.00002, 3);
  await page.evaluate(() => phasent.tune(21_200_000));
  await expect.poll(() => page.evaluate(() => radio.dial)).toBe(21_200_000);
  expect(await page.evaluate(() => phasent.centre())).toBeCloseTo(21_190_000 * 1.00002, 3);
  await page.evaluate(() => phasent.setCorrection(0));
  expect(await page.evaluate(() => phasent.centre())).toBeCloseTo(21_190_000, 3);
});

test('on a small screen the band is chosen from a list', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const band = page.getByRole('combobox', { name: 'Band' });
  await expect(band).toHaveValue('40 m');
  await expect(band.locator('option:not([hidden])')).toHaveText(['5 MHz', '7 MHz', '10 MHz', '14 MHz', '18 MHz', '21 MHz', '24 MHz', '28 MHz', '50 MHz']);
  await band.selectOption('20 m');
  await expect.poll(() => page.evaluate(() => [radio.dial, phasent.settings.mode])).toEqual([14_200_000, 'usb']);
  await expect(page.getByRole('combobox', { name: 'Mode' })).toHaveValue('usb');
  await page.evaluate(() => phasent.tune(15_000_000));
  await expect(band).toHaveValue('');
});
