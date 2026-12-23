import { createTexture, link } from './gl-util';
import { ROWS_3D } from './camera';
import { HEADROOM_DB, type RenderConfig, type Scene3d } from '../shared/types';

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Level of a range of bins in a row; shared by the flat waterfall and the 3D surface. */
const ROW = `
uniform highp usampler2D uLevels;  // rows of 2N bytes, wrapped over uLines lines
uniform highp sampler2D uCentres;  // stream centre of each row, relative to uRef
uniform int uN, uTexW, uLines, uRows, uHead, uCount;
uniform float uRate;

float level(int slot, int layer, int k) {
  int size = uN >> layer;
  int at = 2 * uN - 2 * size + clamp(k, 0, size - 1);
  return float(texelFetch(uLevels, ivec2(at % uTexW, slot * uLines + at / uTexW), 0).r);
}

/** Bin at a frequency relative to uRef. Outside 0 to uN there is no data. */
float binAt(int slot, float f) {
  return ((f - texelFetch(uCentres, ivec2(slot, 0), 0).r) / uRate + 0.5) * float(uN);
}

/** Highest level in dBFS from a bin position on, over perPx bins. */
float dbAt(int slot, float left, float perPx) {
  float v;
  if (perPx <= 1.0) {
    float c = max(left + 0.5 * perPx, 0.0);
    v = mix(level(slot, 0, int(c)), level(slot, 0, int(c) + 1), fract(c));
  } else {
    // Largest layer whose cells are no wider than a pixel: at most 3 reads.
    int layer = int(floor(log2(perPx)));
    float cell = float(1 << layer);
    int a = int(max(left, 0.0) / cell);
    int b = int(max(left + perPx - 0.001, 0.0) / cell);
    v = level(slot, layer, a);
    for (int k = a + 1; k <= b; k++) v = max(v, level(slot, layer, k));
  }
  return v * 0.625 - 160.0;
}
`;

const GRADIENT = `
uniform sampler2D uGradient;
uniform float uMin, uMax;
vec3 gradient(float db) {
  return texture(uGradient, vec2((db - uMin) / (uMax - uMin) * 0.99609 + 0.00195, 0.5)).rgb;
}
`;

const WATERFALL = `#version 300 es
precision highp float;
precision highp int;
${ROW}${GRADIENT}
uniform float uTop, uRowPx;        // device pixels from the canvas top
uniform float uF0, uHzPerPx, uCanvasH;
uniform vec3 uBackground;
out vec4 colour;

void main() {
  int row = int((uCanvasH - gl_FragCoord.y - uTop) / uRowPx);
  colour = vec4(uBackground, 1.0);
  if (row >= uCount) return;
  int slot = (uHead - row + uRows) % uRows;
  float perPx = uHzPerPx / uRate * float(uN);
  float left = binAt(slot, uF0 + (gl_FragCoord.x - 0.5) * uHzPerPx);
  if (left + perPx < 0.0 || left > float(uN)) return;
  colour = vec4(gradient(dbAt(slot, left, perPx)), 1.0);
}`;

/**
 * One strip of the surface per instance, between two rows. The walls below its
 * edges are single strips: newest row, oldest row, left and right.
 */
const SURFACE_VERTEX = `#version 300 es
precision highp float;
precision highp int;
${ROW}
uniform mat4 uMatrix;
uniform vec3 uBox;
uniform int uColumns, uDepth, uWall;  // wall 0 is the surface itself
uniform float uF0, uSpan, uFloor, uCeiling;
out float vDb, vAcross, vAge, vWall, vInside;

void main() {
  int side = gl_VertexID & 1;
  int along = gl_VertexID >> 1;
  int last = min(uCount, uDepth) - 1;
  int row = uWall == 0 ? gl_InstanceID + side : uWall == 1 ? 0 : uWall == 2 ? last : along;
  int slot = (uHead - row + uRows) % uRows;
  float u = uWall == 3 ? 0.0 : uWall == 4 ? 1.0 : float(along) / float(uColumns - 1);
  float perColumn = uSpan / float(uColumns - 1) / uRate * float(uN);
  float bin = binAt(slot, uF0 + u * uSpan);
  vInside = bin < -0.5 || bin > float(uN) + 0.5 ? 0.0 : 1.0;
  vDb = dbAt(slot, bin - 0.5 * perColumn, perColumn);
  vAcross = u;
  vAge = float(row) / float(uDepth - 1);
  bool foot = uWall > 0 && side == 0;
  vWall = foot ? 1.0 : 0.0;
  float y = clamp((vDb - uFloor) / (uCeiling - uFloor), 0.0, 1.0);
  if (foot) y = 0.0;
  gl_Position = uMatrix * vec4((2.0 * u - 1.0) * uBox.x, y * uBox.y, (1.0 - 2.0 * vAge) * uBox.z, 1.0);
}`;

