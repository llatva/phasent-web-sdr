import { createTexture, link } from './gl-util';
import type { RenderConfig } from '../shared/types';

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const WATERFALL = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D uLevels;  // rows of 2N bytes, wrapped over uLines lines
uniform highp sampler2D uCentres;  // stream centre of each row, relative to uRef
uniform sampler2D uGradient;
uniform int uN, uTexW, uLines, uRows, uHead, uCount;
uniform float uTop, uRowPx;        // device pixels from the canvas top
uniform float uF0, uHzPerPx, uRate, uMin, uMax, uCanvasH;
uniform vec3 uBackground;
out vec4 colour;

float level(int slot, int layer, int k) {
  int size = uN >> layer;
  int at = 2 * uN - 2 * size + clamp(k, 0, size - 1);
  return float(texelFetch(uLevels, ivec2(at % uTexW, slot * uLines + at / uTexW), 0).r);
}

void main() {
  int row = int((uCanvasH - gl_FragCoord.y - uTop) / uRowPx);
  colour = vec4(uBackground, 1.0);
  if (row >= uCount) return;
  int slot = (uHead - row + uRows) % uRows;
  float centre = texelFetch(uCentres, ivec2(slot, 0), 0).r;
  float n = float(uN);
  float perPx = uHzPerPx / uRate * n;
  float left = ((uF0 + (gl_FragCoord.x - 0.5) * uHzPerPx - centre) / uRate + 0.5) * n;
  if (left + perPx < 0.0 || left > n) return;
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
  float db = v * 0.625 - 160.0;
  colour = vec4(texture(uGradient, vec2((db - uMin) / (uMax - uMin) * 0.99609 + 0.00195, 0.5)).rgb, 1.0);
}`;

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

/** Headroom above the waterfall's range, so that peaks stay visible. */
const TRACE_HEADROOM_DB = 10;

/** Owns every GPU resource. Rebuilt from scratch after a lost context. */
export class Scene {
  private readonly waterfall;
  private readonly trace;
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
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.levels!);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.centres!);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.gradient);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(w.at('uLevels'), 0);
    gl.uniform1i(w.at('uCentres'), 1);
    gl.uniform1i(w.at('uGradient'), 2);
    gl.uniform1i(w.at('uN'), this.n);
    gl.uniform1i(w.at('uTexW'), this.texW);
    gl.uniform1i(w.at('uLines'), this.lines);
    gl.uniform1i(w.at('uRows'), this.rows);
    gl.uniform1i(w.at('uHead'), this.head);
    gl.uniform1i(w.at('uCount'), this.count);
    gl.uniform1f(w.at('uTop'), top);
    gl.uniform1f(w.at('uRowPx'), Math.max(1, Math.round(dpr)));
    gl.uniform1f(w.at('uF0'), o.f0 - this.ref);
    gl.uniform1f(w.at('uHzPerPx'), (o.f1 - o.f0) / width);
    gl.uniform1f(w.at('uRate'), o.rate);
    gl.uniform1f(w.at('uMin'), o.min);
    gl.uniform1f(w.at('uMax'), o.max);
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
    gl.uniform1f(t.at('uMax'), o.max + TRACE_HEADROOM_DB);
    gl.uniform1f(t.at('uDpr'), dpr);
    gl.uniform1i(t.at('uWidth'), width);
    gl.uniform1i(t.at('uPeak'), config.peakHold ? 1 : 0);
    gl.uniform3f(t.at('uBackground'), ...config.background);
    gl.uniform3f(t.at('uTrace'), ...config.trace);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
