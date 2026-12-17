/**
 * THE POSE — how curved the board is, and from where it is seen.
 *
 * Every point of the board has two addresses: longitude and latitude on the sphere, and a
 * place on the flat wall. `flat` runs from 0 (sphere) to 1 (wall); in between the board is a
 * sheet of the curvature left over, so it unrolls instead of passing through itself. `skin`
 * says which address is followed on the way; changing over while the board is
 * curved hides the places where cells have to trade. From the wall, `roll` (0 to 1) goes on to the
 * ring: the sheet rolls into a tube, and the tube bends round until its ends meet.
 *
 * THROUGH R4. A ring cannot close in three dimensions without stretching its outside, but in four
 * it can: (sin u, sin v, cos u, cos v), each pair on its own circle, is the sheet unstretched, and
 * lies on the unit 3-sphere. Seen from that sphere's pole (stereographic projection, as in
 * apps/kaiju-life) it is a ring in space whose hexagons keep their shape. `tip` turns it in the
 * plane of z and the hidden axis: the far side opens, passes through infinity and closes again
 * behind the viewer, who is then inside the tube. Half a turn would be the same shapes upside
 * down, so a quarter is the whole way. The shaders and the pointer use the same arithmetic:
 * `PLACE_GLSL` and `place` must agree.
 */

export type Vec3 = [number, number, number];
/** Longitude, latitude, wall x, wall y. */
export type SheetPoint = readonly [number, number, number, number];

export interface Pose {
  readonly flat: number;
  /** Which address and picture projection are used: 0 the sphere's, 1 the wall's. */
  readonly skin: number;
  readonly pan: readonly [number, number];
  /** Wall units per radian, across and up. */
  readonly span: readonly [number, number];
  /** 0 for the wall (or the sphere), 1 for the ring. */
  readonly roll: number;
  /** How far the ring is turned through the fourth dimension, 0 to a quarter turn. */
  readonly tip: number;
  /** Size of the projection from four dimensions. */
  readonly grow: number;
  /** Radius of the ring's tube, and of the circle its middle runs along. */
  readonly ring: readonly [number, number];
  /** The sphere's own rotation, or the ring's tilt, column-major 3x3. */
  readonly turn: Float32Array;
  /** Blend from the ordinary shapes (0) to the knot tube (1). */
  readonly knot: number;
  /** Radius of the rope around the knot curve, in world units. */
  readonly knotTube: number;
  /** The live torus knot: T(p,q) with its torus radii. */
  readonly knotP: number;
  readonly knotQ: number;
  readonly knotMajor: number;
  readonly knotMinor: number;
  /** Curve parameter t at each arc fraction: the arc-length table for the sleeve. */
  readonly knotLut: Float32Array;
  /** The knot being morphed to, while the knot types change. */
  readonly knotToP: number;
  readonly knotToQ: number;
  readonly knotToMajor: number;
  readonly knotToMinor: number;
  readonly knotToLut: Float32Array;
  /** 0 the source knot, 1 the target knot. */
  readonly knotBlend: number;
  /** Chart periods of the knot wall: x along the rope, y around it. */
  readonly knotPeriod: readonly [number, number];
  /** The knot's own turn, column-major 3x3. */
  readonly knotTurn: Float32Array;
  /** Column-major 4x4 view-projection. */
  readonly matrix: Float32Array;
  readonly eye: Vec3;
}

export const FIELD_OF_VIEW = (34 * Math.PI) / 180;
export const FOCAL = 1 / Math.tan(FIELD_OF_VIEW / 2);

