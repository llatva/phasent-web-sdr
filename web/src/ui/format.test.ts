import { expect, it } from 'vitest';
import { formatHz, parseKhz, sUnits, tickStep } from './format';

it('formats and reads frequencies', () => {
  expect(formatHz(14_074_000)).toBe('14.074.000');
  expect(formatHz(500)).toBe('0.500');
  expect(parseKhz('14074')).toBe(14_074_000);
  expect(parseKhz('7,030')).toBe(7_030_000);
  expect(parseKhz('abc')).toBeUndefined();
});

it('gives S-units', () => {
  expect([-127, -122, -121, -79, -73, -53].map(sUnits)).toEqual(['S0', 'S0', 'S1', 'S8', 'S9', 'S9+20']);
});

it('chooses round tick steps', () => {
  expect(tickStep(93750 / 1200, 90)).toBe(10_000);
  expect(tickStep(1, 90)).toBe(100);
});
