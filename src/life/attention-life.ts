/**
 * ATTENTION-LIFE — Conway's game, where the thing that keeps a cell alive is attention.
 *
 * Every item on the board (a picture, a paragraph, a video) owns cells. Each generation it
 * receives an integer INCOME of attention and spends it under local, neighbour-counting
 * rules. All owners read the previous generation and move at once, as in Conway's game.
 *
 *   rent      a live cell costs rent; a rim cell costs more than an interior one, so compact
 *             territory is cheaper than tendrils
 *   survive   rent is paid outward from the nucleus; a cell that cannot be paid for has
 *             `grace` generations left, then starves — neglect eats the rim first
 *   lonely    fewer than 2 neighbours of its own: dies (underpopulation)
 *   severed   no path of its own cells back to the nucleus: dies
 *   birth     an empty cell with 2+ neighbours of one owner is born to it, if that owner
 *             has income left over
 *   capture   a rival's cell falls to an owner with strictly more income that touches it with
 *             2+ cells, when neighbours x income outweighs the rival's. The weight is what
 *             lets a front move: on a straight border the defender always has more neighbours
 *   nucleus   each item keeps one cell that is free and cannot die: ignored, not erased
 *
 * Area is therefore bought by attention (roughly income / rent), and WHERE it grows is
 * decided by neighbours. Integer arithmetic and index tie-breaks only: the same incomes
 * produce the same board on every machine. No `Math.random`.
 */

export interface LifeTopology {
  /** Neighbour indices per cell. Must be symmetric. */
  readonly neighbors: ReadonlyArray<readonly number[]>;
  /** Cell centres on the unit sphere; used to grow territories as discs, not stars. */
  readonly centers: ReadonlyArray<readonly [number, number, number]>;
  /** On a board whose edges meet: how far across and up before coming back to the same place. */
  readonly period?: readonly [number, number];
}

export interface LifeRule {
  /** Rent by number of same-owner neighbours, 0..6. */
  readonly rent: readonly number[];
  readonly birthCost: number;
  readonly captureCost: number;
  readonly birthNeighbors: number;
  readonly captureNeighbors: number;
  readonly grace: number;
}

export const ATTENTION_LIFE_RULE: LifeRule = {
  rent: [16, 16, 14, 12, 11, 10, 10],
  birthCost: 16,
  captureCost: 24,
  birthNeighbors: 2,
  captureNeighbors: 2,
  grace: 2,
};

export const EMPTY = -1;

export interface LifeState {
  readonly generation: number;
  /** Owner per cell, or EMPTY. */
  readonly owner: Int32Array;
  /** Unpaid generations a cell can still survive. */
  readonly grace: Int32Array;
  /** The immortal cell of each owner, or EMPTY for a slot nobody holds. */
  readonly nucleus: readonly number[];
}

export interface LifeStep {
  readonly state: LifeState;
  readonly births: number;
  readonly captures: number;
  readonly deaths: number;
}

export function createLife(cellCount: number, nuclei: readonly number[], rule = ATTENTION_LIFE_RULE): LifeState {
  const owner = new Int32Array(cellCount).fill(EMPTY);
  const grace = new Int32Array(cellCount);
  nuclei.forEach((cell, item) => {
    if (cell === EMPTY) return;
    if (!Number.isInteger(cell) || cell < 0 || cell >= cellCount) {
      throw new RangeError('nucleus ' + String(cell) + ' is not a cell');
    }
    if (owner[cell] !== EMPTY) throw new RangeError('two nuclei share cell ' + String(cell));
    owner[cell] = item;
    grace[cell] = rule.grace;
  });
  return { generation: 0, owner, grace, nucleus: [...nuclei] };
}

/** A new item is born at `cell`: whatever `item` held before is gone, and it starts from one cell. */
export function seed(state: LifeState, item: number, cell: number, rule = ATTENTION_LIFE_RULE): LifeState {
  if (state.nucleus.some((other, index) => other === cell && index !== item)) {
    throw new RangeError('cell ' + String(cell) + ' is another nucleus');
  }
  const cleared = bury(state, item);
  const owner = new Int32Array(cleared.owner);
  const grace = new Int32Array(cleared.grace);
  owner[cell] = item;
  grace[cell] = rule.grace;
  return { ...cleared, owner, grace, nucleus: state.nucleus.map((held, index) => (index === item ? cell : held)) };
}

/** An item leaves the board, nucleus and all. */
export function bury(state: LifeState, item: number): LifeState {
  return {
    ...state,
    owner: state.owner.map((held) => (held === item ? EMPTY : held)),
    grace: state.grace.map((left, cell) => (state.owner[cell] === item ? 0 : left)),
    nucleus: state.nucleus.map((cell, index) => (index === item ? EMPTY : cell)),
  };
}

