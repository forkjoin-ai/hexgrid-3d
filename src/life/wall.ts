/**
 * THE WALL — the same cells as the sphere, laid out flat.
 *
 * Every sphere cell is given one hexagon in a plain rectangular lattice, so a board can be
 * unrolled and rolled up again without any cell being made or lost. Neighbours on the sphere
 * stay neighbours, or nearly, wherever a flat layout allows it; a sphere cannot be flattened
 * without tearing, and the tears are closed by the game itself: the wall has its own
 * neighbours, so stranded cells starve and the gaps are settled again.
 *
 * THE RING is the same wall with its opposite edges made neighbours: rolled into a tube and the
 * tube closed on itself. A sphere of frequency f has 10f² + 2 cells, and 10f² of them always
 * make whole rows, an even number of them, which is what closing both ways takes. The two left
 * over stick out of the wall's first and last rows, and have no neighbours on the ring.
 */

import type { GeoHexCell } from '@a0n/aeon-3d/geohex-wasm';
import { EMPTY, type LifeTopology } from './attention-life';

/** Height of the wall in sphere radii: it fills the view about as well as the sphere does. */
const WALL_HEIGHT = 2.1;
const WALL_ASPECT = 1.7;

export interface Wall {
  readonly topology: LifeTopology;
  /** Six corners per cell, flat, in step with `sphereCorners`. */
  readonly corners: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  /** The same six corners as longitude and latitude (radians), continuous within a cell. */
  readonly sphereCorners: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  /** The sphere cell across each side, in step with the corners. */
  readonly sphereAcross: ReadonlyArray<readonly number[]>;
  /** The wall cell across each side, or EMPTY at the edge of the wall. */
  readonly across: ReadonlyArray<readonly number[]>;
  /** The same cells with opposite edges joined. */
  readonly ring: LifeTopology & { readonly period: readonly [number, number] };
  readonly ringAcross: ReadonlyArray<readonly number[]>;
  /** The two cells that are no part of the ring. */
  readonly spare: readonly number[];
  readonly width: number;
  readonly height: number;
  /** Cells along the long way (wall x / ring longitude) and across it. */
  readonly columns: number;
  readonly rows: number;
  /** Centre to corner. */
  readonly cellRadius: number;
}

const turn = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

