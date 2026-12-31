/**
 * THE CHAMBER — a board of pictures, text and video that lives on attention.
 *
 * Things enter it and leave it while it runs: `admit` puts new items in empty places, and
 * when there are none, in the places of whatever is being attended to least.
 *
 * `createChamber(canvas, options)` wires the pieces: the rule (`attention-life.ts`), where
 * attention comes from (`attention.ts`), what each item shows (`media.ts`), the shapes the
 * board can take (`wall.ts`, `pose.ts`) and the picture (`renderer.ts`). It owns the camera,
 * the pointer and the clock, and no DOM but the canvas.
 *
 * HANDS. Drag moves the board. A tap chooses an item and a second tap opens it; a long press
 * goes into it. Pulling past the edge of what can be moved travels: past the left edge is
 * back, past the right is forward, past the top is refresh.
 */

import { generateGeoHexSphere } from '@a0n/aeon-3d/geohex-wasm';
import { AttentionField, type AttentionOptions } from './attention';
import {
  ATTENTION_LIFE_RULE,
  EMPTY,
  bury,
  createLife,
  distanceKey,
  placeNuclei,
  resettle,
  seed,
  stepLife,
  territory,
  wrapped,
  type LifeState,
  type LifeTopology,
} from './attention-life';
import {
  LAYER_SIZE,
  accent,
  drawCard,
  loadMedia,
  type ChamberFinish,
  type HexItem,
  type LoadedMedia,
  type MediaArm,
  type TritonDecoders,
} from './media';
import { FIELD_OF_VIEW, FOCAL, KNOT, RING_SWELL, knotMetrics, knotPlace, knotTubeRadius, lookFrom, place, project, projectAt, turnTo, type KnotMetrics, type KnotSpec, type Pose, type SheetPoint, type Vec3 } from './pose';
import { BoardRenderer, MAX_ITEMS, type BoardSheet, type TerritoryFrame } from './renderer';
import { buildWall, type Wall } from './wall';

/**
 * The same cells as a ball, as a flat wall, as that wall rolled up into a ring (a torus), or that
 * ring turned through the fourth dimension until the viewer is inside its tube.
 */
export type ChamberView = 'sphere' | 'wall' | 'ring' | 'inside' | 'knot';
/** In the order one turns into the next; a change passes through what lies between. */
const FORM = { sphere: 0, wall: 1, ring: 2, inside: 3, knot: 2 } as const;
/** How far the ring leans towards the viewer, radians. */
const RING_TILT = 0.82;
/** Left alone, the ring goes slowly in and out; one way takes this long. */
const DRIFT_MS = 40_000;
export type ChamberTravel = 'back' | 'forward' | 'refresh';

export interface ChamberOptions {
  /** How many items can be here at once. */
  readonly capacity?: number;
  readonly triton?: TritonDecoders;
  /** Goldberg frequency m: the board has 10m^2 + 2 cells. */
  readonly frequency?: number;
  /** Fraction of the board the attention budget can sustain; the rest stays empty. */
  readonly fill?: number;
  readonly generationMs?: number;
  readonly attention?: AttentionOptions;
  readonly reducedMotion?: boolean;
  /** An item became, or stopped being, the one under attention (-1 for none). */
  readonly onFocus?: (item: number) => void;
  /** Opt linked cards into direct activation after a completed tap. */
  readonly openOnTap?: (item: number) => boolean;
  /** An item was asked for: a tap on the item already in focus. */
  readonly onOpen?: (item: number) => void;
  /** A person, not the wandering gaze, attended to an item; 1 is roughly a deliberate look. */
  readonly onLook?: (item: number, amount: number) => void;
  /**
   * While a person is here, a few times a second: how squarely an item is in front of them, 1 in
   * the middle to 0 out of sight, and for how long.
   */
  readonly onSee?: (item: number, facing: number, ms: number) => void;
  /** An item was held down. */
  readonly onHold?: (item: number) => void;
  /** The board is being pulled past an edge; at `amount` 1 letting go will travel. */
  readonly onPull?: (way: ChamberTravel | null, amount: number) => void;
  readonly onTravel?: (way: ChamberTravel) => void;
  readonly view?: ChamberView;
  readonly finish?: ChamberFinish;
  /** The torus knot the knot shape embeds; defaults to T(2,3). */
  readonly knot?: Partial<KnotSpec>;
  /** The board's own gaze came to rest on an item, with nobody at the controls. */
  readonly onGaze?: (item: number) => void;
}

export interface ChamberReport {
  readonly generation: number;
  readonly cells: number;
  readonly occupied: number;
  readonly births: number;
  readonly captures: number;
  readonly deaths: number;
  readonly items: ReadonlyArray<{
    /** The place it holds: what `attend`, `focus` and the callbacks call it. */
    readonly slot: number;
    readonly id: string;
    readonly arm: MediaArm | 'loading' | 'refused';
    readonly refusal: string | null;
    readonly cells: number;
    readonly share: number;
    /** Pictures uploaded; keeps rising only while a video is playing. */
    readonly frames: number;
    /** Where the middle of the territory is on the canvas, CSS px; null when behind. */
    readonly at: readonly [number, number] | null;
  }>;
  readonly focus: number;
  readonly frameMs: number;
  readonly view: ChamberView;
  /** True while the board is changing shape. */
  readonly moving: boolean;
  /** The live torus knot and its auto-fitted rope radius. */
  readonly knot: {
    readonly p: number;
    readonly q: number;
    readonly major: number;
    readonly minor: number;
    readonly tube: number;
    readonly blend: number;
    readonly yaw: number;
    readonly pitch: number;
  };
}

export interface Chamber {
  /**
   * Bring items in, as near as possible to the place `near`. Returns the slot of each, in
   * order. The item in `near` and the one in focus are never displaced.
   */
  admit(items: readonly HexItem[], near?: number): number[];

  /** Session chamber picking; coordinates are relative to the canvas. */
  pickItem?: (x: number, y: number) => number;
  /** Dissolve one item without rebuilding the chamber. */
  remove?: (item: number, done?: () => void) => void;
  restore?: (item: number) => void;
  setDim?: (item: number, dimmed: boolean) => void;

  /** Empty the board. */
  clear(): void;
  /** Give an item attention from outside the canvas (a list, a page, a gaze tracker). */
  attend(item: number, amount?: number): void;
  /** Attend to an item and turn the sphere to face it; -1 lets go. */
  focus(item: number): void;
  /** Change shape. The same cells move over, and the game goes on. */
  show(view: ChamberView): void;
  /** Retune the torus knot (p, q, radii); the sleeve and its rope radius follow. */
  setKnot(next: Partial<KnotSpec>): void;
  /** What the board is made of. */
  finish(finish: ChamberFinish): void;
  zoomBy(factor: number): void;
  /** Back to the whole board, straight on. */
  home(): void;
  /** Stop the clock (the board is out of sight), or start it again. */
  pause(paused: boolean): void;
  report(): ChamberReport;
  dispose(): void;
}

