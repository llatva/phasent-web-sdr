import { expect, it } from 'vitest';
import { camera, PITCH, turn } from './camera';

const inset = { left: 40, right: 40, top: 12, bottom: 60 };
const angles = [-170, -90, -35, 0, 18, 90, 135].flatMap((yaw) => [PITCH.min, 34, 60, PITCH.max].map((pitch) => [yaw, pitch] as const));

for (const [width, height] of [[1400, 750], [390, 700], [844, 250]])
  it(`fits ${width} × ${height} from every side`, () => {
    for (const [yaw, pitch] of angles) {
      const c = camera(yaw, pitch, width, height, inset);
      const all = [-1, 1].flatMap((x) => [0, 1].flatMap((y) => [-1, 1].map((z) => [x * c.box.x, y * c.box.y, z * c.box.z] as const)));
      const px = all.map((p) => c.project(...p));
      const [xs, ys] = [px.map((p) => p[0]), px.map((p) => p[1])];
      expect(Math.min(...xs)).toBeGreaterThan(inset.left - 0.01);
      expect(Math.max(...xs)).toBeLessThan(width - inset.right + 0.01);
      expect(Math.min(...ys)).toBeGreaterThan(inset.top - 0.01);
      expect(Math.max(...ys)).toBeLessThan(height - inset.bottom + 0.01);
      // One of the two directions is used fully.
      const fill = Math.max((Math.max(...xs) - Math.min(...xs)) / (width - 80), (Math.max(...ys) - Math.min(...ys)) / (height - 72));
      expect(fill).toBeCloseTo(1, 3);
      // The matrix for the renderer agrees with the page, and nothing is cut in depth.
      all.forEach((p, k) => {
        const [x, y, z, w] = [0, 1, 2, 3].map((r) => c.matrix[r] * p[0] + c.matrix[4 + r] * p[1] + c.matrix[8 + r] * p[2] + c.matrix[12 + r]);
        expect((x / w + 1) * (width / 2)).toBeCloseTo(px[k][0], 3);
        expect((1 - y / w) * (height / 2)).toBeCloseTo(px[k][1], 3);
        expect(Math.abs(z / w)).toBeLessThan(1);
      });
    }
  });

it('finds the frequency under a point on the floor', () => {
  for (const [yaw, pitch] of angles) {
    const c = camera(yaw, pitch, 1400, 750, inset);
    for (const u of [0.05, 0.4, 0.9])
      for (const z of [-0.9, 0, 0.7]) expect(c.across(...c.project((2 * u - 1) * c.box.x, 0, z))).toBeCloseTo(u, 5);
  }
});

it('stays usable beside the floor and above the horizon', () => {
  const c = camera(0, PITCH.min, 1400, 750, inset);
  expect(c.across(700, 0)).toBeCloseTo(0.5, 5);
  expect(c.across(700, 749)).toBeCloseTo(0.5, 5);
  expect(c.across(1000, 0)).toBeGreaterThan(0.6);
  expect(c.across(0, 749)).toBeLessThan(0);
});

it('has the newest row in front and turns with the hand', () => {
  const c = camera(18, 34, 1400, 750, inset);
  expect(c.near).toEqual({ x: -1, z: 1 });
  expect(c.project(0, 0, 1)[1]).toBeGreaterThan(c.project(0, 0, -1)[1]);
  expect(c.project(0, 0, 1)[0]).toBeGreaterThan(c.project(0, 0, -1)[0]);
  expect(turn({ yaw: 170, pitch: 34 }, 100, 1000)).toEqual({ yaw: -155, pitch: PITCH.max });
  expect(turn({ yaw: 0, pitch: 34 }, 0, -1000).pitch).toBe(PITCH.min);
});
