import { describe, expect, it } from 'bun:test';
import { KNOT, KNOT_LADDER, knotMetrics, knotPlace, knotTubeRadius, lookFrom, place, placeBoth, project, turnTo, type Pose, type SheetPoint } from '../../src/life/pose';

const knotMeasured = knotMetrics(KNOT);
const base: Pose = {
  flat: 0, skin: 0, pan: [0, 0], span: [0.6, 0.67], roll: 0, ring: [0.33, 0.54], tip: 0, grow: 0.55, knot: 0, knotTube: 0, knotP: KNOT.p, knotQ: KNOT.q, knotMajor: KNOT.major, knotMinor: KNOT.minor, knotLut: knotMeasured.lut, knotToP: KNOT.p, knotToQ: KNOT.q, knotToMajor: KNOT.major, knotToMinor: KNOT.minor, knotToLut: knotMeasured.lut, knotBlend: 0, knotPeriod: [6, 6], knotTurn: turnTo(0, 0), turn: turnTo(0, 0), ...lookFrom(0, 0, 4, 1.6),
};
const point: SheetPoint = [2.1, -0.4, 1.1, -0.2];
const close = (a: readonly number[], b: readonly number[], digits = 4): void =>
  a.forEach((value, axis) => expect(value).toBeCloseTo(b[axis]!, digits));