export function buildWall(cells: readonly GeoHexCell[], mode: 'wall' | 'knot' = 'wall'): Wall {
  const count = cells.length;
  let rows = 2;
  if (mode === 'knot') {
    // A knot sleeve wants a chart much longer along the knot than around the
    // tube. Choose the even factor of the ring cells nearest the board's
    // frequency whose columns/rows aspect is at least 7 — enough for a
    // standard T(2,3) tube to close without overlapping itself. The two
    // spare cells still sit out.
    const ringCount = count - 2;
    const frequency = Math.round(Math.sqrt(ringCount / 10));
    const candidates: number[] = [];
    for (let tall = 2; tall <= ringCount / 4; tall += 2) if (ringCount % tall === 0) candidates.push(tall);
    const roomy = candidates.filter((tall) => ringCount / tall / tall >= 7);
    const pool = roomy.length > 0 ? roomy : candidates;
    rows = pool.reduce((best, tall) => (Math.abs(tall - frequency) < Math.abs(best - frequency) ? tall : best), pool[0] ?? 2);
  } else {
    const misfit = (tall: number): number => Math.abs(Math.log(((count - 2) / tall / tall) * (2 / Math.sqrt(3)) / WALL_ASPECT));
    for (let tall = 2; tall <= (count - 2) / 4; tall += 2) if ((count - 2) % tall === 0 && misfit(tall) < misfit(rows)) rows = tall;
  }
  const columns = (count - 2) / rows;
  const radius = WALL_HEIGHT / (1.5 * rows + 0.5);
  const step = Math.sqrt(3) * radius;

  // PLACES, row by row. The spare two stick out at the right of the first row and the left of the last.
  const places: Array<{ row: number; column: number }> = [];
  const starts: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    starts.push(places.length);
    for (let column = row === rows - 1 ? -1 : 0; column < columns + (row === 0 ? 1 : 0); column += 1) places.push({ row, column });
  }
  starts.push(places.length);
  const indexAt = (row: number, column: number): number => starts[row]! + column + (row === rows - 1 ? 1 : 0);
  const placeAt = (row: number, column: number): number => {
    if (row < 0 || row >= rows || column < (row === rows - 1 ? -1 : 0) || column >= columns + (row === 0 ? 1 : 0)) return EMPTY;
    return indexAt(row, column);
  };
  const ringAt = (row: number, column: number): number => indexAt((row + rows) % rows, (column + columns) % columns);
  const x = places.map(({ row, column }) => (column - (columns - 1) / 2 + (row % 2 === 1 ? 0.25 : -0.25)) * step);
  const y = places.map(({ row }) => ((rows - 1) / 2 - row) * 1.5 * radius);
  // Side k of a hexagon whose corners start at the top right (30 degrees) and run CCW.
  const sides = (at: typeof placeAt, row: number, column: number): number[] => {
    const odd = row % 2 === 1 ? 1 : 0;
    return [
      at(row - 1, column + odd),
      at(row - 1, column + odd - 1),
      at(row, column - 1),
      at(row + 1, column + odd - 1),
      at(row + 1, column + odd),
      at(row, column + 1),
    ];
  };
  const besides = places.map(({ row, column }) => sides(placeAt, row, column));
  const isSpare = ({ column }: { column: number }): boolean => column < 0 || column >= columns;
  const besidesOnRing = places.map((place) =>
    isSpare(place) ? new Array<number>(6).fill(EMPTY) : sides(ringAt, place.row, place.column)
  );

  // WHO GOES WHERE. An equal-area unrolling (rows by height, columns by longitude)...
  const lon = cells.map((cell) => Math.atan2(cell.center[0], cell.center[2]));
  const byHeight = cells.map((_, index) => index).sort((a, b) => cells[b]!.center[1] - cells[a]!.center[1] || a - b);
  const cellAt: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    cellAt.push(...byHeight.slice(starts[row], starts[row + 1]).sort((a, b) => lon[a]! - lon[b]! || a - b));
  }
  const placeOf = new Array<number>(count);
  cellAt.forEach((cell, place) => {
    placeOf[cell] = place;
  });
  // ...then neighbours swap places while that brings sphere neighbours closer together.
  // Pairs on either side of the cut are left out: nothing can bring them together.
  const kin = cells.map((cell, index) => cell.neighbors.filter((other) => Math.abs(lon[index]! - lon[other]!) < Math.PI));
  const strain = (cell: number, place: number, other: number, otherPlace: number): number => {
    let sum = 0;
    for (const next of kin[cell]!) {
      const there = next === other ? otherPlace : placeOf[next]!;
      sum += (x[place]! - x[there]!) ** 2 + (y[place]! - y[there]!) ** 2;
    }
    return sum;
  };
  for (let sweep = 0; sweep < 60; sweep += 1) {
    let swapped = 0;
    for (let place = 0; place < count; place += 1) {
      for (const beside of besides[place]!) {
        if (beside <= place) continue;
        const a = cellAt[place]!;
        const b = cellAt[beside]!;
        const now = strain(a, place, b, beside) + strain(b, beside, a, place);
        const then = strain(a, beside, b, place) + strain(b, place, a, beside);
        if (then >= now - 1e-9) continue;
        cellAt[place] = b;
        cellAt[beside] = a;
        placeOf[a] = beside;
        placeOf[b] = place;
        swapped += 1;
      }
    }
    if (swapped === 0) break;
  }

  const named = (which: ReadonlyArray<readonly number[]>): number[][] =>
    cells.map((_, cell) => which[placeOf[cell]!]!.map((place) => (place === EMPTY ? EMPTY : cellAt[place]!)));
  const joined = (which: ReadonlyArray<readonly number[]>): number[][] => which.map((all) => all.filter((other) => other !== EMPTY));
  const across = named(besides);
  const ringAcross = named(besidesOnRing);
  const centers = cells.map((_, cell) => [x[placeOf[cell]!]!, y[placeOf[cell]!]!, 0] as const);
  const corners = cells.map((_, cell) =>
    [30, 90, 150, 210, 270, 330].map((degrees): readonly [number, number] => {
      const angle = (degrees * Math.PI) / 180;
      return [x[placeOf[cell]!]! + radius * Math.cos(angle), y[placeOf[cell]!]! + radius * Math.sin(angle)];
    })
  );
  const sphereCorners = cells.map((cell, index) => sixCorners(cell, lon[index]!));
  return {
    topology: { neighbors: joined(across), centers },
    ring: { neighbors: joined(ringAcross), centers, period: [columns * step, rows * 1.5 * radius] },
    ringAcross,
    spare: places.flatMap((place, index) => (isSpare(place) ? [cellAt[index]!] : [])),
    corners,
    sphereCorners,
    sphereAcross: cells.map((cell, index) => acrossSphere(cells, cell, sphereCorners[index]!)),
    across,
    width: (columns + 1.5) * step,
    height: WALL_HEIGHT,
    columns,
    rows,
    cellRadius: radius,
  };
}