/** A ring is this much wider than its sheet is long, so that there is a hole to look through. */
export const RING_SWELL = 1.2;
/** Its near side looms, so it is held up by this much to look centred. */
export const RING_RAISE = 0.13;
/** The knot the knot view embeds: a trefoil T(2,3) on a torus, in world units. */
export interface KnotSpec {
  readonly p: number;
  readonly q: number;
  readonly major: number;
  readonly minor: number;
}
export const KNOT: KnotSpec = { p: 2, q: 3, major: 1.6, minor: 0.55 };
/** A first ladder of torus knots, ordered by crossing number, for type morphs to target. */
export const KNOT_LADDER: readonly KnotSpec[] = [
  { p: 2, q: 3, major: 1.6, minor: 0.55 },
  { p: 2, q: 5, major: 1.6, minor: 0.55 },
  { p: 2, q: 7, major: 1.6, minor: 0.55 },
  { p: 3, q: 4, major: 1.6, minor: 0.55 },
  { p: 2, q: 9, major: 1.6, minor: 0.55 },
  { p: 3, q: 5, major: 1.6, minor: 0.55 },
  { p: 4, q: 5, major: 1.6, minor: 0.55 },
  { p: 5, q: 7, major: 1.6, minor: 0.55 },
];
/** Samples in the arc-length table: enough that neighbouring cells never jump. */
export const KNOT_LUT_SIZE = 256;

export interface KnotMetrics {
  readonly length: number;
  /** Curve parameter t at each arc fraction i/(KNOT_LUT_SIZE - 1). */
  readonly lut: Float32Array;
  /** Safe tube radius: the curvature radius and half the nearest non-local approach. */
  readonly reach: number;
}

function knotPoint(spec: KnotSpec, t: number): Vec3 {
  const cq = Math.cos(spec.q * t);
  return [
    (spec.major + spec.minor * cq) * Math.cos(spec.p * t),
    (spec.major + spec.minor * cq) * Math.sin(spec.p * t),
    spec.minor * Math.sin(spec.q * t),
  ];
}

/**
 * Measure a torus knot once per parameter change: its length, the arc-length
 * table that makes equal chart steps equal steps along the rope, and its reach
 * (how fat a tube can be before it touches itself or its own bend).
 */
export function knotMetrics(spec: KnotSpec): KnotMetrics {
  const dense = 2048;
  const arc = new Float64Array(dense + 1);
  let previous = knotPoint(spec, 0);
  for (let i = 1; i <= dense; i += 1) {
    const at = knotPoint(spec, ((i % dense) / dense) * 2 * Math.PI);
    arc[i] = arc[i - 1]! + Math.hypot(at[0] - previous[0], at[1] - previous[1], at[2] - previous[2]);
    previous = at;
  }
  const length = arc[dense]!;
  const lut = new Float32Array(KNOT_LUT_SIZE);
  let j = 0;
  for (let i = 0; i < KNOT_LUT_SIZE; i += 1) {
    const target = (i / (KNOT_LUT_SIZE - 1)) * length;
    while (j < dense - 1 && arc[j + 1]! < target) j += 1;
    const span = arc[j + 1]! - arc[j]!;
    const f = span > 1e-12 ? (target - arc[j]!) / span : 0;
    lut[i] = ((j + f) / dense) * 2 * Math.PI;
  }
  const samples = 256;
  const points: Vec3[] = [];
  for (let i = 0; i < samples; i += 1) points.push(knotPoint(spec, (i / samples) * 2 * Math.PI));
  let near = Infinity;
  for (let i = 0; i < samples; i += 1) {
    for (let k = i + 1; k < samples; k += 1) {
      const apart = (Math.min(k - i, samples - (k - i)) / samples) * 2 * Math.PI;
      if (apart < 0.5) continue;
      const a = points[i]!;
      const b = points[k]!;
      const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (d < near) near = d;
    }
  }
  let maxCurvature = 0;
  const step = 1e-3;
  for (let i = 0; i < samples; i += 1) {
    const t = (i / samples) * 2 * Math.PI;
    const a = knotPoint(spec, t - step);
    const b = knotPoint(spec, t + step);
    const c = points[i]!;
    const d1: Vec3 = [(b[0] - a[0]) / (2 * step), (b[1] - a[1]) / (2 * step), (b[2] - a[2]) / (2 * step)];
    const d2: Vec3 = [
      (b[0] - 2 * c[0] + a[0]) / (step * step),
      (b[1] - 2 * c[1] + a[1]) / (step * step),
      (b[2] - 2 * c[2] + a[2]) / (step * step),
    ];
    const cross: Vec3 = [
      d1[1] * d2[2] - d1[2] * d2[1],
      d1[2] * d2[0] - d1[0] * d2[2],
      d1[0] * d2[1] - d1[1] * d2[0],
    ];
    const speed = Math.hypot(...d1) || 1e-9;
    maxCurvature = Math.max(maxCurvature, Math.hypot(...cross) / speed ** 3);
  }
  const bend = maxCurvature > 1e-9 ? 1 / maxCurvature : Infinity;
  return { length, lut, reach: Math.min(near / 2, bend) };
}

