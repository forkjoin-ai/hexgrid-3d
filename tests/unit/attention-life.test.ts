import { describe, expect, it } from 'bun:test';
import { generateGeoHexSphere } from '../../../aeon-3d/src/geohex-wasm';
import { AttentionField } from '../../src/life/attention';
import {
  EMPTY,
  bury,
  createLife,
  placeNuclei,
  seed,
  stepLife,
  territory,
  type LifeState,
  type LifeTopology,
} from '../../src/life/attention-life';

const sphere = generateGeoHexSphere(8);
const topology: LifeTopology = {
  neighbors: sphere.cells.map((cell) => cell.neighbors),
  centers: sphere.cells.map((cell) => cell.center),
};

function run(state: LifeState, income: number[], generations: number): LifeState {
  let at = state;
  for (let index = 0; index < generations; index += 1) at = stepLife(topology, at, income).state;
  return at;
}

function start(items: number): LifeState {
  return createLife(sphere.cells.length, placeNuclei(topology, new Array<number>(items).fill(0)));
}

describe('attention-life', () => {
  it('keeps exactly the nucleus when an item is ignored', () => {
    const grown = run(start(3), [1200, 600, 600], 30);
    expect(territory(grown)[0]).toBeGreaterThan(20);
    const ignored = run(grown, [0, 600, 600], 60);
    expect(territory(ignored)[0]).toBe(1);
    expect(ignored.owner[ignored.nucleus[0]!]).toBe(0);
  });

  it('buys more territory with more attention', () => {
    const counts = territory(run(start(4), [2000, 1000, 500, 100], 60));
    expect(counts[0]!).toBeGreaterThan(counts[1]!);
    expect(counts[1]!).toBeGreaterThan(counts[2]!);
    expect(counts[2]!).toBeGreaterThan(counts[3]!);
  });

  it('never spends more than its income on a settled board', () => {
    const income = [1500, 700, 300];
    const counts = territory(run(start(3), income, 80));
    // Interior rent is the cheapest a cell can be, so area is bounded by income / 10 + nucleus.
    income.forEach((value, item) => expect(counts[item]!).toBeLessThanOrEqual(value / 10 + 1));
  });

  it('settles under constant attention', () => {
    for (const income of [[1500, 700, 300, 900], [400, 400, 400, 400], [3000, 10, 10, 10]]) {
      const settled = run(start(4), income, 200);
      const next = stepLife(topology, settled, income);
      expect(next.births + next.captures + next.deaths).toBe(0);
    }
  });

  it('keeps every territory connected to its nucleus', () => {
    let state = start(6);
    for (let generation = 0; generation < 90; generation += 1) {
      const income = [0, 1, 2, 3, 4, 5].map((item) => ((generation * 7 + item * 13) % 11) * 90);
      state = stepLife(topology, state, income).state;
      // A cell cut off this generation is dead by the next, so allow one generation of lag.
      const settled = stepLife(topology, state, income).state;
      settled.nucleus.forEach((cell, item) => expect(settled.owner[cell]).toBe(item));
    }
    const final = run(state, [500, 500, 500, 500, 500, 500], 40);
    final.nucleus.forEach((nucleus, item) => {
      const seen = new Set([nucleus]);
      const queue = [nucleus];
      for (const cell of queue)
        for (const next of topology.neighbors[cell]!)
          if (final.owner[next] === item && !seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
      expect(seen.size).toBe(territory(final)[item]!);
    });
  });

  it('captures a rival only with more attention', () => {
    const crowded = [5200, 600, 600, 600, 600, 600];
    const before = run(start(6), [900, 900, 900, 900, 900, 900], 60);
    let captures = 0;
    let state = before;
    for (let index = 0; index < 60; index += 1) {
      const step = stepLife(topology, state, crowded);
      state.owner.forEach((old, cell) => {
        const now = step.state.owner[cell]!;
        if (old !== EMPTY && now !== EMPTY && old !== now) {
          captures += 1;
          expect(crowded[now]!).toBeGreaterThan(crowded[old]!);
        }
      });
      state = step.state;
    }
    expect(captures).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    const a = run(start(5), [900, 700, 500, 300, 100], 50);
    const b = run(start(5), [900, 700, 500, 300, 100], 50);
    expect(Array.from(a.owner)).toEqual(Array.from(b.owner));
  });

  it('places distinct nuclei, the first one facing the camera', () => {
    const nuclei = placeNuclei(topology, [0, 1, 0, 1, 2, 2, 0]);
    expect(new Set(nuclei).size).toBe(7);
    const z = nuclei.map((cell) => topology.centers[cell]![2]);
    expect(z[0]).toBe(Math.max(...z));
  });
});

describe('arrivals and departures', () => {
  it('buries an item whole, and the others take its ground', () => {
    const settled = run(start(4), [400, 400, 400, 400], 80);
    const gone = bury(settled, 1);
    expect(territory(gone)[1]).toBe(0);
    const later = run(gone, [900, 0, 400, 400], 80);
    expect(territory(later)[1]).toBe(0);
    expect(territory(later)[0]!).toBeGreaterThan(territory(settled)[0]!);
  });

  it('seeds a newcomer on held ground, where it grows from one cell', () => {
    const homes = placeNuclei(topology, [0, 0, 0]);
    const alone = run(createLife(sphere.cells.length, [homes[0]!, EMPTY, EMPTY]), [2000, 0, 0], 60);
    const born = seed(alone, 1, homes[1]!);
    expect(territory(born)[1]).toBe(1);
    expect(territory(run(born, [2000, 900, 0], 60))[1]!).toBeGreaterThan(20);
    expect(() => seed(born, 2, homes[0]!)).toThrow('another nucleus');
  });

  it('gives a poor newcomer its home ring inside a rich rival, and no more than it can pay for', () => {
    const homes = placeNuclei(topology, [0, 0, 0]);
    const rich = run(createLife(sphere.cells.length, [homes[0]!, EMPTY, EMPTY]), [9000, 0, 0], 120);
    expect(territory(rich)[0]!).toBeGreaterThan(sphere.cells.length * 0.9);
    const later = territory(run(seed(rich, 1, homes[1]!), [9000, 120, 0], 60));
    expect(later[1]).toBe(7);
  });

  it('gives an absent item no attention and never looks at it', () => {
    const field = new AttentionField([0, 0, 0]);
    expect([...field.income(500)]).toEqual([0, 0, 0]);
    for (let index = 0; index < 100; index += 1) expect(field.advance(100)).toBe(-1);
    field.enter(2, 0.5);
    expect([...field.income(500)]).toEqual([0, 0, 500]);
    expect(field.advance(100)).toBe(2);
    field.attend(0, 3);
    field.leave(2);
    expect([...field.income(500)]).toEqual([0, 0, 0]);
  });
});

describe('attention field', () => {
  it('splits the budget exactly', () => {
    const field = new AttentionField([0.9, 0.33, 0.1, 0.5]);
    field.attend(2, 1.7);
    expect(field.income(8651).reduce((sum, value) => sum + value, 0)).toBe(8651);
  });

  it('never gives one item more than its cap, and wastes nothing', () => {
    const field = new AttentionField([1, 1, 20, 1, 1, 20, 1, 1], { wander: false, maxShare: 0.3 });
    const shares = field.shares();
    expect(Math.max(...shares)).toBeCloseTo(0.3, 9);
    expect(shares.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 9);
    expect(field.income(9001).reduce((sum, value) => sum + value, 0)).toBe(9001);
  });

  it('moves: looking at one item takes attention from the last one', () => {
    const field = new AttentionField([0.5, 0.5, 0.5], { wander: false, maxShare: 1 });
    field.attend(0, 4);
    const held = field.shares()[0]!;
    field.attend(1, 3);
    expect(field.shares()[0]!).toBeLessThan(held);
    expect(field.shares()[1]!).toBeGreaterThan(field.shares()[0]!);
  });

  it('decays, leaving a little of the interest behind', () => {
    const field = new AttentionField([0.5, 0.5], { wander: false, maxShare: 1 });
    field.attend(0, 4);
    expect(field.shares()[0]!).toBeGreaterThan(0.8);
    field.advance(300_000);
    expect(field.shares()[0]!).toBeGreaterThan(0.5);
    expect(field.shares()[0]!).toBeLessThan(0.6);
  });

  it('tours every item when idle, most salient first, and stops for a person', () => {
    const field = new AttentionField([0.2, 0.9, 0.5]);
    const visited: number[] = [];
    for (let index = 0; index < 400; index += 1) {
      const landed = field.advance(100);
      if (landed !== -1) visited.push(landed);
    }
    expect(visited[0]).toBe(1);
    expect(new Set(visited).size).toBe(3);
    field.attend(0, 1);
    expect(field.gaze()).toBe(-1);
    expect(field.advance(100)).toBe(-1);
  });

  it('does not wander when motion is reduced', () => {
    const field = new AttentionField([0.2, 0.9], { wander: false });
    for (let index = 0; index < 300; index += 1) expect(field.advance(100)).toBe(-1);
  });
});
