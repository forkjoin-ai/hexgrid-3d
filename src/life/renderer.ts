/**
 * THE BOARD, DRAWN. One draw call: cells are real hexagonal prisms, and each territory wears
 * one picture projected across all of its cells, so more attention means a larger picture
 * rather than more copies of a small one. Where a territory stands above its neighbour the
 * picture folds over the rim and down the side, mirrored and at the same scale, the way a
 * canvas is wrapped round its frame: the edges are made of the picture too.
 */

import { FILM_COLOURS, FILM_INDEX, FILM_MAX_NM, FILM_STEPS } from './film';
import { LAYER_SIZE, type ChamberFinish } from './media';
import { HORIZON, KNOT_LUT_SIZE, PLACE_GLSL, type Pose } from './pose';
import type { Wall } from './wall';

export const MAX_ITEMS = 32;

export interface TerritoryFrame {
  /** Unit vector to the middle of the territory on the sphere. */
  readonly center: readonly [number, number, number];
  /** Angular radius, radians. */
  readonly radius: number;
  /** The same territory on the wall: x, y, radius. */
  readonly wall: readonly [number, number, number];
  /** The same territory on the knot chart: x, y, radius. */
  readonly knotWall: readonly [number, number, number];
  readonly aspect: number;
  /** Raised height and brightness, 0..1. */
  readonly heat: number;
  readonly accent: readonly [number, number, number];
  readonly moving: boolean;
  /** A picture keeps its own colours; a card takes on the finish. */
  readonly picture: boolean;
}

export interface BoardView extends Pose {
  readonly width: number;
  readonly height: number;
  readonly focus: number;
  /** Whose neighbours are in force: 0 the sphere's, 1 the wall's, 2 the ring's, 3 the knot's. */
  readonly ground: 0 | 1 | 2 | 3;
  readonly finish: ChamberFinish;
  readonly restrained?: boolean;
  /** Seconds, for the slow flow of the film. */
  readonly time: number;
}

export interface BoardSheet {
  readonly wall: Wall;
  /** Cells sharing each side of a cell on the sphere, in step with the wall's sides. */
  readonly across: ReadonlyArray<readonly number[]>;
  /** Centre of each cell: longitude, latitude, wall x, wall y. */
  readonly middles: ReadonlyArray<readonly [number, number, number, number]>;
  /** The same cells laid out for the knot sleeve. */
  readonly knot?: Wall;
}

const STATE_WIDTH = 64;
const BLUE_GLASS: readonly [number, number, number] = [0.03, 0.043, 0.072];
const BLUE_CATCH: readonly [number, number, number] = [0.045, 0.075, 0.125];
const CLEAR_GLASS: readonly [number, number, number] = [0.037, 0.037, 0.041];
const CLEAR_CATCH: readonly [number, number, number] = [0.075, 0.075, 0.08];

const SHARED = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray u_layers;
uniform vec4 u_frame[${MAX_ITEMS}];
uniform vec4 u_wall[${MAX_ITEMS}];
uniform vec4 u_look[${MAX_ITEMS}];
uniform vec2 u_period;
uniform vec4 u_wallKnot[${MAX_ITEMS}];
uniform vec2 u_knotPeriod;
uniform float u_knot;
uniform float u_knotTube;
uniform mat3 u_knotTurn;