/** Squared chord on the unit sphere, quantized so ordering is integer-exact. */
/** The short way from one place to another on a line that comes back every `period`. */
export const wrapped = (gap: number, period: number): number => gap - period * Math.round(gap / period);

/** Squared distance between two cells, as a whole number so that ties are exact. */
export function distanceKey(topology: LifeTopology, a: number, b: number): number {
  const p = topology.centers[a]!;
  const q = topology.centers[b]!;
  const { period } = topology;
  const x = period === undefined ? p[0] - q[0] : wrapped(p[0] - q[0], period[0]);
  const y = period === undefined ? p[1] - q[1] : wrapped(p[1] - q[1], period[1]);
  const z = p[2] - q[2];
  return Math.round((x * x + y * y + z * z) * 1e6);
}

function ownCount(topology: LifeTopology, owner: Int32Array, cell: number, item: number): number {
  let count = 0;
  for (const next of topology.neighbors[cell]!) if (owner[next] === item) count += 1;
  return count;
}

/** The owner's cells reachable from its nucleus through its own cells. */
function connected(topology: LifeTopology, owner: Int32Array, nucleus: number, item: number): number[] {
  const seen = new Set<number>([nucleus]);
  const queue = [nucleus];
  for (let at = 0; at < queue.length; at += 1) {
    for (const next of topology.neighbors[queue[at]!]!) {
      if (owner[next] !== item || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return queue;
}

interface Claim {
  readonly item: number;
  readonly count: number;
  readonly income: number;
}

/** One synchronous generation. `income[k]` is item k's attention this generation. */
export function stepLife(
  topology: LifeTopology,
  state: LifeState,
  income: ArrayLike<number>,
  rule: LifeRule = ATTENTION_LIFE_RULE
): LifeStep {
  const old = state.owner;
  const owner = new Int32Array(old);
  const grace = new Int32Array(state.grace);
  const nuclei = new Set(state.nucleus);
  const claims = new Map<number, Claim>();
  const kept = new Uint8Array(old.length);

  state.nucleus.forEach((nucleus, item) => {
    if (nucleus === EMPTY) return;
    const purse = Math.max(0, Math.floor(income[item] ?? 0));
    let left = purse;
    const cells = connected(topology, old, nucleus, item)
      .map((cell) => ({ cell, distance: distanceKey(topology, cell, nucleus) }))
      .sort((a, b) => a.distance - b.distance || a.cell - b.cell);

    const frontier = new Map<number, number>();
    for (const { cell } of cells) {
      for (const next of topology.neighbors[cell]!) {
        if (old[next] === item || nuclei.has(next) || frontier.has(next)) continue;
        frontier.set(next, distanceKey(topology, next, nucleus));
      }
      if (cell === nucleus) {
        kept[cell] = 1;
        grace[cell] = rule.grace;
        continue;
      }
      const count = ownCount(topology, old, cell, item);
      const besideNucleus = topology.neighbors[cell]!.includes(nucleus);
      if (count < 2 && !besideNucleus) continue;
      const rent = rule.rent[Math.min(count, rule.rent.length - 1)]!;
      if (left >= rent) {
        left -= rent;
        grace[cell] = rule.grace;
        kept[cell] = 1;
      } else if (grace[cell]! > 0) {
        // ONE UNPAID CELL CLOSES THE PURSE: a cheaper cell farther out must not be paid
        // ahead of it, or neglect would punch holes instead of eating the rim.
        left = 0;
        grace[cell] = grace[cell]! - 1;
        kept[cell] = 1;
      } else {
        left = 0;
      }
    }

    const wanted = [...frontier].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    for (const [cell] of wanted) {
      if (left < rule.birthCost) break;
      const count = ownCount(topology, old, cell, item);
      const rival = old[cell]!;
      const home = topology.neighbors[cell]!.includes(nucleus);
      if (rival === EMPTY) {
        if (count < rule.birthNeighbors && !home) continue;
        left -= rule.birthCost;
      } else {
        // HOME GROUND. The ring around a nucleus is its own: it can always be taken back,
        // whoever is richer, and never be taken. Without this an item born inside a larger
        // one is one cell for ever, since a lone cell can never outnumber its neighbours.
        const rivalHome = topology.neighbors[cell]!.includes(state.nucleus[rival]!);
        if (rivalHome || left < rule.captureCost) continue;
        if (!home) {
          if (count < rule.captureNeighbors) continue;
          const rivalPurse = Math.max(0, Math.floor(income[rival] ?? 0));
          if (purse <= rivalPurse) continue;
          if (count * purse <= ownCount(topology, old, cell, rival) * rivalPurse) continue;
        }
        left -= rule.captureCost;
      }
      const held = claims.get(cell);
      if (
        held === undefined ||
        count > held.count ||
        (count === held.count && (purse > held.income || (purse === held.income && item < held.item)))
      ) {
        claims.set(cell, { item, count, income: purse });
      }
    }
  });

  let births = 0;
  let captures = 0;
  let deaths = 0;
  for (let cell = 0; cell < old.length; cell += 1) {
    const claim = claims.get(cell);
    if (claim !== undefined) {
      if (old[cell] === EMPTY) births += 1;
      else captures += 1;
      owner[cell] = claim.item;
      grace[cell] = rule.grace;
    } else if (old[cell] !== EMPTY && kept[cell] === 0) {
      deaths += 1;
      owner[cell] = EMPTY;
      grace[cell] = 0;
    }
  }
  return {
    state: { generation: state.generation + 1, owner, grace, nucleus: state.nucleus },
    births,
    captures,
    deaths,
  };
}

/**
 * The same game on other ground. Every item keeps its nucleus and as many cells as it had,
 * gathered round that nucleus by the new neighbours and distances.
 */
export function resettle(topology: LifeTopology, state: LifeState, rule = ATTENTION_LIFE_RULE): LifeState {
  const left = Array.from(territory(state));
  const owner = new Int32Array(state.owner.length).fill(EMPTY);
  const grace = new Int32Array(owner.length);
  const take = (cell: number, item: number): void => {
    owner[cell] = item;
    grace[cell] = rule.grace;
    left[item]! -= 1;
  };
  const wanted: Array<{ item: number; cell: number; pull: number }> = [];
  state.nucleus.forEach((nucleus, item) => {
    if (nucleus === EMPTY) return;
    const size = left[item]!;
    take(nucleus, item);
    owner.forEach((_, cell) => {
      // Nearness in units of the item's own size, so that borders fall between neighbours.
      if (cell !== nucleus) wanted.push({ item, cell, pull: distanceKey(topology, cell, nucleus) / size });
    });
  });
  wanted.sort((a, b) => a.pull - b.pull || a.item - b.item || a.cell - b.cell);
  for (const { item, cell } of wanted) if (owner[cell] === EMPTY && left[item]! > 0) take(cell, item);
  // What a neighbour cut off would starve at once; leave it empty to begin with.
  state.nucleus.forEach((nucleus, item) => {
    if (nucleus === EMPTY) return;
    const joined = new Set(connected(topology, owner, nucleus, item));
    owner.forEach((held, cell) => {
      if (held !== item || joined.has(cell)) return;
      owner[cell] = EMPTY;
      grace[cell] = 0;
    });
  });
  return { ...state, owner, grace };
}

/** Cells held by each item. */
export function territory(state: LifeState): Int32Array {
  const counts = new Int32Array(state.nucleus.length);
  for (const item of state.owner) if (item !== EMPTY) counts[item] = counts[item]! + 1;
  return counts;
}

/**
 * Choose a nucleus per item. The first item takes the cell nearest +Z (where the camera
 * starts). Items of one `group` are placed beside each other, so related things border
 * each other and compete for the same ground.
 */
export function placeNuclei(topology: LifeTopology, groups: ReadonlyArray<number>): number[] {
  const count = groups.length;
  if (count === 0) return [];
  if (count * 7 > topology.centers.length) throw new RangeError('too many items for this board');
  // Evenly spaced sites (Fibonacci sphere), snapped to distinct cells.
  const golden = Math.PI * (3 - Math.sqrt(5));
  const taken = new Set<number>();
  const sites: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const z = 1 - (2 * index + 1) / count;
    const radius = Math.sqrt(Math.max(0, 1 - z * z));
    const angle = index * golden;
    const point = [radius * Math.cos(angle), radius * Math.sin(angle), count === 1 ? 1 : z] as const;
    let best = -1;
    let bestDot = -Infinity;
    topology.centers.forEach((center, cell) => {
      if (taken.has(cell)) return;
      const dot = center[0] * point[0] + center[1] * point[1] + center[2] * point[2];
      if (dot > bestDot) {
        bestDot = dot;
        best = cell;
      }
    });
    taken.add(best);
    sites.push(best);
  }
  const free = new Set(sites);
  const placed: number[] = new Array<number>(count).fill(-1);
  const order = groups
    .map((group, item) => ({ group, item, first: groups.indexOf(group) }))
    .sort((a, b) => a.first - b.first || a.item - b.item);
  for (const { group, item } of order) {
    const kin = placed.filter((cell, other) => cell !== -1 && groups[other] === group);
    const anchors = kin.length > 0 ? kin : placed.filter((cell) => cell !== -1);
    let best = -1;
    let bestScore = Infinity;
    for (const cell of free) {
      const score =
        anchors.length === 0
          ? -topology.centers[cell]![2]
          : Math.min(...anchors.map((other) => distanceKey(topology, cell, other)));
      if (score < bestScore) {
        bestScore = score;
        best = cell;
      }
    }
    free.delete(best);
    placed[item] = best;
  }
  return placed;
}