/**
 * The rope radius that keeps the hexagons regular on a columns x rows chart;
 * if that would make the tube touch itself, the reach wins.
 */
export function knotTubeRadius(columns: number, rows: number, metrics: KnotMetrics = knotMetrics(KNOT)): number {
  if (columns <= 0) return 0;
  const regular = (metrics.length * rows) / (2 * Math.PI * columns);
  return Math.min(regular, metrics.reach * 0.95);
}
/** Nothing is drawn this near the pole: it is at the horizon, and one cell there would fill the sky. */
export const HORIZON = 0.02;

function axes(yaw: number, pitch: number): { right: Vec3; up: Vec3; back: Vec3 } {
  const back: Vec3 = [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)];
  const right: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const up: Vec3 = [
    back[1] * right[2] - back[2] * right[1],
    back[2] * right[0] - back[0] * right[2],
    back[0] * right[1] - back[1] * right[0],
  ];
  return { right, up, back };
}

/** Turns the sphere so that the point at (yaw, pitch) faces +Z. */
export function turnTo(yaw: number, pitch: number): Float32Array {
  const { right, up, back } = axes(yaw, pitch);
  // prettier-ignore
  return new Float32Array([right[0], up[0], back[0], right[1], up[1], back[1], right[2], up[2], back[2]]);
}

/** A camera orbiting the origin at `distance`, north up. */
export function lookFrom(yaw: number, pitch: number, distance: number, aspect: number): { matrix: Float32Array; eye: Vec3 } {
  const { right, up, back } = axes(yaw, pitch);
  const near = 0.05;
  const far = distance + 60;
  const a = (far + near) / (near - far);
  const b = (2 * far * near) / (near - far);
  const sx = FOCAL / aspect;
  // prettier-ignore
  const matrix = new Float32Array([
    sx * right[0], FOCAL * up[0], a * back[0], -back[0],
    sx * right[1], FOCAL * up[1], a * back[1], -back[1],
    sx * right[2], FOCAL * up[2], a * back[2], -back[2],
    0, 0, -a * distance + b, distance,
  ]);
  return { matrix, eye: [back[0] * distance, back[1] * distance, back[2] * distance] };
}

