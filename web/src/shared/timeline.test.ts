import { expect, it } from 'vitest';
import { formatClock, isClockTime, Timeline } from './timeline';

const T = Date.UTC(2026, 11, 23, 12, 34, 50);

it('gives the time of every row', () => {
  const t = new Timeline();
  t.clear(200);
  expect(t.at(5)).toBeUndefined();
  t.add(10, T);
  expect(t.at(12)).toBeUndefined();
  for (let k = 1; k <= 20; k++) t.add(10 + 30 * k, T + 1000 * k);
  expect(t.at(610)).toBe(T + 20_000);
  expect(t.at(625)).toBe(T + 20_500); // Newer than the last mark.
  expect(t.at(595)).toBe(T + 19_500);
  expect(t.at(415)).toBeCloseTo(T + 13_500, -1);
  expect(t.at(100)).toBeUndefined(); // Older than the history.
});

it('labels whole steps and survives a jump in time', () => {
  const t = new Timeline();
  t.clear(2048);
  for (let k = 0; k < 20; k++) t.add(30 * k, T + 1000 * k);
  expect(t.labels(60).map((m) => formatClock(m.time)).slice(0, 3)).toEqual(['12:35:08', '12:35:06', '12:35:04']);
  expect(t.labels(100).map((m) => formatClock(m.time))).toEqual(['12:35:05', '12:35:00', '12:34:55', '12:34:50']);
  // The page was hidden for a minute.
  t.add(600, T + 80_000);
  t.add(630, T + 81_000);
  expect(t.at(615)).toBe(T + 80_500);
  expect(t.at(585)).toBe(T + 19_500);
  // A recording that starts again.
  t.add(660, T);
  expect(t.at(675)).toBe(T + 500);
});

it('tells a clock from a position', () => {
  expect(isClockTime(T)).toBe(true);
  expect(isClockTime(83_000)).toBe(false);
  expect(formatClock(83_000)).toBe('00:01:23');
});

it('keeps the labels where they are through a short stutter', () => {
  const t = new Timeline();
  t.clear(2048);
  for (let k = 0; k < 9; k++) t.add(30 * k, T + 1000 * k);
  const before = t.labels(55).map((m) => m.row);
  t.add(250, T + 9000); // 10 rows instead of 30.
  expect(before.length).toBeGreaterThan(2);
  expect(t.labels(55).map((m) => m.row)).toEqual(expect.arrayContaining(before));
});