const MAX_PLAYING = 4;
const DRAG_PX = 5;
const HOLD_MS = 480;
/** How far past an edge the board must be pulled to travel. */
const PULL_PX = 110;
const MORPH_MS = 1500;
const MIN_ZOOM = 0.6;
const MAX_ZOOM = 5;
/** A pointer left lying on the board stops counting as a look after this long. */
const STARE_MS = 5000;
/** The item in focus holds attention this long after anyone last did anything. */
const PRESENCE_MS = 20_000;
/** How often what is in front of a person is taken stock of. */
const SEE_MS = 250;

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function angleDelta(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (t: number): number => t * t * (3 - 2 * t);

/** Convert an optional per-item hex colour for the renderer. */
function itemAccent(item?: HexItem): [number, number, number] {
  const color = item?.color;
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return accent(item?.group ?? 0);
  const value = parseInt(color.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

/** The sphere with its tallest cells. */
const OUTER_RADIUS = 1.085;

export function createChamber(canvas: HTMLCanvasElement, options: ChamberOptions): Chamber {
  const capacity = Math.max(1, Math.min(MAX_ITEMS, options.capacity ?? 28));
  const reduced = options.reducedMotion ?? false;
  const sphere = generateGeoHexSphere(options.frequency ?? 12);
  const cells = sphere.cells;
  const round: LifeTopology = {
    neighbors: cells.map((cell) => cell.neighbors),
    centers: cells.map((cell) => cell.center),
  };
  const normalWall = buildWall(cells);
  const knotWall = buildWall(cells, 'knot');
  const middlesOf = (w: Wall): SheetPoint[] => cells.map((cell, index): SheetPoint => {
    const [x, y, z] = cell.center;
    const flat = w.topology.centers[index]!;
    return [Math.atan2(x, z), Math.asin(clamp(y, -1, 1)), flat[0], flat[1]];
  });
  const normalMiddles = middlesOf(normalWall);
  const knotMiddles = middlesOf(knotWall);
  // Whose neighbours count follows the view.
  let view: ChamberView = options.view ?? 'sphere';
  const wall = normalWall;
  const middles = normalMiddles;
  const sheet: BoardSheet = { wall, across: wall.sphereAcross, middles, knot: knotWall };
  interface KnotCurve {
    readonly spec: KnotSpec;
    readonly metrics: KnotMetrics;
    readonly tube: number;
  }
  const sleeveCurve = (spec: KnotSpec): KnotCurve => {
    const metrics = knotMetrics(spec);
    return { spec, metrics, tube: knotTubeRadius(knotWall.columns, knotWall.rows, metrics) };
  };
  let sleeveFrom: KnotCurve = sleeveCurve({ ...KNOT, ...(options.knot ?? {}) });
  let sleeveTo: KnotCurve = sleeveFrom;
  let sleeveBlend = 0;
  let sleevePending: Partial<KnotSpec> | null = null;
  let knotTube = sleeveFrom.tube;
  const KNOT_TYPE_MS = 1200;
  const knotPeriod = knotWall.ring.period;
  const topology = (): LifeTopology => {
    if (view === 'sphere') return round;
    if (view === 'wall') return normalWall.topology;
    if (view === 'knot') return knotWall.ring;
    return normalWall.ring;
  };
  const period = wall.ring.period;
  const ringSize: readonly [number, number] = [period[1] / (2 * Math.PI), period[0] / (2 * Math.PI)];
  const inFour: readonly [number, number] = [ringSize[0] / Math.hypot(...ringSize), ringSize[1] / Math.hypot(...ringSize)];
  const ringGrow = ((ringSize[1] * RING_SWELL + ringSize[0]) * (1 - inFour[0])) / inFour[1];
  /** The short way along an axis of the sheet, where its edges meet. */
  const ringed = (): boolean => FORM[view] >= FORM.ring;
  const short = (gap: number, axis: 0 | 1): number => (ringed() ? wrapped(gap, period[axis]) : gap);
  const attention = new AttentionField(new Array<number>(capacity).fill(0), {
    ...options.attention,
    wander: !reduced && (options.attention?.wander ?? true),
  });
  const budget = Math.round(cells.length * (options.fill ?? 0.72) * ATTENTION_LIFE_RULE.rent[5]!);

  let finish: ChamberFinish = options.finish ?? 'film';
  let renderer = new BoardRenderer(canvas, sheet, capacity);
  // Every place is chosen once; an empty one is a nucleus nobody holds.
  const homes = placeNuclei(round, new Array<number>(capacity).fill(0));
  // ...and has to have neighbours in every view.
  const spare = new Set([...normalWall.spare, ...knotWall.spare]);
  homes.forEach((home, index) => {
    if (spare.has(home)) homes[index] = cells[home]!.neighbors.find((cell) => !homes.includes(cell) && !spare.has(cell))!;
  });
  let life: LifeState = { ...createLife(cells.length, []), nucleus: homes.map(() => EMPTY) };
  const before = Int32Array.from(life.owner);
  const progress = new Float32Array(cells.length).fill(1);
  const tally = { births: 0, captures: 0, deaths: 0 };

  // ---- media -------------------------------------------------------------------------
  interface Slot {
    readonly item: HexItem;
    readonly picture: HTMLCanvasElement;
    readonly context: CanvasRenderingContext2D;
    media: LoadedMedia | null;
    refusal: string | null;
    frames: number;
    exitingAt?: number;
    exitTimer?: number;
    dimmed?: boolean;
    paintedFade?: number;
  }
  const slots: Array<Slot | null> = new Array<Slot | null>(capacity).fill(null);
  const occupied = (): number[] => slots.flatMap((slot, index) => (slot === null ? [] : [index]));

  const fillSlot = (index: number, item: HexItem): void => {
    const picture = slots[index]?.picture ?? document.createElement('canvas');
    picture.width = LAYER_SIZE;
    picture.height = LAYER_SIZE;
    const context = picture.getContext('2d');
    if (context === null) throw new Error('chamber: no 2d canvas');
    // Every item is readable at once: its card shows until its picture arrives, and stays
    // if the picture never does.
    drawCard(context, item, finish);
    renderer.upload(index, picture, false);
    const slot: Slot = { item, picture, context, media: null, refusal: null, frames: 0 };
    slots[index]?.media?.close();
    slots[index] = slot;
    void loadMedia(item, options.triton, () => finish).then(
      (media) => {
        // The place may have been given away while this was loading.
        if (slots[index] === slot) slot.media = media;
        else media.close();
      },
      (error: unknown) => {
        slot.refusal = error instanceof Error ? error.message : String(error);
      }
    );
  };

  // ---- territories -------------------------------------------------------------------
  let counts = territory(life);
  interface Ground {
    center: Vec3;
    radius: number;
    /** On the wall: x, y, radius. */
    wall: Vec3;
    /** On the knot chart: x, y, radius. */
    knotWall: Vec3;
  }
  const groundAt = (cell: number): Ground => ({
    center: [...cells[cell]!.center] as Vec3,
    radius: 0.05,
    wall: [middles[cell]![2], middles[cell]![3], wall.cellRadius],
    knotWall: [knotMiddles[cell]![2], knotMiddles[cell]![3], knotWall.cellRadius],
  });
  const frames = homes.map(groundAt);
  const targets = homes.map(groundAt);
  /** The cell in the middle of each territory. */
  const anchors = [...homes];

  const measure = (): void => {
    counts = territory(life);
    const held: number[][] = homes.map(() => []);
    life.owner.forEach((item, cell) => {
      if (item !== EMPTY) held[item]!.push(cell);
    });
    targets.forEach((target, item) => {
      const mine = held[item]!;
      if (mine.length === 0) return;
      const sum: Vec3 = [0, 0, 0];
      const [, , fromX, fromY] = middles[mine[0]!]!;
      const [, , fromKnotX, fromKnotY] = knotMiddles[mine[0]!]!;
      let x = 0;
      let y = 0;
      let knotX = 0;
      let knotY = 0;
      for (const cell of mine) {
        const center = cells[cell]!.center;
        for (const axis of [0, 1, 2] as const) sum[axis] += center[axis];
        x += short(middles[cell]![2] - fromX, 0);
        y += short(middles[cell]![3] - fromY, 1);
        knotX += wrapped(knotMiddles[cell]![2] - fromKnotX, knotPeriod[0]);
        knotY += wrapped(knotMiddles[cell]![3] - fromKnotY, knotPeriod[1]);
      }
      const center = normalize(sum);
      x = short(fromX + x / mine.length, 0);
      y = short(fromY + y / mine.length, 1);
      knotX = wrapped(fromKnotX + knotX / mine.length, knotPeriod[0]);
      knotY = wrapped(fromKnotY + knotY / mine.length, knotPeriod[1]);
      // How far the cells really reach, against the radius of a round patch with as many.
      let reach = 0;
      let reachFlat = 0;
      let reachKnot = 0;
      let nearest = Infinity;
      for (const cell of mine) {
        const c = cells[cell]!.center;
        const angle = Math.acos(Math.min(1, c[0] * center[0] + c[1] * center[1] + c[2] * center[2]));
        const flat = Math.hypot(short(middles[cell]![2] - x, 0), short(middles[cell]![3] - y, 1));
        const flatKnot = Math.hypot(
          wrapped(knotMiddles[cell]![2] - knotX, knotPeriod[0]),
          wrapped(knotMiddles[cell]![3] - knotY, knotPeriod[1])
        );
        reach = Math.max(reach, angle);
        reachFlat = Math.max(reachFlat, flat);
        reachKnot = Math.max(reachKnot, flatKnot);
        const off = view === 'sphere' ? angle : view === 'knot' ? flatKnot : flat;
        if (off < nearest) {
          nearest = off;
          anchors[item] = cell;
        }
      }
      const cap = Math.acos(Math.max(-1, 1 - (2 * mine.length) / cells.length));
      const disc = wall.cellRadius * Math.sqrt((mine.length * 1.5 * Math.sqrt(3)) / Math.PI);
      const knotDisc = knotWall.cellRadius * Math.sqrt((mine.length * 1.5 * Math.sqrt(3)) / Math.PI);
      // A picture covers its ground; a card must stay whole, so it keeps to the round part.
      const picture = (slots[item]?.media?.arm ?? 'text') !== 'text';
      target.center = center;
      target.radius = Math.max(cap * 0.98, picture ? reach * 0.95 : 0);
      target.wall = [x, y, Math.max(disc * 0.98, picture ? reachFlat * 0.98 : 0)];
      target.knotWall = [knotX, knotY, Math.max(knotDisc * 0.98, picture ? reachKnot * 0.98 : 0)];
    });
  };
  measure();

  /** Take a new state, remembering what each changed cell used to show. */
  const become = (next: LifeState): void => {
    for (let cell = 0; cell < cells.length; cell += 1) {
      if (next.owner[cell] === life.owner[cell]) continue;
      before[cell] = life.owner[cell]!;
      progress[cell] = reduced ? 1 : 0;
    }
    life = next;
  };
  const generation = (): void => {
    const step = stepLife(topology(), life, attention.income(budget));
    become(step.state);
    tally.births += step.births;
    tally.captures += step.captures;
    tally.deaths += step.deaths;
    measure();
  };

  // ---- shape and camera --------------------------------------------------------------
  /** 0 a sphere, 1 a wall, 2 a ring, 3 inside it, and everything in between. */
  let form: number = FORM[view];
  let formFrom = form;
  let formLeft = 0;
  /** Blend from the ordinary shape (sphere/wall/ring/inside) to the knot sleeve. */
  let knotMorph = view === 'knot' ? 1 : 0;
  let knotFrom = knotMorph;
  let knotTo = knotMorph;
  let drift = 1;

  /** What the hand has done in each view: sphere yaw and pitch, wall pan, ring turn and roll. */
  const rolledBy: [number, number] = [0, 0];
  const hand: Record<ChamberView, [number, number]> = { sphere: [0, 0.18], wall: [0, 0], ring: rolledBy, inside: rolledBy, knot: [0, 0.35] };
  let zoom = 1;
  let spin: [number, number] = [0, 0];
  let aim: [number, number] | null = null;
  let focused = -1;
  let hovered = -1;
  let pointer: { x: number; y: number } | null = null;
  let pointerMovedAt = 0;
  let lastActAt = -Infinity;
  let clipped = '';
  let paused = false;
  interface Drag {
    x: number;
    y: number;
    readonly startX: number;
    readonly startY: number;
    readonly since: number;
    moved: boolean;
    held: boolean;
  }
  const drags = new Map<number, Drag>();
  const pull: [number, number] = [0, 0];

  const aspect = (): number => Math.max(0.1, canvas.clientWidth / Math.max(1, canvas.clientHeight));
  const ringDistance = (): number => {
    const wide = ringSize[1] * RING_SWELL + ringSize[0] + 0.17;
    const high = ringSize[1] * RING_SWELL * Math.sin(RING_TILT) + ringSize[0] + 0.17;
    return Math.max(high, wide / aspect()) * FOCAL + 0.5;
  };
  const distance = (form: number, knotBlend = knotMorph): number => {
    // Fit the sphere (radius ~1.1 with raised cells) in the shorter direction.
    const half = Math.min(FIELD_OF_VIEW / 2, Math.atan(Math.tan(FIELD_OF_VIEW / 2) * aspect()));
    const ball = 1.09 / Math.sin(half);
    // The knot's own reach: the trefoil curve plus the hose around it.
    const hose = (sleeveTo.spec.major + sleeveTo.spec.minor + knotTube) * 1.06 / Math.sin(half) + 0.4;
    // The wall fills the height; a narrow window sees part of it and moves across. Halfway,
    // the sheet needs a little more room than either.
    const bent = 1.32 * FOCAL + 0.4;
    const flat = (wall.height / 2) * 1.04 * FOCAL;
    const at = form < 0.5 ? mix(ball, bent, form * 2) : form < 1 ? mix(bent, flat, form * 2 - 1) : mix(flat, ringDistance(), Math.min(1, form - 1));
    return mix(at, hose, knotBlend) / zoom;
  };
  /** How far the hand can go in this view. */
  const reachOf = (which: ChamberView): [number, number] => {
    if (which === 'sphere' || which === 'knot') return [Infinity, 1.35];
    // A ring has no edges.
    if (which === 'ring' || which === 'inside') return [Infinity, Infinity];
    const high = ((wall.height / 2) * 1.04) / zoom;
    return [Math.max(0, wall.width / 2 - high * aspect() * 0.97), Math.max(0, wall.height / 2 - high * 0.97)];
  };
  const pose = (now = form): Pose => {
    const flat = Math.min(1, now);
    const roll = clamp(now - 1, 0, 1);
    const tip = (Math.max(0, now - 2) * Math.PI) / 2;
    // The pictures change projection quickly, in the middle of the move.
    const skin = smooth(clamp(flat * 2 - 0.5, 0, 1));
    // The sphere's turn fades out as it unrolls, and the pan fades in as it flattens.
    const ball = Math.max(0, 1 - 2 * flat) ** 2;
    const flatness = smooth(flat) * skin;
    const yaw = Math.atan2(Math.sin(hand.sphere[0]), Math.cos(hand.sphere[0]));
    const { matrix, eye } = lookFrom(0, 0, distance(now), aspect());
    const unit = (2 * distance(now)) / FOCAL / Math.max(1, canvas.clientHeight);
    const [wide, high] = reachOf('wall');
    return {
      flat,
      skin,
      roll,
      ring: ringSize,
      tip,
      // The size the ring has in space, and from inside, one that leaves the viewer room in the tube.
      grow: mix(ringGrow, ringDistance() / 2.4, Math.sin(tip) ** 2),
      span: [wall.width / (2 * Math.PI), wall.height / Math.PI],
      matrix,
      eye,
      knot: knotMorph,
      knotTube,
      knotP: sleeveFrom.spec.p,
      knotQ: sleeveFrom.spec.q,
      knotMajor: sleeveFrom.spec.major,
      knotMinor: sleeveFrom.spec.minor,
      knotLut: sleeveFrom.metrics.lut,
      knotToP: sleeveTo.spec.p,
      knotToQ: sleeveTo.spec.q,
      knotToMajor: sleeveTo.spec.major,
      knotToMinor: sleeveTo.spec.minor,
      knotToLut: sleeveTo.metrics.lut,
      knotBlend: smooth(sleeveBlend),
      knotPeriod,
      knotTurn: turnTo(hand.knot[0], hand.knot[1]),
      turn: turnTo(yaw * ball, hand.sphere[1] * ball + RING_TILT * smooth(roll)),
      // A pull past the edge gives a little, so it can be felt before it is let go.
      pan: [
        mix((clamp(hand.wall[0], -wide, wide) - pull[0] * 0.3 * unit) * flatness, wrapped(hand.ring[0], period[0]), smooth(roll)),
        mix((clamp(hand.wall[1], -high, high) + pull[1] * 0.3 * unit) * flatness, wrapped(hand.ring[1], period[1]), smooth(roll)),
      ],
    };
  };

  const setFocus = (item: number): void => {
    if (item === focused) return;
    focused = item;
    options.onFocus?.(item);
  };
  /** The part of an unturned ring that faces the viewer most squarely, nearest first. */
  const ringFront = (at: number): [number, number] => {
    const now: Pose = { ...pose(at), pan: [0, 0] };
    let best: [number, number] = [0, 0];
    let bestScore = -Infinity;
    for (let u = -24; u < 24; u += 1) {
      for (let v = -24; v < 24; v += 1) {
        const point = [(period[0] * u) / 48, (period[1] * v) / 48] as [number, number];
        const { at: there, normal, open } = place(now, [0, 0, ...point]);
        const to = [now.eye[0] - there[0], now.eye[1] - there[1], now.eye[2] - there[2]] as const;
        const away = Math.hypot(...to);
        const square = (normal[0] * to[0] + normal[1] * to[1] + normal[2] * to[2]) / away;
        const score = square - (0.5 * away) / now.eye[2];
        if (open < 0.1 || square <= 0 || score <= bestScore) continue;
        bestScore = score;
        best = point;
      }
    }
    return best;
  };
  /** Where the hand would have to be for an item to be in the middle. */
  const facing = (which: ChamberView, item: number): [number, number] => {
    const { center, wall: flat } = targets[item]!;
    if (which === 'sphere') return [Math.atan2(center[0], center[2]), clamp(Math.asin(center[1]), -1.1, 1.1)];
    if (which === 'knot') {
      const local: Pose = { ...pose(FORM.knot), knotTurn: turnTo(0, 0) };
      const at = knotPlace(local, knotMiddles[anchors[item] ?? homes[item]!]!).at;
      const length = Math.hypot(...at) || 1;
      return [Math.atan2(at[0], at[2]), clamp(Math.asin(at[1] / length), -1.35, 1.35)];
    }
    if (which === 'ring' || which === 'inside') {
      const front = ringFront(formLeft > 0 ? FORM[which] : form);
      return [flat[0] - front[0], flat[1] - front[1]];
    }
    const [wide, high] = reachOf('wall');
    return [clamp(flat[0], -wide, wide), clamp(flat[1], -high, high)];
  };
  const face = (item: number): void => {
    aim = facing(view, item);
    if (reduced) {
      hand[view] = aim;
      aim = null;
    }
  };

  /** Move the board by a drag of this many pixels. Returns what the edges did not allow. */
  const move = (dx: number, dy: number): [number, number] => {
    const at = hand[view];
    const reach = reachOf(view);
    const least = Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight));
    const flatUnit = view === 'sphere' || view === 'knot' ? 2.2 / least / zoom : (2 * distance(form)) / FOCAL / Math.max(1, canvas.clientHeight);
    // The front of a ring is larger than the sheet it is made of: keep it under the finger.
    const unit = flatUnit / (view !== 'knot' && ringed() && formLeft === 0 ? place({ ...pose(), pan: [0, 0] }, [0, 0, 0, 0]).size : 1);
    const wanted = [at[0] - dx * unit, at[1] + dy * unit] as const;
    at[0] = clamp(wanted[0], -reach[0], reach[0]);
    at[1] = clamp(wanted[1], -reach[1], reach[1]);
    return [(at[0] - wanted[0]) / unit, (wanted[1] - at[1]) / unit];
  };
  const pulled = (): { way: ChamberTravel | null; amount: number } => {
    const [x, y] = pull;
    const way = Math.abs(x) > Math.abs(y) ? (x > 0 ? 'back' : 'forward') : y > 0 ? 'refresh' : null;
    const past = (Math.max(Math.abs(x), y) - 12) / PULL_PX;
    return way === null || past <= 0 ? { way: null, amount: 0 } : { way, amount: Math.min(1, past) };
  };
  const drag = (dx: number, dy: number): void => {
    // Letting an edge pull back comes before moving the board again.
    const given = [dx, dy].map((value, axis) => {
      const held = pull[axis as 0 | 1];
      if (held === 0 || Math.sign(value) === Math.sign(held)) return value;
      const back = Math.min(Math.abs(value), Math.abs(held)) * Math.sign(held);
      pull[axis as 0 | 1] -= back;
      return value + back;
    });
    const over = move(given[0]!, given[1]!);
    pull[0] += over[0];
    pull[1] += over[1];
    const { way, amount } = pulled();
    options.onPull?.(way, amount);
  };
  const setZoom = (next: number): void => {
    // Further back than this from inside the ring, and the viewer is through its wall.
    zoom = clamp(next, form > FORM.ring ? 0.8 : MIN_ZOOM, MAX_ZOOM);
  };

  /** The cell under a canvas point: the nearest one facing us, if it is near enough. */
  const pick = (x: number, y: number): number => {
    const now = pose();
    const ratio = aspect();
    const px = ((2 * x) / Math.max(1, canvas.clientWidth) - 1) * ratio;
    const py = 1 - (2 * y) / Math.max(1, canvas.clientHeight);
    const size = mix(Math.sqrt((4 * Math.PI) / cells.length / 2.598), wall.cellRadius, now.flat) * 1.15 * FOCAL;
    // The near side of a ring hides its far side.
    const under: Array<{ cell: number; gap: number; depth: number }> = [];
    middles.forEach((middle, cell) => {
      const at = projectAt(now, middle, knotMiddles[cell]!, 0.04);
      if (at === null) return;
      const gap = Math.hypot(at.x * ratio - px, at.y - py);
      if (gap < (size * at.size) / at.depth) under.push({ cell, gap, depth: at.depth });
    });
    const front = Math.min(...under.map(({ depth }) => depth)) + 0.3;
    let best = -1;
    let bestGap = Infinity;
    for (const { cell, gap, depth } of under) {
      if (depth > front || gap >= bestGap) continue;
      bestGap = gap;
      best = cell;
    }
    return best;
  };
  const itemAt = (x: number, y: number): number => {
    const cell = pick(x, y);
    return cell === -1 ? -1 : life.owner[cell]!;
  };

  const at = (event: PointerEvent | WheelEvent): { x: number; y: number } => {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const look = (item: number, amount: number): void => {
    attention.attend(item, amount);
    options.onLook?.(item, amount);
  };
  const onDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const { x, y } = at(event);
    for (const other of drags.values()) other.moved = true;
    drags.set(event.pointerId, { x, y, startX: x, startY: y, since: event.timeStamp, moved: drags.size > 0, held: false });
    canvas.setPointerCapture(event.pointerId);
    spin = [0, 0];
    pull.fill(0);
    aim = null;
    lastActAt = performance.now();
    attention.wake();
    // A finger on something is interest in it, whatever the hand does next.
    const touched = itemAt(x, y);
    if (touched !== -1) look(touched, event.pointerType === 'mouse' ? 0.3 : 1);
  };
  /** Turn the ring through the fourth dimension by hand: two fingers twisting, or a drag with shift. */
  const lean = (by: number): void => {
    if (ringed() && formLeft === 0) form = clamp(form + by, FORM.ring, FORM.inside);
  };
  const onMove = (event: PointerEvent): void => {
    const next = at(event);
    pointer = event.pointerType === 'touch' ? null : next;
    pointerMovedAt = performance.now();
    lastActAt = pointerMovedAt;
    const mine = drags.get(event.pointerId);
    if (mine === undefined) return;
    const others = [...drags].filter(([id]) => id !== event.pointerId);
    if (others.length > 0) {
      const other = others[0]![1];
      const was = Math.hypot(mine.x - other.x, mine.y - other.y);
      const now = Math.hypot(next.x - other.x, next.y - other.y);
      if (was > 0) setZoom((zoom * now) / was);
      lean(angleDelta(Math.atan2(mine.y - other.y, mine.x - other.x), Math.atan2(next.y - other.y, next.x - other.x)));
    } else if (!mine.held && (mine.moved || Math.hypot(next.x - mine.startX, next.y - mine.startY) > DRAG_PX)) {
      mine.moved = true;
      if (event.shiftKey && ringed()) lean((next.y - mine.y) / 160);
      else drag(next.x - mine.x, next.y - mine.y);
      spin = reduced ? [0, 0] : [next.x - mine.x, 0];
    }
    mine.x = next.x;
    mine.y = next.y;
    attention.wake();
  };
  const letGo = (travel: boolean): void => {
    const { way, amount } = pulled();
    if (way === null) return;
    options.onPull?.(null, 0);
    spin = [0, 0];
    if (travel && amount >= 1) options.onTravel?.(way);
  };
  const onUp = (event: PointerEvent): void => {
    const mine = drags.get(event.pointerId);
    drags.delete(event.pointerId);
    if (mine === undefined || mine.held) return;
    if (performance.now() - pointerMovedAt > 80) spin = [0, 0];
    if (mine.moved || event.type === 'pointercancel') {
      if (drags.size === 0) letGo(event.type !== 'pointercancel');
      return;
    }
    const item = itemAt(mine.x, mine.y);
    if (item === -1) {
      setFocus(-1);
      return;
    }
    // On a busy page no frame may have come round to notice the hold.
    if (event.timeStamp - mine.since >= HOLD_MS) {
      options.onHold?.(item);
      return;
    }
    if (item === focused || options.openOnTap?.(item)) {
      options.onOpen?.(item);
      return;
    }
    api.focus(item);
  };
  const onLeave = (): void => {
    pointer = null;
  };
  let swept = 0;
  let sweptAt = 0;
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    attention.wake();
    if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) {
      setZoom(zoom * Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0012)));
      return;
    }
    // Two fingers sideways: across the wall while there is more of it, otherwise travel.
    // One sweep travels once, however long its momentum lasts.
    const now = performance.now();
    if (now - sweptAt > 260) swept = 0;
    sweptAt = now;
    if (view === 'wall' && reachOf('wall')[0] > 0) {
      const [over] = move(-event.deltaX, 0);
      if (over === 0) return;
    }
    if (!Number.isFinite(swept)) return;
    swept -= event.deltaX;
    if (Math.abs(swept) < PULL_PX * 1.6) return;
    options.onTravel?.(swept > 0 ? 'back' : 'forward');
    swept = Infinity;
  };
  // A long press belongs to the board, not to the browser's menu.
  const onMenu = (event: Event): void => {
    if (drags.size > 0) event.preventDefault();
  };
  const onLost = (event: Event): void => event.preventDefault();
  const onRestored = (): void => {
    renderer = new BoardRenderer(canvas, sheet, capacity);
    slots.forEach((slot, item) => {
      if (slot !== null) renderer.upload(item, slot.picture, slot.media?.moving ?? false);
    });
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onMenu);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  // ---- clock -------------------------------------------------------------------------
  const generationMs = options.generationMs ?? 130;
  let last = performance.now();
  let owed = 0;
  let frameMs = 0;
  let interval = 16;
  let quality = 1;
  let request = 0;

  const outline = (now: Pose): string => {
    const half = canvas.clientHeight / 2;
    if (now.flat === 0) {
      const radius = Math.tan(Math.asin(Math.min(0.999, OUTER_RADIUS / distance(form)))) * FOCAL * half;
      return `circle(${Math.ceil(radius) + 2}px at 50% 50%)`;
    }
    if (now.flat < 1 || (now.roll > 0 && now.roll < 1) || now.tip > 0) return '';
    if (now.roll === 1) {
      // Straight lines just outside the ring, all the way round it.
      const dots: Array<readonly [number, number]> = [];
      const pureNormal: Pose = { ...now, knot: 0 };
      const pureKnot: Pose = { ...now, knot: 1 };
      for (let u = 0; u < 48; u += 1) {
        for (let v = 0; v < 20; v += 1) {
          const normal = project(pureNormal, [0, 0, (period[0] * u) / 48, (period[1] * v) / 20], 0.1);
          if (normal !== null) dots.push([((normal.x + 1) / 2) * canvas.clientWidth, ((1 - normal.y) / 2) * canvas.clientHeight]);
          if (now.knot > 0) {
            const knot = projectAt(
              pureKnot,
              [0, 0, 0, 0],
              [0, 0, (knotPeriod[0] * u) / 48, (knotPeriod[1] * v) / 20],
              0.1
            );
            if (knot !== null) dots.push([((knot.x + 1) / 2) * canvas.clientWidth, ((1 - knot.y) / 2) * canvas.clientHeight]);
          }
        }
      }
      const lines = Array.from({ length: 24 }, (_, index) => {
        const angle = (index / 24) * 2 * Math.PI;
        const [x, y] = [Math.cos(angle), Math.sin(angle)];
        return { x, y, reach: Math.max(...dots.map((dot) => dot[0] * x + dot[1] * y)) + 8 };
      });
      const turn = Math.sin((2 * Math.PI) / 24);
      return `polygon(${lines
        .map((line, index) => {
          const next = lines[(index + 1) % 24]!;
          const x = (line.reach * next.y - next.reach * line.y) / turn;
          const y = (next.reach * line.x - line.reach * next.x) / turn;
          return `${x.toFixed(0)}px ${y.toFixed(0)}px`;
        })
        .join()})`;
    }
    const scale = (FOCAL * half) / (distance(form) - 0.08);
    const inset = (size: number, edge: number): number => Math.max(0, Math.floor(size / 2 - edge * scale));
    const [x, y] = now.pan;
    const wide = wall.width / 2;
    const high = wall.height / 2;
    const { clientWidth: width, clientHeight: height } = canvas;
    return `inset(${inset(height, high - y)}px ${inset(width, wide - x)}px ${inset(height, high + y)}px ${inset(width, wide + x)}px)`;
  };

  let unseen = 0;
  /** What is in front of a person gains; what they have turned away from loses. */
  const takeStock = (ms: number): void => {
    const now = pose();
    const facing = slots.map((slot, item) => {
      const cell = anchors[item]!;
      const at = slot === null ? null : projectAt(now, middles[cell]!, knotMiddles[cell]!, 0.04);
      if (at === null || Math.abs(at.x) > 1 || Math.abs(at.y) > 1) return 0;
      return Math.max(0.1, 1 - Math.hypot(at.x * aspect(), at.y));
    });
    attention.see(facing, ms);
    facing.forEach((shown, item) => {
      if (slots[item] !== null) options.onSee?.(item, shown, ms);
    });
  };

  const frame = (now: number): void => {
    request = requestAnimationFrame(frame);
    const started = performance.now();
    // A tab that was hidden does not owe the minutes it was away.
    const dt = Math.min(100, Math.max(0, now - last));
    last = now;
    if (paused) return;
    // A machine that cannot keep up gets fewer pixels rather than fewer frames.
    interval += (dt - interval) * 0.08;
    if (interval > 40 && quality > 0.4) {
      quality *= 0.75;
      interval = 24;
    }

    hovered = pointer === null || drags.size > 0 ? -1 : itemAt(pointer.x, pointer.y);
    if (hovered !== -1 && started - pointerMovedAt < STARE_MS) look(hovered, dt / 900);
    if (focused !== -1 && hovered === -1 && started - lastActAt < PRESENCE_MS) look(focused, dt / 2600);
    for (const mine of drags.values()) {
      if (mine.moved || mine.held) continue;
      // Holding feeds; held long enough, it goes in.
      const item = itemAt(mine.x, mine.y);
      if (item === -1) continue;
      look(item, dt / 260);
      if (started - mine.since < HOLD_MS) continue;
      mine.held = true;
      options.onHold?.(item);
    }
    unseen += dt;
    if (unseen >= SEE_MS) {
      if (started - lastActAt < PRESENCE_MS) takeStock(unseen);
      unseen = 0;
    }
    const landed = attention.advance(dt);
    if (landed !== -1) {
      face(landed);
      options.onGaze?.(landed);
    }

    for (owed += dt; owed >= generationMs; owed -= generationMs) generation();

    const ease = 1 - Math.exp(-dt / 190);
    frames.forEach((shown, item) => {
      const target = targets[item]!;
      shown.center = normalize([
        shown.center[0] + (target.center[0] - shown.center[0]) * ease,
        shown.center[1] + (target.center[1] - shown.center[1]) * ease,
        shown.center[2] + (target.center[2] - shown.center[2]) * ease,
      ]);
      shown.radius += (target.radius - shown.radius) * ease;
      for (const axis of [0, 1] as const) shown.wall[axis] += short(target.wall[axis] - shown.wall[axis], axis) * ease;
      shown.wall[2] += (target.wall[2] - shown.wall[2]) * ease;
      for (const axis of [0, 1] as const) {
        shown.knotWall[axis] += wrapped(target.knotWall[axis] - shown.knotWall[axis], knotPeriod[axis]) * ease;
      }
      shown.knotWall[2] += (target.knotWall[2] - shown.knotWall[2]) * ease;
    });
    for (let cell = 0; cell < progress.length; cell += 1) {
      if (progress[cell]! >= 1) continue;
      progress[cell] = Math.min(1, progress[cell]! + dt / 320);
      if (progress[cell] === 1) before[cell] = life.owner[cell]!;
    }
    if (formLeft > 0) {
      formLeft = Math.max(0, formLeft - dt / (MORPH_MS * Math.max(1, Math.abs(FORM[view] - formFrom))));
      const progress = smooth(1 - formLeft);
      form = formLeft === 0 ? FORM[view] : mix(formFrom, FORM[view], progress);
      knotMorph = formLeft === 0 ? knotTo : mix(knotFrom, knotTo, progress);
    } else if (view !== 'knot' && ringed() && !reduced && (options.attention?.wander ?? true) && drags.size === 0 && started - lastActAt > PRESENCE_MS) {
      form = clamp(form + (drift * dt) / DRIFT_MS, FORM.ring, FORM.inside);
      if (form === FORM.ring) drift = 1;
      else if (form === FORM.inside) drift = -1;
    }
    if (sleeveBlend > 0) {
      sleeveBlend = Math.min(1, sleeveBlend + dt / KNOT_TYPE_MS);
      if (sleeveBlend >= 1) {
        sleeveFrom = sleeveTo;
        sleeveBlend = 0;
        if (sleevePending !== null) {
          const pending = sleevePending;
          sleevePending = null;
          const merged = { ...sleeveTo.spec, ...pending };
          if ([merged.p, merged.q, merged.major, merged.minor].every((value) => Number.isFinite(value) && value > 0)) {
            const target = sleeveCurve(merged);
            if (
              target.spec.p !== sleeveFrom.spec.p ||
              target.spec.q !== sleeveFrom.spec.q ||
              target.spec.major !== sleeveFrom.spec.major ||
              target.spec.minor !== sleeveFrom.spec.minor
            ) {
              sleeveTo = target;
              sleeveBlend = 1e-4;
            }
          }
        }
      }
    }
    knotTube = mix(sleeveFrom.tube, sleeveTo.tube, smooth(sleeveBlend));
    if (aim !== null) {
      const turn = 1 - Math.exp(-dt / 520);
      const at = hand[view];
      at[0] += (view === 'sphere' || view === 'knot' ? angleDelta(at[0], aim[0]) : short(aim[0] - at[0], 0)) * turn;
      at[1] += (view === 'knot' ? aim[1] - at[1] : short(aim[1] - at[1], 1)) * turn;
    } else if (drags.size === 0 && Math.abs(spin[0]) > 0.02) {
      move(spin[0], spin[1]);
      spin[0] *= Math.exp(-dt / 260);
    }
    if (drags.size === 0) {
      const back = Math.exp(-dt / 90);
      pull[0] = Math.abs(pull[0]) < 0.5 ? 0 : pull[0] * back;
      pull[1] = Math.abs(pull[1]) < 0.5 ? 0 : pull[1] * back;
    }

    // Only the largest few moving pictures spend decode time.
    const playing = new Set(
      occupied()
        .filter((item) => slots[item]!.media?.moving === true && counts[item]! >= 4)
        .sort((a, b) => counts[b]! - counts[a]! || a - b)
        .slice(0, MAX_PLAYING)
    );
    slots.forEach((slot, item) => {
      const media = slot?.media ?? null;
      if (slot === null || media === null) return;
      media.play(media.moving && playing.has(item) && !reduced);
      if (slot.frames > 0 && !media.moving) return;
      if (!media.draw(slot.context)) return;
      slot.frames += 1;
      renderer.upload(item, slot.picture, media.moving);
    });

    slots.forEach((slot, item) => {
      if (slot === null || slot.item.media.kind !== 'text') return;
      const exit = slot.exitingAt === undefined ? 0 : clamp((performance.now() - slot.exitingAt) / 700, 0, 1);
      const fade = 1 - (1 - (slot.dimmed ? 0.55 : 0)) * (1 - exit);
      if (Math.abs((slot.paintedFade ?? 0) - fade) < 0.015 && !(fade === 0 && (slot.paintedFade ?? 0) !== 0)) return;
      drawCard(slot.context, slot.item, finish);
      if (fade > 0) {
        slot.context.save();
        slot.context.globalAlpha = fade;
        slot.context.fillStyle = slot.item.cardColors?.fade ?? '#090e18';
        slot.context.fillRect(0, 0, slot.picture.width, slot.picture.height);
        slot.context.restore();
      }
      slot.paintedFade = fade;
      renderer.upload(item, slot.picture, false);
    });

    const ratio = Math.min(2, globalThis.devicePixelRatio || 1) * quality;
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const seen = pose();
    // Only the board is the Chamber. Clipping the canvas to its outline also lets clicks,
    // touches and scrolling beside it reach whatever is behind.
    const clip = outline(seen);
    if (clip !== clipped) {
      clipped = clip;
      canvas.style.clipPath = clip;
    }
    const largest = Math.max(1, ...counts);
    renderer.draw(
      {
        ...seen,
        width,
        height,
        finish,
        restrained: slots.some((slot) => slot?.item.cardColors !== undefined),
        time: reduced ? 0 : (now / 1000) % 10_000,
        ground: view === 'sphere' ? 0 : view === 'wall' ? 1 : view === 'knot' ? 3 : 2,
        focus: hovered !== -1 ? hovered : focused !== -1 ? focused : attention.gaze(),
      },
      frames.map((shown, item): TerritoryFrame => {
        const slot = slots[item]!;
        const media = slot !== null && slot.frames > 0 ? slot.media : null;
        return {
          center: shown.center,
          radius: shown.radius,
          wall: shown.wall,
          knotWall: shown.knotWall,
          aspect: media?.aspect ?? 1,
          heat: Math.sqrt(counts[item]! / largest) * (1 - (slot?.paintedFade ?? 0) * 0.85),
          accent: itemAccent(slot?.item),
          moving: media?.moving ?? false,
          picture: media !== null && media.arm !== 'text',
        };
      }),
      life.owner,
      before,
      progress
    );
    canvas.style.cursor = drags.size > 0 ? 'grabbing' : hovered === -1 ? 'grab' : 'pointer';
    frameMs += (performance.now() - started - frameMs) * 0.1;
  };
  request = requestAnimationFrame(frame);

  const gap = (a: number, b: number): number => distanceKey(topology(), a, b);

  /** `count` of these places, each as far as possible from those already chosen. */
  const spread = (places: readonly number[], count: number): number[] => {
    const chosen = places.slice(0, 1);
    while (chosen.length < Math.min(count, places.length)) {
      let best = -1;
      let bestNearest = Infinity;
      for (const place of places) {
        if (chosen.includes(place)) continue;
        const nearest = Math.max(...chosen.map((other) => -gap(homes[place]!, homes[other]!)));
        if (nearest < bestNearest) {
          bestNearest = nearest;
          best = place;
        }
      }
      chosen.push(best);
    }
    return chosen;
  };

  const empty = (index: number): void => {
    const leaving = slots[index];
    if (leaving?.exitTimer !== undefined) window.clearTimeout(leaving.exitTimer);
    slots[index]?.media?.close();
    slots[index] = null;
    attention.leave(index);
    become(bury(life, index));
    if (focused === index) setFocus(-1);
  };

  const api: Chamber = {
    admit: (items, near = -1) => {
      const origin = homes[near === -1 ? 0 : near]!;
      const closeness = (index: number): number => -gap(homes[index]!, origin);
      const shares = attention.shares();
      const all = homes.map((_, index) => index);
      const vacant = all.filter((index) => slots[index] === null).sort((a, b) => closeness(b) - closeness(a));
      const places = [
        // An empty board is settled all round; after that, newcomers gather where they came in.
        ...(vacant.length === capacity ? spread(vacant, items.length) : vacant),
        ...occupied()
          .filter((index) => index !== near && index !== focused)
          .sort((a, b) => shares[a]! - shares[b]! || closeness(b) - closeness(a)),
      ].slice(0, items.length);
      const entering = items.slice(0, places.length);
      const peak = Math.max(...entering.map((item) => item.salience ?? 1), Number.EPSILON);
      entering.forEach((item, at) => {
        const index = places[at]!;
        attention.enter(index, (item.salience ?? 1) / peak);
        become(seed(life, index, homes[index]!));
        fillSlot(index, item);
        targets[index] = groundAt(homes[index]!);
        frames[index] = groundAt(homes[index]!);
      });
      measure();
      // Nobody should have to watch it grow who asked for no motion.
      if (reduced) for (let index = 0; index < 60; index += 1) generation();
      return places.slice(0, entering.length);
    },

    pickItem: (x, y) => itemAt(x, y),
    remove: (item, done) => {
      const slot = slots[item];
      if (!slot) { done?.(); return; }
      if (slot.exitTimer !== undefined) window.clearTimeout(slot.exitTimer);
      const finishRemoval = () => {
        if (slots[item] !== slot) return;
        slot.exitTimer = undefined;
        empty(item);
        measure();
        done?.();
      };
      if (reduced) { finishRemoval(); return; }
      slot.exitingAt = performance.now();
      slot.exitTimer = window.setTimeout(finishRemoval, 700);
      attention.wake();
    },
    restore: (item) => {
      const slot = slots[item];
      if (!slot) return;
      if (slot.exitTimer !== undefined) window.clearTimeout(slot.exitTimer);
      slot.exitTimer = undefined;
      slot.exitingAt = undefined;
      attention.wake();
    },
    setDim: (item, dimmed) => {
      const slot = slots[item];
      if (!slot) return;
      slot.dimmed = dimmed;
      attention.wake();
    },
    clear: () => {
      occupied().forEach(empty);
      measure();
    },
    attend: (item, amount = 1) => look(item, amount),
    focus: (item) => {
      if (item < 0) {
        setFocus(-1);
        return;
      }
      if (slots[item] === undefined || slots[item] === null) return;
      lastActAt = performance.now();
      look(item, 3);
      face(item);
      setFocus(item);
    },
    show: (next) => {
      if (next === view && (form === FORM[next] || formLeft > 0)) return;
      const subject = focused !== -1 ? focused : attention.gaze();
      const ground = topology();
      view = next;
      zoom = 1;
      spin = [0, 0];
      aim = null;
      lastActAt = performance.now();
      if (topology() !== ground) {
        become(resettle(topology(), life));
        measure();
      }
      formFrom = form;
      knotFrom = knotMorph;
      knotTo = next === 'knot' ? 1 : 0;
      formLeft = reduced ? 0 : 1;
      if (reduced) {
        form = FORM[view];
        knotMorph = knotTo;
      }
      if (next === 'wall') hand.wall = [0, 0];
      if (subject !== -1 && slots[subject] !== null) {
        // The sphere turns while it is still rolling up; the others can glide over.
        if (next === 'sphere') hand.sphere = facing('sphere', subject);
        else face(subject);
      }
      if (reduced) for (let index = 0; index < 60; index += 1) generation();
      attention.wake();
    },
    setKnot: (next) => {
      const merged = { ...sleeveTo.spec, ...next };
      if (![merged.p, merged.q, merged.major, merged.minor].every((value) => Number.isFinite(value) && value > 0)) return;
      if (sleeveBlend > 0) {
        sleevePending = { ...(sleevePending ?? {}), ...next };
        return;
      }
      const target = sleeveCurve(merged);
      if (
        target.spec.p === sleeveFrom.spec.p &&
        target.spec.q === sleeveFrom.spec.q &&
        target.spec.major === sleeveFrom.spec.major &&
        target.spec.minor === sleeveFrom.spec.minor
      ) {
        return;
      }
      sleeveTo = target;
      sleeveBlend = 1e-4;
      attention.wake();
    },
    finish: (next) => {
      finish = next;
      slots.forEach((slot, item) => {
        // A card is drawn once; a picture has its own colours.
        if (slot === null || (slot.frames > 0 && slot.media?.arm !== 'text')) return;
        drawCard(slot.context, slot.item, finish);
        renderer.upload(item, slot.picture, false);
      });
    },
    zoomBy: (factor) => {
      setZoom(zoom * factor);
      attention.wake();
    },
    home: () => {
      zoom = 1;
      spin = [0, 0];
      aim = view === 'sphere' ? [hand.sphere[0], 0.18] : [0, 0];
      attention.wake();
    },
    pause: (next) => {
      paused = next;
      pointer = null;
      drags.clear();
    },
    report: () => {
      const shares = attention.shares();
      const now = pose();
      return {
        generation: life.generation,
        cells: cells.length,
        occupied: counts.reduce((sum, value) => sum + value, 0),
        ...tally,
        focus: focused,
        frameMs,
        view,
        moving: formLeft > 0 || sleeveBlend > 0,
        knot: {
          p: sleeveTo.spec.p,
          q: sleeveTo.spec.q,
          major: sleeveTo.spec.major,
          minor: sleeveTo.spec.minor,
          tube: knotTube,
          blend: smooth(sleeveBlend),
          yaw: hand.knot[0],
          pitch: hand.knot[1],
        },
        items: occupied().map((index) => {
          const slot = slots[index]!;
          const spot = projectAt(now, middles[anchors[index]!]!, knotMiddles[anchors[index]!]!, 0.04);
          // One side of a ring can hide another.
          const hidden =
            spot !== null && ringed() && itemAt(((spot.x + 1) / 2) * canvas.clientWidth, ((1 - spot.y) / 2) * canvas.clientHeight) !== index;
          const at = hidden ? null : spot;
          return {
            slot: index,
            id: slot.item.id,
            arm: slot.refusal !== null ? 'refused' : (slot.media?.arm ?? 'loading'),
            refusal: slot.refusal ?? slot.media?.stopped?.() ?? null,
            cells: counts[index]!,
            share: shares[index]!,
            frames: slot.frames,
            at:
              at === null || Math.abs(at.x) > 1 || Math.abs(at.y) > 1
                ? null
                : [((at.x + 1) / 2) * canvas.clientWidth, ((1 - at.y) / 2) * canvas.clientHeight],
          };
        }),
      };
    },
    dispose: () => {
      cancelAnimationFrame(request);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onMenu);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      occupied().forEach((index) => {
        const timer = slots[index]?.exitTimer;
        if (timer !== undefined) window.clearTimeout(timer);
        slots[index]?.media?.close();
        slots[index] = null;
      });
      renderer.dispose();
      canvas.style.clipPath = '';
    },
  };
  return api;
}