const SURFACE = `#version 300 es
precision highp float;
${GRADIENT}
uniform vec3 uBackground, uDialColour, uPlain;
uniform vec2 uPassband;
uniform float uDial, uHover, uCarrier;  // fractions of the width; outside 0 to 1 when not shown
uniform float uDpr;
in float vDb, vAcross, vAge, vWall, vInside;
out vec4 colour;

float line(float at, float width) {
  // On the side walls the position does not change; there is nothing to mark.
  float slope = fwidth(vAcross);
  if (slope < 1e-7) return 0.0;
  float d = abs(vAcross - at) / slope;
  return 1.0 - smoothstep(0.5 * width * uDpr, 0.5 * width * uDpr + 1.0, d);
}

void main() {
  if (vInside < 0.999) discard;
  vec3 c = gradient(vDb);
  // White peaks would vanish against a light background.
  float light = step(0.5, dot(uBackground, vec3(0.3, 0.6, 0.1)));
  c *= 1.0 - 0.3 * light * smoothstep(0.75, 1.0, (vDb - uMin) / (uMax - uMin));
  // The wall fades downwards, and old rows fade a little into the distance.
  c = mix(c, uBackground, 0.75 * vWall);
  c = mix(c, uBackground, 0.35 * vAge * vAge);
  float in_ = step(uPassband.x, vAcross) * step(vAcross, uPassband.y);
  c = mix(c, uPlain, 0.16 * in_);
  if (fract(vAge * 40.0) < 0.55) c = mix(c, uPlain, 0.8 * line(uCarrier, 1.0));
  c = mix(c, uDialColour, 0.9 * line(uDial, 1.5));
  c = mix(c, uPlain, 0.75 * line(uHover, 1.0));
  colour = vec4(c, 1.0);
}`;

/** Copies the smoothed 3D picture to the canvas. */
const COPY = `#version 300 es
precision highp float;
uniform sampler2D uPicture;
out vec4 colour;
void main() { colour = vec4(texelFetch(uPicture, ivec2(gl_FragCoord.xy), 0).rgb, 1.0); }`;

const TRACE = `#version 300 es
precision highp float;
uniform highp sampler2D uColumns;  // average and peak in dBFS, one per pixel
uniform float uCanvasH, uHeight, uMin, uMax, uDpr;
uniform int uWidth;
uniform bool uPeak;
uniform vec3 uBackground, uTrace;
out vec4 colour;

float yOf(float db) { return (uMax - db) / (uMax - uMin) * uHeight; }
vec2 at(int x) { return texelFetch(uColumns, ivec2(clamp(x, 0, uWidth - 1), 0), 0).rg; }

// Coverage of a line through the pixel centres, joined to both neighbours.
float line(float y, float l, float c, float r) {
  float lo = min(c, min(0.5 * (c + l), 0.5 * (c + r)));
  float hi = max(c, max(0.5 * (c + l), 0.5 * (c + r)));
  float d = max(max(lo - y, y - hi), 0.0);
  return 1.0 - smoothstep(0.35 * uDpr, 0.35 * uDpr + 1.0, d);
}

void main() {
  int x = int(gl_FragCoord.x);
  float y = uCanvasH - gl_FragCoord.y;
  vec2 l = at(x - 1), c = at(x), r = at(x + 1);
  float yc = yOf(c.x);
  vec3 col = uBackground;
  if (y > yc) col = mix(col, uTrace, 0.32 * (1.0 - (y - yc) / uHeight) + 0.05);
  if (uPeak) col = mix(col, uTrace, 0.45 * line(y, yOf(l.y), yOf(c.y), yOf(r.y)));
  col = mix(col, uTrace, line(y, yOf(l.x), yc, yOf(r.x)));
  colour = vec4(col, 1.0);
}`;

/** Owns every GPU resource. Rebuilt from scratch after a lost context. */
export class Scene {
  private readonly waterfall;
  private readonly trace;
  private surface: ReturnType<typeof link> | undefined;
  private copy: ReturnType<typeof link> | undefined;
  /** Smoothed drawing with depth, kept only while the 3D view is on. */
  private target: { width: number; height: number; drawn: WebGLFramebuffer; picture: WebGLFramebuffer; texture: WebGLTexture; buffers: WebGLRenderbuffer[] } | undefined;
  private readonly gradient: WebGLTexture;
  private readonly columns: WebGLTexture;
  private levels: WebGLTexture | undefined;
  private centres: WebGLTexture | undefined;
  private texW = 0;
  private lines = 0;
  private rows = 0;
  private n = 0;
  private head = 0;
  private count = 0;
  private ref = 0;
  private rowHz = new Float64Array(0);
  private rowOffset = new Float32Array(0);
  private columnsWidth = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.waterfall = link(gl, VERTEX, WATERFALL);
    this.trace = link(gl, VERTEX, TRACE);
    this.gradient = createTexture(gl, gl.LINEAR);
    this.columns = createTexture(gl, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindVertexArray(gl.createVertexArray());
  }