export const PLACE_GLSL = `
uniform float u_flat;
uniform vec2 u_pan;
uniform mat3 u_turn;
uniform vec2 u_span;
uniform float u_skin;
uniform float u_roll;
uniform vec2 u_ring;
uniform float u_tip;
uniform float u_grow;
uniform float u_knotP;
uniform float u_knotQ;
uniform float u_knotMajor;
uniform float u_knotMinor;
uniform float u_knotToP;
uniform float u_knotToQ;
uniform float u_knotToMajor;
uniform float u_knotToMinor;
uniform float u_knotBlend;
uniform highp sampler2D u_knotLut;
// size: how much larger than its sheet the board is here. open: 0 at the pole, where it is infinite.
void place(vec4 p, out vec3 at, out vec3 normal, out float size, out float open) {
  size = 1.0;
  open = 1.0;
  vec2 wall = p.zw - u_pan;
  float k = 1.0 - u_flat;
  if (k < 0.002) {
    float tube = smoothstep(0.0, 0.6, u_roll);
    float bend = smoothstep(0.35, 1.0, u_roll);
    at = vec3(wall, 0.0);
    normal = vec3(0.0, 0.0, 1.0);
    if (tube < 0.002) return;
    float a = wall.y * tube / u_ring.x;
    float half_a = sin(a * 0.5);
    normal = vec3(0.0, sin(a), cos(a));
    at = vec3(wall.x, u_ring.x / tube * sin(a), u_ring.x * (tube - 2.0 * half_a * half_a / tube));
    if (bend >= 0.002) {
      float b = wall.x * bend / u_ring.y;
      float half_b = sin(b * 0.5);
      float far = u_ring.y * mix(1.0, ${RING_SWELL.toFixed(3)}, bend);
      at = vec3((far / bend + at.z) * sin(b), at.y, at.z * cos(b) - far / bend * 2.0 * half_b * half_b + far * bend);
      normal = vec3(normal.z * sin(b), normal.y, normal.z * cos(b));
    }
    float four = smoothstep(0.7, 1.0, u_roll);
    if (four > 0.0) {
      float whole = length(u_ring);
      vec2 q = u_ring / whole;
      float u = wall.x / u_ring.y;
      float v = wall.y / u_ring.x;
      vec4 P = vec4(q.y * sin(u), q.x * sin(v), q.y * cos(u), q.x * cos(v));
      vec4 N = vec4(-q.x * sin(u), q.y * sin(v), -q.x * cos(u), q.y * cos(v));
      mat2 tip = mat2(cos(u_tip), -sin(u_tip), sin(u_tip), cos(u_tip));
      P.zw = tip * P.zw;
      N.zw = tip * N.zw;
      float gap = max(1.0 - P.w, 1e-4);
      at = mix(at, P.xyz / gap * u_grow, four);
      normal = normalize(mix(normal, normalize(N.xyz * gap + P.xyz * N.w), four));
      size = mix(1.0, u_grow / (whole * gap), four);
      open = mix(1.0, gap, four);
    }
    at = u_turn * at + vec3(0.0, ${RING_RAISE.toFixed(3)} * bend * cos(u_tip) * cos(u_tip), 0.0);
    normal = u_turn * normal;
    return;
  }
  vec2 a = mix(p.xy * mix(vec2(1.0), u_span, u_flat), wall * mix(1.0 / u_span, vec2(1.0), u_flat), u_skin) * k;
  normal = u_turn * vec3(cos(a.y) * sin(a.x), sin(a.y), cos(a.y) * cos(a.x));
  at = (normal - vec3(0.0, 0.0, 1.0)) / k + vec3(0.0, 0.0, k);
}

// One torus knot: the chart is the tube around it (x along the rope, y around it).
void placeKnotCurve(vec4 p, float P, float Q, float R, float r, int row, out vec3 at, out vec3 normal) {
  // x is arc length on the chart; the table turns it into the curve's parameter.
  float s = p.x / u_knotPeriod.x;
  s = s - floor(s);
  float pos = s * ${(KNOT_LUT_SIZE - 1).toFixed(1)};
  int i0 = min(int(floor(pos)), ${KNOT_LUT_SIZE - 1});
  int i1 = min(i0 + 1, ${KNOT_LUT_SIZE - 1});
  float t = mix(texelFetch(u_knotLut, ivec2(i0, row), 0).x, texelFetch(u_knotLut, ivec2(i1, row), 0).x, pos - float(i0));
  float cq = cos(Q * t);
  float sq = sin(Q * t);
  float cp = cos(P * t);
  float sp = sin(P * t);
  vec3 C = vec3((R + r * cq) * cp, (R + r * cq) * sp, r * sq);
  vec3 T = normalize(vec3(
    -(R + r * cq) * P * sp - r * Q * sq * cp,
     (R + r * cq) * P * cp - r * Q * sq * sp,
     r * Q * cq));
  float radial = length(C.xy);
  vec3 n = normalize(vec3(C.x * (radial - R), C.y * (radial - R), C.z * radial));
  vec3 b = normalize(cross(T, n));
  float a = 6.283185307179586 * p.y / u_knotPeriod.y;
  at = C + u_knotTube * (cos(a) * n + sin(a) * b);
  normal = cos(a) * n + sin(a) * b;
  at = u_knotTurn * at;
  normal = u_knotTurn * normal;
}

// Between two closed knots the chart is their blend: both are closed, so the sleeve has no seam.
void placeKnot(vec4 p, out vec3 at, out vec3 normal, out float size, out float open) {
  size = 1.0;
  open = 1.0;
  vec3 atA;
  vec3 normalA;
  placeKnotCurve(p, u_knotP, u_knotQ, u_knotMajor, u_knotMinor, 0, atA, normalA);
  if (u_knotBlend <= 0.001) {
    at = atA;
    normal = normalA;
    return;
  }
  vec3 atB;
  vec3 normalB;
  placeKnotCurve(p, u_knotToP, u_knotToQ, u_knotToMajor, u_knotToMinor, 1, atB, normalB);
  at = mix(atA, atB, u_knotBlend);
  normal = normalize(mix(normalA, normalB, u_knotBlend));
}`;