describe('the pose', () => {
  it('is the unit sphere at one end and the flat wall at the other', () => {
    const ball = place(base, point);
    close(ball.at, [Math.cos(-0.4) * Math.sin(2.1), Math.sin(-0.4), Math.cos(-0.4) * Math.cos(2.1)]);
    close(ball.at, ball.normal);
    close(place({ ...base, flat: 1, skin: 1, pan: [0.1, 0] }, point).at, [1.0, -0.2, 0]);
  });

  it('arrives at the wall without a jump', () => {
    close(place({ ...base, flat: 0.9975, skin: 1 }, point).at, [1.1, -0.2, 0], 2);
  });

  it('brings what it turns to into the middle, and hides what faces away', () => {
    const seen = project({ ...base, turn: turnTo(2.1, -0.4) }, point, 0)!;
    expect(seen.x).toBeCloseTo(0, 5);
    expect(seen.y).toBeCloseTo(0, 5);
    expect(project({ ...base, turn: turnTo(2.1 + Math.PI, 0.4) }, point, 0)).toBeNull();
  });

  it('leaves the wall for the ring without a jump, and the ring closes both ways', () => {
    const wall = { ...base, flat: 1, skin: 1 };
    close(place({ ...wall, roll: 0.03 }, point).at, [1.1, -0.2, 0], 1);
    const ring = { ...wall, roll: 1 };
    const round = (x: number, y: number): SheetPoint => [0, 0, x, y];
    const here = place(ring, round(0.4, 0.3));
    for (const [x, y] of [[2 * Math.PI * 0.54, 0], [0, 2 * Math.PI * 0.33]] as const) {
      const there = place(ring, round(0.4 + x, 0.3 + y));
      close(there.at, here.at);
      close(there.normal, here.normal);
    }
  });

  it('is unstretched in four dimensions, so hexagons keep their shape in three, however it is tipped', () => {
    const step = 1e-4;
    for (const tip of [0, 0.4, 0.9, 1.3, Math.PI / 2]) {
      const ring = { ...base, flat: 1, skin: 1, roll: 1, tip, turn: turnTo(0, 0.8) };
      for (const [x, y] of [[0.4, 0.3], [-1.1, -0.7], [1.5, 0.9]] as const) {
        const here = place(ring, [0, 0, x, y]);
        const along = place(ring, [0, 0, x + step, y]).at.map((value, axis) => (value - here.at[axis]!) / step);
        const up = place(ring, [0, 0, x, y + step]).at.map((value, axis) => (value - here.at[axis]!) / step);
        const dot = (a: readonly number[], b: readonly number[]): number => a.reduce((sum, value, axis) => sum + value * b[axis]!, 0);
        expect(Math.hypot(...along) / here.size).toBeCloseTo(1, 2);
        expect(Math.hypot(...up) / here.size).toBeCloseTo(1, 2);
        expect(dot(along, up) / here.size ** 2).toBeCloseTo(0, 2);
        // The front stays the front: along x up = normal.
        const cross = [along[1]! * up[2]! - along[2]! * up[1]!, along[2]! * up[0]! - along[0]! * up[2]!, along[0]! * up[1]! - along[1]! * up[0]!];
        expect(dot(cross, here.normal) / here.size ** 2).toBeCloseTo(1, 2);
      }
    }
  });

  it('ends with the viewer inside the tube', () => {
    // From the middle of the tube, the board is in front, behind, above and below, all facing in.
    const inside = { ...base, flat: 1, skin: 1, roll: 1, tip: Math.PI / 2, grow: 1 };
    for (const x of [0, Math.PI * 0.54]) {
      for (const y of [0, 0.5, -0.5, 1]) {
        const { at, normal } = place(inside, [0, 0, x, y]);
        // The tube's own middle is the unit circle in the plane of y and z.
        const ray = Math.hypot(at[1], at[2]) || 1;
        const middle = [0, at[1] / ray, at[2] / ray];
        expect(normal.reduce((sum, value, axis) => sum + value * (middle[axis]! - at[axis]!), 0)).toBeGreaterThan(0);
      }
    }
  });

  it('blends from the ordinary shape to the knot tube without a jump', () => {
    const knot = { ...base, knot: 1, knotTube: 0.3, knotPeriod: [6, 6] as const, knotTurn: turnTo(0, 0) };
    const spot: SheetPoint = [0, 0, 1.1, 0.5];
    const plain = place({ ...base, knot: 0 }, spot);
    const sleeve = knotPlace(knot, spot);
    const start = placeBoth({ ...base, knot: 0 }, spot, spot);
    const end = placeBoth(knot, spot, spot);
    close(start.at, plain.at);
    close(end.at, sleeve.at);
    close(end.normal, sleeve.normal);
    const half = placeBoth({ ...base, knot: 0.5, knotTube: 0.3, knotPeriod: [6, 6], knotTurn: turnTo(0, 0) }, spot, spot);
    close(
      half.at,
      [plain.at[0] + (sleeve.at[0] - plain.at[0]) * 0.5, plain.at[1] + (sleeve.at[1] - plain.at[1]) * 0.5, plain.at[2] + (sleeve.at[2] - plain.at[2]) * 0.5]
    );
  });

  it('closes the knot sleeve in both chart directions, with a unit normal', () => {
    const knot = { ...base, knot: 1, knotTube: 0.3, knotPeriod: [6, 4] as const, knotTurn: turnTo(0, 0) };
    const here = knotPlace(knot, [0, 0, 0.7, 0.3]);
    close(here.at, knotPlace(knot, [0, 0, 0.7 + 6, 0.3]).at);
    close(here.at, knotPlace(knot, [0, 0, 0.7, 0.3 + 4]).at);
    expect(Math.hypot(...here.normal)).toBeCloseTo(1, 4);
  });

  it('makes equal arc fractions equal steps along the rope, and keeps the tube inside its reach', () => {
    const metrics = knotMetrics({ p: 2, q: 3, major: 1.6, minor: 0.55 });
    const knot = { ...base, knot: 1, knotPeriod: [10, 4] as const, knotLut: metrics.lut };
    const steps = 64;
    const around = Array.from({ length: steps }, (_, index) => knotPlace(knot, [0, 0, (index / steps) * 10, 0]).at);
    const chords = around.map((at, index) => {
      const next = around[(index + 1) % steps]!;
      return Math.hypot(next[0] - at[0], next[1] - at[1], next[2] - at[2]);
    });
    expect(Math.max(...chords) / Math.min(...chords)).toBeLessThan(1.01);
    expect(metrics.length).toBeGreaterThan(20);
    const tube = knotTubeRadius(120, 12, metrics);
    expect(tube).toBeGreaterThan(0);
    expect(tube).toBeLessThanOrEqual(metrics.reach * 0.95 + 1e-9);
  });

  it('holds a fat knot inside its reach instead of letting the rope touch itself', () => {
    const metrics = knotMetrics({ p: 2, q: 7, major: 1.6, minor: 0.55 });
    const regular = (metrics.length * 12) / (2 * Math.PI * 120);
    const tube = knotTubeRadius(120, 12, metrics);
    expect(tube).toBeLessThan(regular);
    expect(tube).toBeLessThanOrEqual(metrics.reach * 0.95 + 1e-9);
  });

  it('blends one closed torus knot into another without opening the sleeve', () => {
    const a = knotMetrics({ p: 2, q: 3, major: 1.6, minor: 0.55 });
    const b = knotMetrics({ p: 2, q: 5, major: 1.6, minor: 0.55 });
    const start = { ...base, knot: 1, knotTube: 0.4, knotPeriod: [10, 4] as const, knotLut: a.lut, knotToP: 2, knotToQ: 5, knotToLut: b.lut, knotBlend: 0 };
    const end = { ...start, knotBlend: 1 };
    const mid = { ...start, knotBlend: 0.5 };
    const spot: SheetPoint = [0, 0, 1.3, 0.4];
    const first = knotPlace(start, spot);
    const last = knotPlace(end, spot);
    const between = knotPlace(mid, spot);
    close(between.at, [
      (first.at[0] + last.at[0]) / 2,
      (first.at[1] + last.at[1]) / 2,
      (first.at[2] + last.at[2]) / 2,
    ]);
    expect(Math.hypot(...between.normal)).toBeCloseTo(1, 4);
    close(first.at, knotPlace(start, [0, 0, 1.3 + 10, 0.4]).at);
    close(last.at, knotPlace(end, [0, 0, 1.3 + 10, 0.4]).at);
    close(between.at, knotPlace(mid, [0, 0, 1.3 + 10, 0.4]).at);
  });

  it('measures every knot on the T(p,q) ladder and fits it a positive sleeve', () => {
    for (const spec of KNOT_LADDER) {
      const metrics = knotMetrics(spec);
      expect(metrics.length).toBeGreaterThan(0);
      expect(Number.isFinite(metrics.reach)).toBe(true);
      expect(knotTubeRadius(120, 12, metrics)).toBeGreaterThan(0);
    }
  });
});
