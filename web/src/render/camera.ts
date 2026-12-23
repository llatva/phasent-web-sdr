/**
 * The camera of the 3D view. The spectrum's history is a box on a floor:
 * x is frequency, y is level, and z is time with the newest row at +depth.
 * The renderer draws with the matrix, and the page uses the same one to place
 * labels and to find the frequency under the pointer.
 */

/** The oldest row shown is this many rows back. */
export const ROWS_3D = 320;
/** From just above the floor to straight above. */
export const PITCH = { min: 8, max: 90 };
/** The picture may be stretched this much in one direction to fill the window. */
const STRETCH = 1.5;
/** Newest row in front, seen a little from the side. */
export const DEFAULT_ORBIT = { yaw: 18, pitch: 34 };

export interface Box {
  /** Half of the width and depth, and the full height. */
  x: number;
  y: number;
  z: number;
}

export interface Insets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Camera {
  box: Box;
  /** Column-major, from box to clip coordinates. */
  matrix: number[];
  /** Position in CSS pixels. */
  project(x: number, y: number, z: number): [number, number];
  /** Place on the floor under a point, as a fraction of the width: 0 to 1 inside the box. */
  across(px: number, py: number): number;
  /** Which of the two long sides (z) and short sides (x) face the viewer. */
  near: { x: 1 | -1; z: 1 | -1 };
}

/** Turns by a drag in pixels: the scene follows the hand. */
export function turn(from: { yaw: number; pitch: number }, dx: number, dy: number): { yaw: number; pitch: number } {
  const yaw = from.yaw + 0.35 * dx;
  return {
    yaw: yaw - 360 * Math.round(yaw / 360),
    pitch: Math.min(PITCH.max, Math.max(PITCH.min, from.pitch + 0.3 * dy)),
  };
}

export function camera(yaw: number, pitch: number, width: number, height: number, inset: Insets): Camera {
  const roomX = Math.max(1, width - inset.left - inset.right);
  const roomY = Math.max(1, height - inset.top - inset.bottom);
  // As wide as fits the window, so that the whole area is used.
  const box: Box = { x: Math.min(3.2, Math.max(0.6, (1.2 * roomX) / roomY)), y: 0.75, z: 1 };
  const [sy, cy] = [Math.sin((yaw * Math.PI) / 180), Math.cos((yaw * Math.PI) / 180)];
  const [sp, cp] = [Math.sin((pitch * Math.PI) / 180), Math.cos((pitch * Math.PI) / 180)];
  const radius = Math.hypot(box.x, box.y / 2, box.z);
  const far = 3.5 * radius;

  // Rows over (x, y, z, 1): right, up and distance, before fitting to the window.
  const h = box.y / 2;
  const right = [cy, 0, sy, 0];
  const up = [sy * sp, cp, -cy * sp, -h * cp];
  const w = [sy * cp, -sp, -cy * cp, far + h * sp];
  const dot = (r: number[], x: number, y: number, z: number) => r[0] * x + r[1] * y + r[2] * z + r[3];

  const [xs, ys]: [number[], number[]] = [[], []];
  for (const x of [-box.x, box.x])
    for (const y of [0, box.y])
      for (const z of [-box.z, box.z]) {
        const d = dot(w, x, y, z);
        xs.push(dot(right, x, y, z) / d);
        ys.push(dot(up, x, y, z) / d);
      }
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [fitX, fitY] = [roomX / (x1 - x0), roomY / (y1 - y0)];
  const scaleX = Math.min(fitX, STRETCH * fitY);
  const scaleY = Math.min(fitY, STRETCH * fitX);
  const midX = inset.left + roomX / 2 - (scaleX * (x0 + x1)) / 2;
  const midY = inset.top + roomY / 2 + (scaleY * (y0 + y1)) / 2;

  // Pixel positions times w; y points down.
  const px = right.map((v, k) => scaleX * v + midX * w[k]);
  const py = up.map((v, k) => -scaleY * v + midY * w[k]);
  const [zn, zf] = [far - 1.1 * radius, far + 1.1 * radius];
  const clip = [
    px.map((v, k) => (2 * v) / width - w[k]),
    py.map((v, k) => w[k] - (2 * v) / height),
    w.map((v, k) => (v * (zf + zn) - (k === 3 ? 2 * zf * zn : 0)) / (zf - zn)),
    w,
  ];

  /** x on the floor at a given z, from the horizontal position alone. */
  const xAt = (sx: number, z: number) => {
    const by = px[0] - sx * w[0];
    const rest = px[2] * z + px[3] - sx * (w[2] * z + w[3]);
    return -rest / (Math.abs(by) < 1e-6 ? 1e-6 : by);
  };
  const near = { x: sy <= 0 ? 1 : -1, z: cy >= 0 ? 1 : -1 } as Camera['near'];

  return {
    box,
    near,
    matrix: [0, 1, 2, 3].flatMap((c) => clip.map((row) => row[c])),
    project: (x, y, z) => {
      const d = dot(w, x, y, z);
      return [dot(px, x, y, z) / d, dot(py, x, y, z) / d];
    },
    across: (sx, sy) => {
      const [a, b, c] = [0, 2, 3].map((k) => px[k] - sx * w[k]);
      const [d, e, f] = [0, 2, 3].map((k) => py[k] - sy * w[k]);
      const det = a * e - b * d;
      let x = (b * f - c * e) / det;
      const z = (c * d - a * f) / det;
      // Beside the floor, use its nearest edge; above the horizon, the far one.
      if (!(w[0] * x + w[2] * z + w[3] > 0)) x = xAt(sx, -near.z * box.z);
      else if (Math.abs(z) > box.z) x = xAt(sx, Math.sign(z) * box.z);
      return Math.min(2, Math.max(-1, (x / box.x + 1) / 2));
    },
  };
}