const smoothstep = (low: number, high: number, value: number): number => {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
};
const turned = (t: Float32Array, n: Vec3): Vec3 => [
  t[0]! * n[0] + t[3]! * n[1] + t[6]! * n[2],
  t[1]! * n[0] + t[4]! * n[1] + t[7]! * n[2],
  t[2]! * n[0] + t[5]! * n[1] + t[8]! * n[2],
];

interface Placed {
  readonly at: Vec3;
  readonly normal: Vec3;
  /** How much larger than its sheet the board is here. */
  readonly size: number;
  /** 0 at the pole of the projection, where the board is infinitely far away. */
  readonly open: number;
}

/** What the ring measures in four dimensions: the tube's circle and the long one, squares adding to 1. */
function projected(pose: Pose, x: number, y: number): Placed {
  const whole = Math.hypot(...pose.ring);
  const [small, large] = [pose.ring[0] / whole, pose.ring[1] / whole];
  const [u, v] = [x / pose.ring[1], y / pose.ring[0]];
  const [c, s] = [Math.cos(pose.tip), Math.sin(pose.tip)];
  const tipped = (a: Vec3, w: number): readonly [number, number, number, number] => [a[0], a[1], a[2] * c + w * s, w * c - a[2] * s];
  const P = tipped([large * Math.sin(u), small * Math.sin(v), large * Math.cos(u)], small * Math.cos(v));
  const N = tipped([-small * Math.sin(u), large * Math.sin(v), -small * Math.cos(u)], large * Math.cos(v));
  const open = Math.max(1 - P[3], 1e-4);
  const n = [0, 1, 2].map((axis) => N[axis]! * open + P[axis]! * N[3]);
  const length = Math.hypot(...n) || 1;
  const scale = pose.grow / open;
  return {
    at: [P[0] * scale, P[1] * scale, P[2] * scale],
    normal: [n[0]! / length, n[1]! / length, n[2]! / length],
    size: scale / whole,
    open,
  };
}

function rolled(pose: Pose, x: number, y: number): Placed {
  const tube = smoothstep(0, 0.6, pose.roll);
  const bend = smoothstep(0.35, 1, pose.roll);
  if (tube < 0.002) return { at: [x, y, 0], normal: [0, 0, 1], size: 1, open: 1 };
  const [small, large] = pose.ring;
  const a = (y * tube) / small;
  let normal: Vec3 = [0, Math.sin(a), Math.cos(a)];
  let at: Vec3 = [x, (small / tube) * Math.sin(a), small * (tube - (2 * Math.sin(a / 2) ** 2) / tube)];
  if (bend >= 0.002) {
    const b = (x * bend) / large;
    const far = large * (1 + (RING_SWELL - 1) * bend);
    at = [
      (far / bend + at[2]) * Math.sin(b),
      at[1],
      at[2] * Math.cos(b) - (far / bend) * 2 * Math.sin(b / 2) ** 2 + far * bend,
    ];
    normal = [normal[2] * Math.sin(b), normal[1], normal[2] * Math.cos(b)];
  }
  const four = smoothstep(0.7, 1, pose.roll);
  let size = 1;
  let open = 1;
  if (four > 0) {
    const other = projected(pose, x, y);
    const mixed = (a: Vec3, b: Vec3): Vec3 => [a[0] + (b[0] - a[0]) * four, a[1] + (b[1] - a[1]) * four, a[2] + (b[2] - a[2]) * four];
    at = mixed(at, other.at);
    normal = mixed(normal, other.normal);
    const length = Math.hypot(...normal) || 1;
    normal = [normal[0] / length, normal[1] / length, normal[2] / length];
    size += (other.size - 1) * four;
    open += (other.open - 1) * four;
  }
  const held = turned(pose.turn, at);
  return { at: [held[0], held[1] + RING_RAISE * bend * Math.cos(pose.tip) ** 2, held[2]], normal: turned(pose.turn, normal), size, open };
}