vec2 fit(vec2 d, float radius, float aspect) {
  vec2 uv = d / (2.0 * radius) * vec2(aspect > 1.0 ? 1.0 / aspect : 1.0, aspect > 1.0 ? 1.0 : aspect);
  return vec2(0.5 + uv.x, 0.5 - uv.y);
}
vec2 onSphere(int k, vec3 unit) {
  vec3 c = u_frame[k].xyz;
  // North is up, except at a pole, where "up" would be undefined.
  vec3 pole = abs(c.y) > 0.98 ? vec3(0.0, 0.0, -sign(c.y)) : vec3(0.0, 1.0, 0.0);
  vec3 right = normalize(cross(pole, c));
  vec3 up = cross(c, right);
  vec2 d = vec2(dot(unit, right), dot(unit, up));
  float s = length(d);
  // Equal distance on the sphere is equal distance in the picture.
  d *= s > 1e-4 ? atan(s, dot(unit, c)) / s : 1.0;
  return fit(d, u_frame[k].w, u_look[k].x);
}
vec2 onWall(int k, vec2 at) {
  // The short way round: on the ring a picture may lie across the place where the edges meet.
  vec2 d = at - u_wall[k].xy;
  return fit(d - u_period * floor(d / u_period + 0.5), u_wall[k].z, u_look[k].x);
}
vec2 onKnot(int k, vec2 at) {
  vec2 d = at - u_wallKnot[k].xy;
  return fit(d - u_knotPeriod * floor(d / u_knotPeriod + 0.5), u_wallKnot[k].z, u_look[k].x);
}
`;

const VERTEX_STATE = `
uniform mat4 u_matrix;
uniform highp sampler2D u_state;
vec4 cell(int i) { return texelFetch(u_state, ivec2(i % ${STATE_WIDTH}, i / ${STATE_WIDTH}), 0); }
float lift(int owner) { return owner < 0 ? 0.0 : 0.026 + 0.068 * u_look[owner].y; }
vec3 unitOf(vec2 a) { return vec3(cos(a.y) * sin(a.x), sin(a.y), cos(a.y) * cos(a.x)); }
${PLACE_GLSL}`;

const VERTEX = `${SHARED}${VERTEX_STATE}
layout(location=0) in vec4 a_sheet;
layout(location=1) in ivec4 a_cell;
layout(location=2) in vec2 a_edge;
// One unit of length from this side towards the middle of the cell, at both addresses.
layout(location=3) in vec4 a_inward;
// The same corner and inward direction on the knot chart (corner x,y; fold x,y).
layout(location=4) in vec4 a_knot;
layout(location=5) in int a_knotCell;
uniform int u_ground;
out vec3 v_unit;
out vec2 v_wall;
out vec2 v_knot;
out vec3 v_normal;
out vec3 v_world;
out vec2 v_edge;
flat out ivec3 v_owner;
flat out float v_mix;
out float v_open;
void main() {
  vec4 here = cell(a_cell.x);
  int now = int(here.x);
  int before = int(here.y);
  int beside = u_ground == 0 ? a_cell.y : u_ground == 1 ? a_cell.z : u_ground == 2 ? a_cell.w : a_knotCell;
  v_owner = ivec3(now, before, beside < 0 ? -1 : int(cell(beside).x));
  v_mix = here.z;
  float height = mix(lift(before), lift(now), here.z);
  height += 0.03 * sin(3.14159 * here.z) * float(now != before);
  vec3 atN;
  vec3 normalN;
  float sizeN;
  float openN;
  place(a_sheet, atN, normalN, sizeN, openN);
  vec3 atK;
  vec3 normalK;
  float sizeK;
  float openK;
  placeKnot(a_knot, atK, normalK, sizeK, openK);
  float k = u_knot;
  vec3 at = mix(atN, atK, k);
  vec3 normal = normalize(mix(normalN, normalK, k));
  float size = mix(sizeN, sizeK, k);
  v_open = mix(openN, openK, k);
  v_normal = normal;
  vec4 worn = a_sheet + a_inward * (height + 0.015) * a_edge.y;
  v_unit = unitOf(worn.xy);
  v_wall = worn.zw;
  v_knot = a_knot.xy + a_knot.zw * (height + 0.015) * a_edge.y;
  v_edge = a_edge;
  v_world = at + normal * mix(height, -0.015, a_edge.y) * size;
  gl_Position = u_matrix * vec4(v_world, 1.0);
}`;

const FRAGMENT = `${SHARED}
uniform vec3 u_accent[${MAX_ITEMS}];
uniform vec3 u_eye;
uniform int u_focus;
uniform float u_skin;
uniform sampler2D u_film;
uniform float u_sheen;
uniform float u_time;
uniform vec3 u_glass;
uniform float u_restrained;
// The colour of light caught on an edge.
uniform vec3 u_catch;
const float HORIZON = ${HORIZON.toFixed(3)};
in vec3 v_unit;
in vec2 v_wall;
in vec2 v_knot;
in vec3 v_normal;
in vec3 v_world;
in vec2 v_edge;
flat in ivec3 v_owner;
flat in float v_mix;
in float v_open;
out vec4 color;

