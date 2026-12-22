/** The built site as GitHub Pages serves it: in a subfolder, without the COOP and COEP headers. */
import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Stat } from '../src/shared/types';

declare const phasent: import('../src/app').App;

const BASE = '/phasent-web-sdr/';
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json',
};

let server: Server;
let missing: string[];
/** Requests for these files fail. */
let broken = '';
test.beforeEach(async () => {
  missing = [];
  broken = '';
  server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    const file = DIST + (path === BASE ? 'index.html' : path.slice(BASE.length));
    if (!path.startsWith(BASE) || !existsSync(file) || (broken && path.endsWith(broken))) {
      missing.push(path);
      res.writeHead(404).end();
    } else res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, r));
});
test.afterEach(() => {
  server.closeAllConnections();
  server.close();
});
const url = () => `http://localhost:${(server.address() as AddressInfo).port}${BASE}`;

test('starts on GitHub Pages, and later without a network', async ({ page, context }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(url());
  const demo = page.getByRole('button', { name: 'Demo signals' });
  await expect(demo).toBeVisible({ timeout: 15_000 });
  for (const offline of [false, true]) {
    await context.setOffline(offline);
    if (offline) await page.reload();
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    await demo.click();
    await expect.poll(() => page.evaluate((k) => phasent.engine.stats[k], Stat.DspLoad), { timeout: 10_000 }).toBeGreaterThan(0);
  }
  expect(missing).toEqual([]);
  expect(problems).toEqual([]);
});

test('explains itself when the first start fails', async ({ page }) => {
  broken = 'icon-512.png';
  await page.goto(url());
  await expect(page.getByRole('heading', { name: 'can’t start here' })).toBeVisible({ timeout: 15_000 });
});