function knotCurvePlace(
  pose: Pose,
  p: SheetPoint,
  turns: number,
  q: number,
  R: number,
  r: number,
  lut: Float32Array
): { at: Vec3; normal: Vec3 } {
  const x = p[2];
  const y = p[3];
  const px = pose.knotPeriod[0];
  const py = pose.knotPeriod[1];
  const s = x / px - Math.floor(x / px);
  const atIndex = s * (KNOT_LUT_SIZE - 1);
  const i0 = Math.min(KNOT_LUT_SIZE - 1, Math.floor(atIndex));
  const i1 = Math.min(KNOT_LUT_SIZE - 1, i0 + 1);
  const t = lut[i0]! + (lut[i1]! - lut[i0]!) * (atIndex - i0);
  const cq = Math.cos(q * t);
  const sq = Math.sin(q * t);
  const cp = Math.cos(turns * t);
  const sp = Math.sin(turns * t);
  const C: Vec3 = [(R + r * cq) * cp, (R + r * cq) * sp, r * sq];
  const tangent: Vec3 = [
    -(R + r * cq) * turns * sp - r * q * sq * cp,
    (R + r * cq) * turns * cp - r * q * sq * sp,
    r * q * cq,
  ];
  const length = Math.hypot(...tangent) || 1;
  const T: Vec3 = [tangent[0] / length, tangent[1] / length, tangent[2] / length];
  const radial = Math.hypot(C[0], C[1]);
  const n: Vec3 = [C[0] * (radial - R), C[1] * (radial - R), C[2] * radial];
  const nl = Math.hypot(...n) || 1;
  n[0] /= nl; n[1] /= nl; n[2] /= nl;
  const b: Vec3 = [
    (T[1] * n[2] - T[2] * n[1]) || 0,
    (T[2] * n[0] - T[0] * n[2]) || 0,
    (T[0] * n[1] - T[1] * n[0]) || 0,
  ];
  const bl = Math.hypot(...b) || 1;
  b[0] /= bl; b[1] /= bl; b[2] /= bl;
  const a = (2 * Math.PI * y) / py;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const at: Vec3 = [
    C[0] + pose.knotTube * (ca * n[0] + sa * b[0]),
    C[1] + pose.knotTube * (ca * n[1] + sa * b[1]),
    C[2] + pose.knotTube * (ca * n[2] + sa * b[2]),
  ];
  const normal: Vec3 = [ca * n[0] + sa * b[0], ca * n[1] + sa * b[1], ca * n[2] + sa * b[2]];
  return { at: turned(pose.knotTurn, at), normal: turned(pose.knotTurn, normal) };
}

/** The tube around the torus knot: p[2] is along the rope, p[3] around it. */
export function knotPlace(pose: Pose, p: SheetPoint): Placed {
  const a = knotCurvePlace(pose, p, pose.knotP, pose.knotQ, pose.knotMajor, pose.knotMinor, pose.knotLut);
  if (pose.knotBlend <= 0.001) return { ...a, size: 1, open: 1 };
  const b = knotCurvePlace(pose, p, pose.knotToP, pose.knotToQ, pose.knotToMajor, pose.knotToMinor, pose.knotToLut);
  const k = pose.knotBlend;
  const n: Vec3 = [
    a.normal[0] + (b.normal[0] - a.normal[0]) * k,
    a.normal[1] + (b.normal[1] - a.normal[1]) * k,
    a.normal[2] + (b.normal[2] - a.normal[2]) * k,
  ];
  const nl = Math.hypot(...n) || 1;
  return {
    at: [a.at[0] + (b.at[0] - a.at[0]) * k, a.at[1] + (b.at[1] - a.at[1]) * k, a.at[2] + (b.at[2] - a.at[2]) * k],
    normal: [n[0] / nl, n[1] / nl, n[2] / nl],
    size: 1,
    open: 1,
  };
}