vec3 look(int k, vec2 uv) {
  // A moving picture's smaller mip levels are stale, so it samples the full-size level only.
  bool moving = u_look[k].z > 0.5;
  vec2 dx = moving ? vec2(0.0) : dFdx(uv);
  vec2 dy = moving ? vec2(0.0) : dFdy(uv);
  return textureGrad(u_layers, vec3(uv, float(k)), dx, dy).rgb;
}
// THIN FILM. Light off the front and the back of a film is out of step by its thickness along the
// path it took, so colour goes with thickness and with the angle it is seen at. The film has
// drained: thin at the top, thick at the bottom, and a little thicker towards a cell's rim.
vec3 film(float facing) {
  float inside = sqrt(1.0 - (1.0 - facing * facing) / (${FILM_INDEX} * ${FILM_INDEX}));
  vec3 p = v_world;
  float flow = sin(2.6 * p.x + 1.9 * p.z + 1.6 * sin(1.7 * p.y + 0.11 * u_time) - 0.07 * u_time);
  float nm = 330.0 - 210.0 * tanh(0.9 * p.y) + 75.0 * flow + 55.0 * v_edge.x * v_edge.x;
  return texture(u_film, vec2(nm * inside / ${FILM_MAX_NM}.0, 0.5)).rgb;
}
vec3 paint(int owner) {
  int k = max(owner, 0);
  vec3 normalPicture = mix(look(k, onSphere(k, v_unit)), look(k, onWall(k, v_wall)), u_skin);
  vec3 picture = mix(normalPicture, look(k, onKnot(k, v_knot)), u_knot);
  return owner < 0 ? u_glass : picture;
}

void main() {
  if (v_open < HORIZON) discard;
  int now = v_owner.x;
  vec3 normal = normalize(v_normal);
  vec3 view = normalize(u_eye - v_world);
  float facing = max(dot(normal, view), 0.0);
  vec3 base = mix(paint(v_owner.y), paint(now), smoothstep(0.0, 1.0, v_mix));
  int shown = now < 0 ? v_owner.y : now;
  vec3 tint = u_accent[max(shown, 0)];
  float side = step(0.001, v_edge.y);
  float rim = smoothstep(0.86, 0.97, v_edge.x) * (1.0 - side);

  if (now < 0) {
    base += u_catch * 0.7 * rim;
  } else if (v_owner.z == now) {
    base *= 1.0 - 0.16 * smoothstep(0.93, 1.0, v_edge.x);
  } else {
    // The fold catches the light in the picture's own colours; the accent only says whose it is.
    float held = now == u_focus ? 1.0 : 0.0;
    base *= 1.0 + (0.30 + 0.25 * held) * rim;
    base = mix(base, tint, (0.05 + 0.12 * held + u_restrained * 0.30) * rim);
  }
  // A cell that just changed hands glows in its new owner's colour.
  if (v_owner.x != v_owner.y) base += tint * 0.28 * (1.0 - v_mix) * float(now >= 0);
  if (now >= 0 && now != u_focus) base *= 0.80 + 0.20 * u_look[now].y;
  base *= mix(1.0, mix(0.84, 0.46, v_edge.y), side);
  base *= 0.42 + 0.58 * smoothstep(0.0, 0.5, facing);
  base += u_catch * pow(1.0 - facing, 4.0) * (1.0 - v_edge.y);
  if (u_sheen > 0.0) {
    // Strongest at a glance and on edges; over a picture, hardly there when seen straight on.
    float bare = now < 0 ? 1.0 : 1.0 - u_look[now].w;
    float edge = now >= 0 && v_owner.z != now ? rim : 0.35 * rim * bare;
    float sheen = mix(0.015, 0.085, bare) + 0.55 * pow(1.0 - facing, 2.5) * mix(0.6, 1.0, bare) + 0.42 * edge + 0.12 * side;
    base = 1.0 - (1.0 - clamp(base, 0.0, 1.0)) * (1.0 - u_sheen * sheen * film(facing));
  }
  // What is very far away fades out instead of ending.
  color = vec4(base, 1.0) * smoothstep(HORIZON, 0.16, v_open);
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

function link(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error('chamber: ' + (gl.getProgramInfoLog(program) ?? 'link failed'));
  }
  return program;
}