  /** Allocates history for an FFT size; clears it if the size is unchanged. */
  setFftSize(n: number): void {
    const gl = this.gl;
    this.count = 0;
    if (n === this.n) return;
    this.n = n;
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.texW = Math.min(2 * n, 8192, max);
    this.lines = (2 * n) / this.texW;
    this.rows = Math.min(2048, Math.floor(Math.min(8192, max) / this.lines));
    this.head = 0;
    gl.deleteTexture(this.levels ?? null);
    gl.deleteTexture(this.centres ?? null);
    this.levels = createTexture(gl, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8UI, this.texW, this.rows * this.lines);
    this.centres = createTexture(gl, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, this.rows, 1);
    this.rowHz = new Float64Array(this.rows);
    this.rowOffset = new Float32Array(this.rows);
  }

  /** Rows of history that fit. */
  get capacity(): number {
    return this.rows;
  }

  clear(): void {
    this.count = 0;
  }

  setGradient(rgba: Uint8Array): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.gradient);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  }

  addRow(levels: Uint8Array, centreHz: number): void {
    const gl = this.gl;
    this.head = (this.head + 1) % this.rows;
    this.count = Math.min(this.count + 1, this.rows);
    gl.bindTexture(gl.TEXTURE_2D, this.levels!);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.head * this.lines, this.texW, this.lines, gl.RED_INTEGER, gl.UNSIGNED_BYTE, levels);
    this.rowHz[this.head] = centreHz;
    gl.bindTexture(gl.TEXTURE_2D, this.centres!);
    if (Math.abs(centreHz - this.ref) > 200_000) {
      // Offsets are 32-bit floats: move the reference to keep them exact.
      this.ref = centreHz;
      for (let k = 0; k < this.rows; k++) this.rowOffset[k] = this.rowHz[k] - this.ref;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.rows, 1, gl.RED, gl.FLOAT, this.rowOffset);
    } else {
      this.rowOffset[this.head] = centreHz - this.ref;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, this.head, 0, 1, 1, gl.RED, gl.FLOAT, this.rowOffset, this.head);
    }
  }

  private bindHistory(p: ReturnType<typeof link>, o: { rate: number; min: number; max: number }): void {
    const gl = this.gl;
    for (const [unit, name, texture] of [[0, 'uLevels', this.levels!], [1, 'uCentres', this.centres!], [2, 'uGradient', this.gradient]] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(p.at(name), unit);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(p.at('uN'), this.n);
    gl.uniform1i(p.at('uTexW'), this.texW);
    gl.uniform1i(p.at('uLines'), this.lines);
    gl.uniform1i(p.at('uRows'), this.rows);
    gl.uniform1i(p.at('uHead'), this.head);
    gl.uniform1i(p.at('uCount'), this.count);
    gl.uniform1f(p.at('uRate'), o.rate);
    gl.uniform1f(p.at('uMin'), o.min);
    gl.uniform1f(p.at('uMax'), o.max);
  }

  release3d(): void {
    if (!this.target) return;
    const gl = this.gl;
    gl.deleteFramebuffer(this.target.drawn);
    gl.deleteFramebuffer(this.target.picture);
    gl.deleteTexture(this.target.texture);
    this.target.buffers.forEach((b) => gl.deleteRenderbuffer(b));
    this.target = undefined;
  }

  private target3d(width: number, height: number) {
    if (this.target?.width === width && this.target.height === height) return this.target;
    this.release3d();
    const gl = this.gl;
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
    const drawn = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, drawn);
    const buffers = ([[gl.RGBA8, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]] as const).map(([format, attachment]) => {
      const b = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, b);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, b);
      return b;
    });
    const picture = gl.createFramebuffer();
    const texture = createTexture(gl, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, picture);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return (this.target = { width, height, drawn, picture, texture, buffers });
  }

  /** The history as a landscape over the whole canvas. */
  draw3d(o: {
    width: number;
    height: number;
    dpr: number;
    f0: number;
    f1: number;
    rate: number;
    min: number;
    max: number;
    config: RenderConfig;
    scene: Scene3d;
  }): void {
    const { gl } = this;
    const { width, height, dpr, config, scene } = o;
    const s = (this.surface ??= link(gl, SURFACE_VERTEX, SURFACE));
    const copy = (this.copy ??= link(gl, VERTEX, COPY));
    const target = this.target3d(width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.drawn);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, width, height);
    gl.clearColor(...config.background, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const rows = Math.min(this.count, ROWS_3D);
    if (rows > 1) {
      // A column for every two pixels: finer than that is not visible.
      const columns = Math.round(Math.min(720, Math.max(64, width / dpr / 2)));
      const across = (hz: number | null) => (hz === null ? -9 : (hz - o.f0) / (o.f1 - o.f0));
      gl.useProgram(s.program);
      this.bindHistory(s, o);
      gl.uniformMatrix4fv(s.at('uMatrix'), false, scene.matrix);
      gl.uniform3f(s.at('uBox'), scene.box.x, scene.box.y, scene.box.z);
      gl.uniform1i(s.at('uColumns'), columns);
      gl.uniform1i(s.at('uDepth'), ROWS_3D);
      gl.uniform1f(s.at('uF0'), o.f0 - this.ref);
      gl.uniform1f(s.at('uSpan'), o.f1 - o.f0);
      gl.uniform1f(s.at('uFloor'), o.min);
      gl.uniform1f(s.at('uCeiling'), o.max + HEADROOM_DB);
      gl.uniform3f(s.at('uBackground'), ...config.background);
      gl.uniform3f(s.at('uDialColour'), ...scene.dialColour);
      gl.uniform3f(s.at('uPlain'), ...scene.plainColour);
      gl.uniform2f(s.at('uPassband'), across(scene.passband[0]), across(scene.passband[1]));
      gl.uniform1f(s.at('uDial'), across(scene.dial));
      gl.uniform1f(s.at('uHover'), across(scene.hover));
      gl.uniform1f(s.at('uCarrier'), across(scene.carrier));
      gl.uniform1f(s.at('uDpr'), dpr);
      gl.uniform1i(s.at('uWall'), 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * columns, rows - 1);
      for (const [wall, length] of [[1, columns], [2, columns], [3, rows], [4, rows]]) {
        gl.uniform1i(s.at('uWall'), wall);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 2 * length);
      }
    }
    gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.drawn);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.picture);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(copy.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.uniform1i(copy.at('uPicture'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  draw(o: {
    width: number;
    height: number;
    dpr: number;
    f0: number;
    f1: number;
    rate: number;
    min: number;
    max: number;
    config: RenderConfig;
    columns: Float32Array;
  }): void {
    const { gl } = this;
    const { width, height, dpr, config } = o;
    const traceH = Math.round(config.traceHeight * dpr);
    const top = traceH + Math.round(config.scaleHeight * dpr);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, width, height);
    gl.clearColor(...config.background, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);

    const w = this.waterfall;
    gl.useProgram(w.program);
    gl.scissor(0, 0, width, Math.max(0, height - top));
    this.bindHistory(w, o);
    gl.uniform1f(w.at('uTop'), top);
    gl.uniform1f(w.at('uRowPx'), Math.max(1, Math.round(dpr)));
    gl.uniform1f(w.at('uF0'), o.f0 - this.ref);
    gl.uniform1f(w.at('uHzPerPx'), (o.f1 - o.f0) / width);
    gl.uniform1f(w.at('uCanvasH'), height);
    gl.uniform3f(w.at('uBackground'), ...config.waterfallBackground);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (traceH <= 0 || this.count === 0) return;
    const t = this.trace;
    gl.useProgram(t.program);
    gl.scissor(0, height - traceH, width, traceH);
    gl.bindTexture(gl.TEXTURE_2D, this.columns);
    if (this.columnsWidth !== width) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, width, 1, 0, gl.RG, gl.FLOAT, o.columns);
      this.columnsWidth = width;
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, 1, gl.RG, gl.FLOAT, o.columns);
    gl.uniform1i(t.at('uColumns'), 0);
    gl.uniform1f(t.at('uCanvasH'), height);
    gl.uniform1f(t.at('uHeight'), traceH);
    gl.uniform1f(t.at('uMin'), o.min);
    gl.uniform1f(t.at('uMax'), o.max + HEADROOM_DB);
    gl.uniform1f(t.at('uDpr'), dpr);
    gl.uniform1i(t.at('uWidth'), width);
    gl.uniform1i(t.at('uPeak'), config.peakHold ? 1 : 0);
    gl.uniform3f(t.at('uBackground'), ...config.background);
    gl.uniform3f(t.at('uTrace'), ...config.trace);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
