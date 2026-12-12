/**
 * THE BOARD, DRAWN. One WebGL2 draw call for the whole sphere: cells are real hexagonal
 * prisms, and each territory wears one picture projected across all of its cells, so more
 * attention means a larger picture rather than more copies of a small one.
 */

import type { GeoHexCell } from '@a0n/aeon-3d/geohex-wasm';
import { LAYER_SIZE } from './media';

export const MAX_ITEMS = 32;

export interface TerritoryFrame {
  /** Unit vector to the middle of the territory. */
  readonly center: readonly [number, number, number];
  /** Angular radius, radians. */
  readonly radius: number;
  readonly aspect: number;
  /** Raised height and brightness, 0..1. */
  readonly heat: number;
  readonly accent: readonly [number, number, number];
  readonly moving: boolean;
}

export interface BoardView {
  /** Column-major 4x4 view-projection. */
  readonly matrix: Float32Array;
  readonly eye: readonly [number, number, number];
  readonly width: number;
  readonly height: number;
  readonly focus: number;
}

const STATE_WIDTH = 64;

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
layout(location=0) in vec3 a_position;
layout(location=1) in ivec2 a_cell;
layout(location=2) in vec2 a_edge;
uniform mat4 u_matrix;
uniform highp sampler2D u_state;
uniform vec4 u_frame[${MAX_ITEMS}];
uniform vec4 u_look[${MAX_ITEMS}];
out vec3 v_unit;
out vec3 v_world;
out vec2 v_edge;
flat out ivec3 v_owner;
flat out float v_mix;
vec4 cell(int i) { return texelFetch(u_state, ivec2(i % ${STATE_WIDTH}, i / ${STATE_WIDTH}), 0); }
float lift(int owner) { return owner < 0 ? 0.0 : 0.022 + 0.05 * u_look[owner].y; }
void main() {
  vec4 here = cell(a_cell.x);
  int now = int(here.x);
  int before = int(here.y);
  v_owner = ivec3(now, before, int(cell(a_cell.y).x));
  v_mix = here.z;
  vec3 unit = a_position;
  float height = mix(lift(before), lift(now), here.z);
  height += 0.03 * sin(3.14159 * here.z) * float(now != before);
  v_unit = unit;
  v_edge = a_edge;
  v_world = unit * mix(1.0 + height, 0.985, a_edge.y);
  gl_Position = u_matrix * vec4(v_world, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray u_layers;
uniform vec4 u_frame[${MAX_ITEMS}];
uniform vec4 u_look[${MAX_ITEMS}];
uniform vec3 u_accent[${MAX_ITEMS}];
uniform vec3 u_eye;
uniform int u_focus;
in vec3 v_unit;
in vec3 v_world;
in vec2 v_edge;
flat in ivec3 v_owner;
flat in float v_mix;
out vec4 color;
const vec3 GLASS = vec3(0.030, 0.043, 0.072);

vec3 paint(int owner, vec3 unit) {
  int k = max(owner, 0);
  vec3 c = u_frame[k].xyz;
  // North is up, except at a pole, where "up" would be undefined.
  vec3 pole = abs(c.y) > 0.98 ? vec3(0.0, 0.0, -sign(c.y)) : vec3(0.0, 1.0, 0.0);
  vec3 right = normalize(cross(pole, c));
  vec3 up = cross(c, right);
  vec2 d = vec2(dot(unit, right), dot(unit, up));
  float s = length(d);
  // Equal distance on the sphere is equal distance in the picture.
  d *= s > 1e-4 ? atan(s, dot(unit, c)) / s : 1.0;
  float aspect = u_look[k].x;
  vec2 uv = d / (2.0 * u_frame[k].w) * vec2(aspect > 1.0 ? 1.0 / aspect : 1.0, aspect > 1.0 ? 1.0 : aspect);
  uv = vec2(0.5 + uv.x, 0.5 - uv.y);
  // A moving picture's smaller mip levels are stale, so it samples the full-size level only.
  vec2 dx = u_look[k].z > 0.5 ? vec2(0.0) : dFdx(uv);
  vec2 dy = u_look[k].z > 0.5 ? vec2(0.0) : dFdy(uv);
  vec3 picture = textureGrad(u_layers, vec3(uv, float(k)), dx, dy).rgb;
  return owner < 0 ? GLASS : picture;
}

void main() {
  int now = v_owner.x;
  vec3 normal = normalize(v_unit);
  vec3 view = normalize(u_eye - v_world);
  float facing = max(dot(normal, view), 0.0);
  vec3 base = mix(paint(v_owner.y, v_unit), paint(now, v_unit), smoothstep(0.0, 1.0, v_mix));
  int shown = now < 0 ? v_owner.y : now;
  vec3 tint = u_accent[max(shown, 0)];
  float rim = smoothstep(0.86, 0.97, v_edge.x);

  if (now < 0) {
    base += vec3(0.035, 0.055, 0.085) * rim;
  } else if (v_owner.z == now) {
    base *= 1.0 - 0.16 * smoothstep(0.93, 1.0, v_edge.x);
  } else {
    float strength = now == u_focus ? 1.0 : 0.62;
    base = mix(base, tint * (now == u_focus ? 1.45 : 1.0), rim * strength);
  }
  // A cell that just changed hands glows in its new owner's colour.
  if (v_owner.x != v_owner.y) base += tint * 0.5 * (1.0 - v_mix) * float(now >= 0);
  if (now >= 0 && now != u_focus) base *= 0.80 + 0.20 * u_look[now].y;
  base *= mix(1.0, 0.36, v_edge.y);
  base *= 0.42 + 0.58 * smoothstep(0.0, 0.5, facing);
  base += vec3(0.10, 0.17, 0.28) * pow(1.0 - facing, 4.0) * (1.0 - v_edge.y);
  color = vec4(base, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (shader === null) throw new Error('chamber: no shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error('chamber: ' + (gl.getShaderInfoLog(shader) ?? 'shader failed'));
  }
  return shader;
}

/** For each side of a cell, the cell on the other side of it. */
function acrossEdges(cells: readonly GeoHexCell[], cell: GeoHexCell): number[] {
  return cell.corners.map((corner, index) => {
    const next = cell.corners[(index + 1) % cell.corners.length]!;
    const middle = [corner[0] + next[0], corner[1] + next[1], corner[2] + next[2]];
    let best = -1;
    let bestDot = -Infinity;
    for (const other of cell.neighbors) {
      const center = cells[other]!.center;
      const dot = center[0] * middle[0]! + center[1] * middle[1]! + center[2] * middle[2]!;
      if (dot > bestDot) {
        bestDot = dot;
        best = other;
      }
    }
    return best;
  });
}

export class BoardRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vertexArray: WebGLVertexArrayObject;
  private readonly buffers: WebGLBuffer[] = [];
  private readonly layers: WebGLTexture;
  private readonly stateTexture: WebGLTexture;
  private readonly vertexCount: number;
  private readonly stateHeight: number;
  private readonly stateData: Float32Array;
  private readonly uniforms = new Map<string, WebGLUniformLocation | null>();
  private staleMips = false;

  /** Throws when the browser has no WebGL2; the caller shows the list instead. */
  constructor(canvas: HTMLCanvasElement, cells: readonly GeoHexCell[], itemCount: number) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
    if (gl === null) throw new Error('chamber: WebGL2 unavailable');
    this.gl = gl;
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('chamber: ' + (gl.getProgramInfoLog(program) ?? 'link failed'));
    }
    this.program = program;

    const floats: number[] = [];
    const indices: number[] = [];
    cells.forEach((cell, index) => {
      const across = acrossEdges(cells, cell);
      cell.corners.forEach((from, side) => {
        const to = cell.corners[(side + 1) % cell.corners.length]!;
        const put = (point: readonly [number, number, number], rim: number, foot: number): void => {
          floats.push(...point, rim, foot);
          indices.push(index, across[side]!);
        };
        put(cell.center, 0, 0);
        put(from, 1, 0);
        put(to, 1, 0);
        put(to, 1, 0);
        put(from, 1, 0);
        put(from, 1, 1);
        put(to, 1, 0);
        put(from, 1, 1);
        put(to, 1, 1);
      });
    });
    this.vertexCount = indices.length / 2;

    this.vertexArray = gl.createVertexArray();
    gl.bindVertexArray(this.vertexArray);
    const floatBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, floatBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(floats), gl.STATIC_DRAW);
    for (const [location, size, offset] of [[0, 3, 0], [2, 2, 12]] as const) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 20, offset);
    }
    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Int32Array(indices), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 2, gl.INT, 8, 0);
    gl.bindVertexArray(null);
    this.buffers.push(floatBuffer, indexBuffer);

    this.layers = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.layers);
    gl.texStorage3D(
      gl.TEXTURE_2D_ARRAY,
      Math.floor(Math.log2(LAYER_SIZE)) + 1,
      gl.RGBA8,
      LAYER_SIZE,
      LAYER_SIZE,
      Math.max(1, itemCount)
    );
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const sharper = gl.getExtension('EXT_texture_filter_anisotropic');
    if (sharper !== null) gl.texParameterf(gl.TEXTURE_2D_ARRAY, sharper.TEXTURE_MAX_ANISOTROPY_EXT, 4);

    this.stateHeight = Math.ceil(cells.length / STATE_WIDTH);
    this.stateData = new Float32Array(STATE_WIDTH * this.stateHeight * 4);
    this.stateTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.stateTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, STATE_WIDTH, this.stateHeight);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
  }

  private uniform(name: string): WebGLUniformLocation | null {
    let location = this.uniforms.get(name);
    if (location === undefined) {
      location = this.gl.getUniformLocation(this.program, name);
      this.uniforms.set(name, location);
    }
    return location;
  }

  upload(item: number, picture: HTMLCanvasElement, moving: boolean): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.layers);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, item, LAYER_SIZE, LAYER_SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    if (!moving) this.staleMips = true;
  }

  draw(
    view: BoardView,
    frames: readonly TerritoryFrame[],
    owner: Int32Array,
    before: Int32Array,
    progress: Float32Array
  ): void {
    const { gl } = this;
    for (let cell = 0; cell < owner.length; cell += 1) {
      this.stateData[cell * 4] = owner[cell]!;
      this.stateData[cell * 4 + 1] = before[cell]!;
      this.stateData[cell * 4 + 2] = progress[cell]!;
    }
    const frame = new Float32Array(MAX_ITEMS * 4);
    const look = new Float32Array(MAX_ITEMS * 4);
    const accents = new Float32Array(MAX_ITEMS * 3);
    frames.forEach((entry, item) => {
      frame.set([...entry.center, entry.radius], item * 4);
      look.set([entry.aspect, entry.heat, entry.moving ? 1 : 0, 0], item * 4);
      accents.set(entry.accent, item * 3);
    });

    gl.viewport(0, 0, view.width, view.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.stateTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, STATE_WIDTH, this.stateHeight, gl.RGBA, gl.FLOAT, this.stateData);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.layers);
    if (this.staleMips) {
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      this.staleMips = false;
    }
    gl.uniform1i(this.uniform('u_state'), 0);
    gl.uniform1i(this.uniform('u_layers'), 1);
    gl.uniformMatrix4fv(this.uniform('u_matrix'), false, view.matrix);
    gl.uniform3f(this.uniform('u_eye'), ...view.eye);
    gl.uniform1i(this.uniform('u_focus'), view.focus);
    gl.uniform4fv(this.uniform('u_frame'), frame);
    gl.uniform4fv(this.uniform('u_look'), look);
    gl.uniform3fv(this.uniform('u_accent'), accents);
    gl.bindVertexArray(this.vertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, this.vertexCount);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const { gl } = this;
    for (const buffer of this.buffers) gl.deleteBuffer(buffer);
    gl.deleteVertexArray(this.vertexArray);
    gl.deleteTexture(this.layers);
    gl.deleteTexture(this.stateTexture);
    gl.deleteProgram(this.program);
  }
}