export class BoardRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly vertexArray: WebGLVertexArrayObject;
  private readonly buffers: WebGLBuffer[] = [];
  private readonly layers: WebGLTexture;
  private readonly stateTexture: WebGLTexture;
  private readonly filmTexture: WebGLTexture;
  private readonly vertexCount: number;
  private readonly stateHeight: number;
  private readonly stateData: Float32Array;
  private readonly uniforms = new Map<string, WebGLUniformLocation | null>();
  private staleMips = false;
  private readonly period: readonly [number, number];
  private readonly knotPeriod: readonly [number, number];
  private readonly knotLutTexture: WebGLTexture;

  /** Throws when the browser has no WebGL2; the caller shows the list instead. */
  constructor(canvas: HTMLCanvasElement, sheet: BoardSheet, itemCount: number) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
    if (gl === null) throw new Error('chamber: WebGL2 unavailable');
    this.gl = gl;
    this.program = link(gl, VERTEX, FRAGMENT);
    const { wall, across, middles, knot } = sheet;
    this.period = wall.ring.period;
    this.knotPeriod = knot === undefined ? [1, 1] : knot.ring.period;

    const floats: number[] = [];
    const knotFloats: number[] = [];
    const knotCells: number[] = [];
    const indices: number[] = [];
    middles.forEach((middle, index) => {
      const ring = wall.corners[index]!.map((flat, at) => [...wall.sphereCorners[index]![at]!, ...flat]);
      const knotRing = knot === undefined ? null : knot.corners[index]!;
      const knotMiddle = knot === undefined ? ([0, 0] as const) : knot.topology.centers[index]!;
      const knotAcross = knot === undefined ? null : knot.ringAcross[index]!;
      ring.forEach((from, side) => {
        const to = ring[(side + 1) % 6]!;
        const inward = middle.map((value, axis) => value - (from[axis]! + to[axis]!) / 2);
        const onBall = Math.hypot(inward[0]! * Math.cos(middle[1]), inward[1]!);
        const onFlat = Math.hypot(inward[2]!, inward[3]!);
        const fold = inward.map((value, axis) => value / (axis < 2 ? onBall : onFlat));
        const knotFrom = knotRing === null ? ([0, 0] as const) : knotRing[side]!;
        const knotTo = knotRing === null ? ([0, 0] as const) : knotRing[(side + 1) % 6]!;
        const knotIn = [
          knotMiddle[0] - (knotFrom[0] + knotTo[0]) / 2,
          knotMiddle[1] - (knotFrom[1] + knotTo[1]) / 2,
        ];
        const knotLength = Math.hypot(knotIn[0]!, knotIn[1]!) || 1;
        const knotFold = [knotIn[0]! / knotLength, knotIn[1]! / knotLength];
        const put = (point: readonly number[], rim: number, foot: number, knotPoint: readonly [number, number]): void => {
          floats.push(...point, rim, foot, ...fold);
          knotFloats.push(knotPoint[0], knotPoint[1], knotFold[0]!, knotFold[1]!);
          knotCells.push(knotAcross === null ? -1 : knotAcross[side]!);
          indices.push(index, across[index]![side]!, wall.across[index]![side]!, wall.ringAcross[index]![side]!);
        };
        const knotMiddlePoint: readonly [number, number] = [knotMiddle[0], knotMiddle[1]];
        put(middle, 0, 0, knotMiddlePoint);
        put(from, 1, 0, knotFrom);
        put(to, 1, 0, knotTo);
        put(to, 1, 0, knotTo);
        put(from, 1, 0, knotFrom);
        put(from, 1, 1, knotFrom);
        put(to, 1, 0, knotTo);
        put(from, 1, 1, knotFrom);
        put(to, 1, 1, knotTo);
      });
    });
    this.vertexCount = indices.length / 4;

    this.vertexArray = gl.createVertexArray();
    gl.bindVertexArray(this.vertexArray);
    const floatBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, floatBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(floats), gl.STATIC_DRAW);
    for (const [location, size, offset] of [[0, 4, 0], [2, 2, 16], [3, 4, 24]] as const) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 40, offset);
    }
    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Int32Array(indices), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 4, gl.INT, 16, 0);
    const knotBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, knotBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(knotFloats), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 4, gl.FLOAT, false, 16, 0);
    const knotCellBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, knotCellBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Int32Array(knotCells), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribIPointer(5, 1, gl.INT, 4, 0);

    gl.bindVertexArray(null);
    this.buffers.push(floatBuffer, indexBuffer, knotBuffer, knotCellBuffer);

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

    this.stateHeight = Math.ceil(middles.length / STATE_WIDTH);
    this.stateData = new Float32Array(STATE_WIDTH * this.stateHeight * 4);
    this.stateTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.stateTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, STATE_WIDTH, this.stateHeight);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    this.filmTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.filmTexture);
    const colours = Uint8Array.from(atob(FILM_COLOURS), (byte) => byte.charCodeAt(0));
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, FILM_STEPS, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, colours);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
    for (const size of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, size, gl.LINEAR);

    this.knotLutTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.knotLutTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, KNOT_LUT_SIZE, 2);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
    for (const size of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, size, gl.NEAREST);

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
    const wall = new Float32Array(MAX_ITEMS * 4);
    const wallKnot = new Float32Array(MAX_ITEMS * 4);
    const look = new Float32Array(MAX_ITEMS * 4);
    const accents = new Float32Array(MAX_ITEMS * 3);
    frames.forEach((entry, item) => {
      frame.set([...entry.center, entry.radius], item * 4);
      wall.set(entry.wall, item * 4);
      wallKnot.set(entry.knotWall, item * 4);
      look.set([entry.aspect, entry.heat, entry.moving ? 1 : 0, entry.picture ? 1 : 0], item * 4);
      accents.set(entry.accent, item * 3);
    });

    gl.viewport(0, 0, view.width, view.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.stateTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, STATE_WIDTH, this.stateHeight, gl.RGBA, gl.FLOAT, this.stateData);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.layers);
    if (this.staleMips) {
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      this.staleMips = false;
    }
    const glass = view.finish === 'blue' ? BLUE_GLASS : CLEAR_GLASS;
    const caught = view.finish === 'blue' ? BLUE_CATCH : CLEAR_CATCH;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.filmTexture);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.knotLutTexture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, KNOT_LUT_SIZE, 1, gl.RED, gl.FLOAT, view.knotLut);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 1, KNOT_LUT_SIZE, 1, gl.RED, gl.FLOAT, view.knotToLut);
    gl.useProgram(this.program);
    gl.uniform1i(this.uniform('u_film'), 2);
    gl.uniform1i(this.uniform('u_knotLut'), 3);
    gl.uniform1f(this.uniform('u_sheen'), view.finish === 'film' ? 1 : 0);
    gl.uniform1f(this.uniform('u_restrained'), view.restrained ? 1 : 0);
    gl.uniform1f(this.uniform('u_time'), view.time);
    gl.uniform3f(this.uniform('u_glass'), ...glass);
    gl.uniform3f(this.uniform('u_catch'), ...caught);
    gl.uniform1i(this.uniform('u_state'), 0);
    gl.uniform1i(this.uniform('u_layers'), 1);
    gl.uniformMatrix4fv(this.uniform('u_matrix'), false, view.matrix);
    gl.uniformMatrix3fv(this.uniform('u_turn'), false, view.turn);
    gl.uniform1f(this.uniform('u_flat'), view.flat);
    gl.uniform1f(this.uniform('u_skin'), view.skin);
    gl.uniform2f(this.uniform('u_pan'), ...view.pan);
    gl.uniform2f(this.uniform('u_span'), ...view.span);
    gl.uniform3f(this.uniform('u_eye'), ...view.eye);
    gl.uniform1i(this.uniform('u_focus'), view.focus);
    gl.uniform1i(this.uniform('u_ground'), view.ground);
    gl.uniform1f(this.uniform('u_knot'), view.knot);
    gl.uniform1f(this.uniform('u_knotTube'), view.knotTube);
    gl.uniform1f(this.uniform('u_knotP'), view.knotP);
    gl.uniform1f(this.uniform('u_knotQ'), view.knotQ);
    gl.uniform1f(this.uniform('u_knotMajor'), view.knotMajor);
    gl.uniform1f(this.uniform('u_knotMinor'), view.knotMinor);
    gl.uniform1f(this.uniform('u_knotToP'), view.knotToP);
    gl.uniform1f(this.uniform('u_knotToQ'), view.knotToQ);
    gl.uniform1f(this.uniform('u_knotToMajor'), view.knotToMajor);
    gl.uniform1f(this.uniform('u_knotToMinor'), view.knotToMinor);
    gl.uniform1f(this.uniform('u_knotBlend'), view.knotBlend);
    gl.uniform2f(this.uniform('u_knotPeriod'), ...this.knotPeriod);
    gl.uniformMatrix3fv(this.uniform('u_knotTurn'), false, view.knotTurn);
    gl.uniform1f(this.uniform('u_roll'), view.roll);
    gl.uniform2f(this.uniform('u_ring'), ...view.ring);
    gl.uniform1f(this.uniform('u_tip'), view.tip);
    gl.uniform1f(this.uniform('u_grow'), view.grow);
    gl.uniform2f(this.uniform('u_period'), ...this.period);
    gl.uniform4fv(this.uniform('u_frame'), frame);
    gl.uniform4fv(this.uniform('u_wall'), wall);
    gl.uniform4fv(this.uniform('u_wallKnot'), wallKnot);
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
    gl.deleteTexture(this.filmTexture);
    gl.deleteTexture(this.knotLutTexture);
    gl.deleteProgram(this.program);
  }
}