/**
 * A cell's corners in the order of a wall hexagon's, so it does not spin on the way over.
 * A pentagon repeats one corner; the side between the two copies has no length.
 */
function sixCorners(cell: GeoHexCell, lon: number): ReadonlyArray<readonly [number, number]> {
  const [cx, cy, cz] = cell.center;
  const flat = Math.hypot(cx, cz) || 1;
  const east = [cz / flat, 0, -cx / flat] as const;
  const north = [(-cy * cx) / flat, flat, (-cy * cz) / flat] as const;
  const ring = cell.corners.map((corner) => {
    const right = corner[0] * east[0] + corner[2] * east[2];
    const up = corner[0] * north[0] + corner[1] * north[1] + corner[2] * north[2];
    return {
      angle: Math.atan2(up, right),
      at: [
        lon + turn(Math.atan2(corner[0], corner[2]) - lon),
        Math.asin(Math.max(-1, Math.min(1, corner[1]))),
      ] as const,
    };
  });
  let best = ring;
  let bestTwist = Infinity;
  for (let twin = 0; twin < (ring.length === 6 ? 1 : ring.length); twin += 1) {
    const six = ring.length === 6 ? ring : [...ring.slice(0, twin + 1), ...ring.slice(twin)];
    for (let shift = 0; shift < 6; shift += 1) {
      const turned = six.map((_, index) => six[(index + shift) % 6]!);
      const twist = turned.reduce((sum, { angle }, index) => sum + turn(angle - ((30 + 60 * index) * Math.PI) / 180) ** 2, 0);
      if (twist < bestTwist) {
        bestTwist = twist;
        best = turned;
      }
    }
  }
  return best.map(({ at }) => at);
}

/** For each side, the neighbour whose centre lies beyond the middle of it. */
function acrossSphere(
  cells: readonly GeoHexCell[],
  cell: GeoHexCell,
  corners: ReadonlyArray<readonly [number, number]>
): number[] {
  const unit = ([lon, lat]: readonly [number, number]): readonly [number, number, number] => [
    Math.cos(lat) * Math.sin(lon),
    Math.sin(lat),
    Math.cos(lat) * Math.cos(lon),
  ];
  return corners.map((corner, side) => {
    const a = unit(corner);
    const b = unit(corners[(side + 1) % 6]!);
    let best: number = EMPTY;
    let bestDot = -Infinity;
    for (const other of cell.neighbors) {
      const c = cells[other]!.center;
      const dot = c[0] * (a[0] + b[0]) + c[1] * (a[1] + b[1]) + c[2] * (a[2] + b[2]);
      if (dot > bestDot) {
        bestDot = dot;
        best = other;
      }
    }
    return best;
  });
}
