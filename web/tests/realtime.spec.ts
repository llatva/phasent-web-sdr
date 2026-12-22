/** Runs alone, after the other tests, so that it measures the app and not the machine. */
import { expect, test } from '@playwright/test';
import { Stat } from '../src/shared/types';

declare const phasent: import('../src/app').App;

test('keeps up with every feature on, without losing samples or audio', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo signals' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.evaluate(() => {
    phasent.setSettings({ blanker: 'medium', reductionDb: 15, notch: true, eq: [3, -3, 3, -3, 3], peakHold: true, fftSize: 65536, rowsPerSecond: 60 });
    phasent.setMode('sam');
    phasent.tune(14_125_000);
  });
  await page.getByText('Diagnostics').click();
  await page.waitForTimeout(3000);
  // Start-up and the mode change are not counted.
  await page.evaluate((k) => (phasent.engine.stats[k] = 0), Stat.Underruns);
  await page.waitForTimeout(10_000);
  console.log((await page.getByTestId('diagnostics').innerText()).replace(/\n+/g, ' | '));
  const v = await page.evaluate(() => [...phasent.engine.stats]);
  expect(v[Stat.Underruns], 'audio dropouts').toBe(0);
  expect(v[Stat.LostFrames], 'lost frames').toBe(0);
  expect(v[Stat.AudioFillMs]).toBeGreaterThan(20);
  expect(v[Stat.AudioFillMs]).toBeLessThan(120);
  expect(v[Stat.DspLoad]).toBeLessThan(0.3);
});
