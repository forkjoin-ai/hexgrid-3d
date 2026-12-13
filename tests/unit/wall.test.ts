import { describe, expect, it } from 'bun:test';
import { generateGeoHexSphere } from '../../../aeon-3d/src/geohex-wasm';
import { EMPTY, createLife, placeNuclei, resettle, stepLife, territory, wrapped } from '../../src/life/attention-life';
import { buildWall } from '../../src/life/wall';

const { cells } = generateGeoHexSphere(12);
const started = performance.now();
const wall = buildWall(cells);
const took = performance.now() - started;
const gap = (a: number, b: number): number => {
  const p = wall.topology.centers[a]!;
  const q = wall.topology.centers[b]!;
  return Math.hypot(p[0] - q[0], p[1] - q[1]) / (Math.sqrt(3) * wall.cellRadius);
};

describe('the wall', () => {
  it('gives every sphere cell one hexagon of its own', () => {
    const seen = new Set(wall.topology.centers.map(([x, y]) => x.toFixed(6) + ',' + y.toFixed(6)));
    expect(seen.size).toBe(cells.length);
    for (const ring of [...wall.corners, ...wall.sphereCorners]) expect(ring.length).toBe(6);
  });

  it('has neighbours that agree, one step apart, in step with the sides', () => {
    wall.across.forEach((sides, cell) =>
      sides.forEach((other, side) => {
        if (other === EMPTY) return;
        expect(wall.topology.neighbors[other]!).toContain(cell);
        expect(gap(cell, other)).toBeCloseTo(1, 5);
        const a = wall.corners[cell]![side]!;
        const b = wall.corners[cell]![(side + 1) % 6]!;
        const c = wall.topology.centers[cell]!;
        const o = wall.topology.centers[other]!;
        expect(a[0] + b[0]).toBeCloseTo(c[0] + o[0], 5);
        expect(a[1] + b[1]).toBeCloseTo(c[1] + o[1], 5);
      })
    );
  });

  it('keeps most sphere neighbours close, so a territory arrives in one piece', () => {
    const gaps = cells.flatMap((cell, index) => cell.neighbors.map((other) => gap(index, other)));
    const close = gaps.filter((value) => value < 2.1).length / gaps.length;
    console.log('wall: ' + (close * 100).toFixed(1) + '% of neighbours within two steps, built in ' + took.toFixed(0) + ' ms');
    expect(close).toBeGreaterThan(0.85);
  });

  it('carries a settled sphere on: the game heals the tears', () => {
    const sphere = { neighbors: cells.map((cell) => cell.neighbors), centers: cells.map((cell) => cell.center) };
    const homes = placeNuclei(sphere, new Array<number>(20).fill(0));
    const income = homes.map(() => 520);
    let state = createLife(cells.length, homes);
    for (let index = 0; index < 80; index += 1) state = stepLife(sphere, state, income).state;
    const had = territory(state);
    state = resettle(wall.topology, state);
    territory(state).forEach((count, item) => {
      expect(count).toBeLessThanOrEqual(had[item]!);
      expect(count).toBeGreaterThan(had[item]! * 0.6);
      expect(state.owner[homes[item]!]).toBe(item);
    });
    for (let index = 0; index < 120; index += 1) state = stepLife(wall.topology, state, income).state;
    const held = territory(state);
    expect(Math.min(...held)).toBeGreaterThan(20);
    const next = stepLife(wall.topology, state, income);
    expect(next.births + next.captures + next.deaths).toBeLessThan(10);
  });

  it('closes into a ring: six neighbours each, no edge, and the two spare cells left out', () => {
    const { ring, spare } = wall;
    expect(spare.length).toBe(2);
    ring.neighbors.forEach((beside, cell) => {
      expect(new Set(beside).size).toBe(spare.includes(cell) ? 0 : 6);
      for (const other of beside) {
        expect(ring.neighbors[other]!).toContain(cell);
        const away = [0, 1].map((axis) => wrapped(ring.centers[cell]![axis]! - ring.centers[other]![axis]!, ring.period[axis]!));
        expect(Math.hypot(...away) / (Math.sqrt(3) * wall.cellRadius)).toBeCloseTo(1, 5);
      }
    });
    // One piece: V - E + F of the sheet of cells is 0, as on any torus.
    const whole = cells.length - spare.length;
    const edges = ring.neighbors.reduce((sum, beside) => sum + beside.length, 0) / 2;
    expect(whole - edges + (edges * 2) / 3).toBe(0);
  });

  it('closes for every size of sphere', () => {
    for (const frequency of [1, 2, 3, 5, 7, 10]) {
      const other = buildWall(generateGeoHexSphere(frequency).cells);
      expect(other.ring.neighbors.filter((beside) => beside.length === 6).length).toBe(10 * frequency ** 2);
    }
  });
});