/** Where the centre of a cell is. */
export function place(pose: Pose, p: SheetPoint): Placed {
  const x = p[2] - pose.pan[0];
  const y = p[3] - pose.pan[1];
  const k = 1 - pose.flat;
  if (k < 0.002) return rolled(pose, x, y);
  const along = (ball: number, wall: number, span: number): number => {
    const one = ball * (1 + (span - 1) * pose.flat);
    const other = wall * (1 / span + (1 - 1 / span) * pose.flat);
    return (one + (other - one) * pose.skin) * k;
  };
  const a = along(p[0], x, pose.span[0]);
  const b = along(p[1], y, pose.span[1]);
  const n: Vec3 = [Math.cos(b) * Math.sin(a), Math.sin(b), Math.cos(b) * Math.cos(a)];
  const normal = turned(pose.turn, n);
  return { at: [normal[0] / k, normal[1] / k, (normal[2] - 1) / k + k], normal, size: 1, open: 1 };
}

/** Where a point is while the board blends from the ordinary shape to the knot. */
export function placeBoth(pose: Pose, ordinary: SheetPoint, knot: SheetPoint): Placed {
  const a = place(pose, ordinary);
  if (pose.knot <= 0) return a;
  const b = knotPlace(pose, knot);
  if (pose.knot >= 1) return b;
  const mixv = (u: Vec3, v: Vec3): Vec3 => [u[0] + (v[0] - u[0]) * pose.knot, u[1] + (v[1] - u[1]) * pose.knot, u[2] + (v[2] - u[2]) * pose.knot];
  const n = mixv(a.normal, b.normal);
  const nl = Math.hypot(...n) || 1;
  return {
    at: mixv(a.at, b.at),
    normal: [n[0] / nl, n[1] / nl, n[2] / nl],
    size: a.size + (b.size - a.size) * pose.knot,
    open: a.open + (b.open - a.open) * pose.knot,
  };
}

/** project() over the blended pair. */
export function projectAt(pose: Pose, ordinary: SheetPoint, knot: SheetPoint, height: number): { x: number; y: number; depth: number; size: number } | null {
  const { at, normal, size, open } = placeBoth(pose, ordinary, knot);
  if (open < HORIZON) return null;
  const q: Vec3 = [at[0] + normal[0] * height * size, at[1] + normal[1] * height * size, at[2] + normal[2] * height * size];
  const facing =
    normal[0] * (pose.eye[0] - q[0]) + normal[1] * (pose.eye[1] - q[1]) + normal[2] * (pose.eye[2] - q[2]);
  const m = pose.matrix;
  const depth = m[3]! * q[0] + m[7]! * q[1] + m[11]! * q[2] + m[15]!;
  if (facing <= 0 || depth <= 0.05) return null;
  return {
    x: (m[0]! * q[0] + m[4]! * q[1] + m[8]! * q[2]) / depth,
    y: (m[1]! * q[0] + m[5]! * q[1] + m[9]! * q[2]) / depth,
    depth,
    size,
  };
}

/** Where a point `height` above the board lands, in -1..1, or null when it faces away. */
export function project(pose: Pose, p: SheetPoint, height: number): { x: number; y: number; depth: number; size: number } | null {
  const { at, normal, size, open } = place(pose, p);
  if (open < HORIZON) return null;
  const q: Vec3 = [at[0] + normal[0] * height * size, at[1] + normal[1] * height * size, at[2] + normal[2] * height * size];
  const facing =
    normal[0] * (pose.eye[0] - q[0]) + normal[1] * (pose.eye[1] - q[1]) + normal[2] * (pose.eye[2] - q[2]);
  const m = pose.matrix;
  const depth = m[3]! * q[0] + m[7]! * q[1] + m[11]! * q[2] + m[15]!;
  if (facing <= 0 || depth <= 0.05) return null;
  return {
    x: (m[0]! * q[0] + m[4]! * q[1] + m[8]! * q[2]) / depth,
    y: (m[1]! * q[0] + m[5]! * q[1] + m[9]! * q[2]) / depth,
    depth,
    size,
  };
}
