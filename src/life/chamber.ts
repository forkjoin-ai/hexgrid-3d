/**
 * THE CHAMBER — a board of pictures, text and video that lives on attention.
 *
 * Things enter it and leave it while it runs: `admit` puts new items in empty places, and
 * when there are none, in the places of whatever is being attended to least.
 *
 * `createChamber(canvas, options)` wires the pieces: the rule (`attention-life.ts`), where
 * attention comes from (`attention.ts`), what each item shows (`media.ts`) and the sphere
 * (`renderer.ts`). It owns the camera, the pointer and the clock, and no DOM but the canvas.
 */

import { generateGeoHexSphere } from '@a0n/aeon-3d/geohex-wasm';
import { AttentionField, type AttentionOptions } from './attention';
import {
  ATTENTION_LIFE_RULE,
  EMPTY,
  bury,
  createLife,
  placeNuclei,
  seed,
  stepLife,
  territory,
  type LifeState,
  type LifeTopology,
} from './attention-life';
import {
  LAYER_SIZE,
  accent,
  drawCard,
  loadMedia,
  type HexItem,
  type LoadedMedia,
  type MediaArm,
  type TritonDecoders,
} from './media';
import { BoardRenderer, MAX_ITEMS, type TerritoryFrame } from './renderer';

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
  /** An item was asked for: a click on the item already in focus. */
  readonly onOpen?: (item: number) => void;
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
}

export interface Chamber {
  /**
   * Bring items in, as near as possible to the place `near`. Returns the slot of each, in
   * order. The item in `near` and the one in focus are never displaced.
   */
  admit(items: readonly HexItem[], near?: number): number[];
  /** Empty the board. */
  clear(): void;
  /** Give an item attention from outside the canvas (a list, a page, a gaze tracker). */
  attend(item: number, amount?: number): void;
  /** Attend to an item and turn the sphere to face it; -1 lets go. */
  focus(item: number): void;
  report(): ChamberReport;
  dispose(): void;
}

type Vec3 = [number, number, number];
const FIELD_OF_VIEW = (34 * Math.PI) / 180;
const MAX_PLAYING = 4;
const DRAG_PX = 5;
/** A pointer left lying on the board stops counting as a look after this long. */
const STARE_MS = 5000;

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function angleDelta(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

/** The camera orbits at `distance`, looking at the centre of the sphere, north up. */
function lookFrom(yaw: number, pitch: number, distance: number, aspect: number) {
  const back: Vec3 = [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)];
  const right: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const up: Vec3 = [
    back[1] * right[2] - back[2] * right[1],
    back[2] * right[0] - back[0] * right[2],
    back[0] * right[1] - back[1] * right[0],
  ];
  const f = 1 / Math.tan(FIELD_OF_VIEW / 2);
  const near = 0.05;
  const far = distance + 2;
  const a = (far + near) / (near - far);
  const b = (2 * far * near) / (near - far);
  const sx = f / aspect;
  // prettier-ignore
  const matrix = new Float32Array([
    sx * right[0], f * up[0], a * back[0], -back[0],
    sx * right[1], f * up[1], a * back[1], -back[1],
    sx * right[2], f * up[2], a * back[2], -back[2],
    0, 0, -a * distance + b, distance,
  ]);
  const eye: Vec3 = [back[0] * distance, back[1] * distance, back[2] * distance];
  return { matrix, eye, right, up, back, f };
}

export function createChamber(canvas: HTMLCanvasElement, options: ChamberOptions): Chamber {
  const capacity = Math.max(1, Math.min(MAX_ITEMS, options.capacity ?? 28));
  const reduced = options.reducedMotion ?? false;
  const sphere = generateGeoHexSphere(options.frequency ?? 12);
  const cells = sphere.cells;
  const topology: LifeTopology = {
    neighbors: cells.map((cell) => cell.neighbors),
    centers: cells.map((cell) => cell.center),
  };
  const attention = new AttentionField(new Array<number>(capacity).fill(0), {
    ...options.attention,
    wander: !reduced && (options.attention?.wander ?? true),
  });
  const budget = Math.round(cells.length * (options.fill ?? 0.72) * ATTENTION_LIFE_RULE.rent[5]!);

  let renderer = new BoardRenderer(canvas, cells, capacity);
  // Every place is chosen once; an empty one is a nucleus nobody holds.
  const homes = placeNuclei(topology, new Array<number>(capacity).fill(0));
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
    drawCard(context, item);
    renderer.upload(index, picture, false);
    const slot: Slot = { item, picture, context, media: null, refusal: null, frames: 0 };
    slots[index]?.media?.close();
    slots[index] = slot;
    void loadMedia(item, options.triton).then(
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
  const frames: Array<{ center: Vec3; radius: number }> = homes.map((cell) => ({
    center: [...cells[cell]!.center] as Vec3,
    radius: 0.05,
  }));
  const targets = frames.map((frame) => ({ center: [...frame.center] as Vec3, radius: frame.radius }));

  const measure = (): void => {
    counts = territory(life);
    const sums = homes.map((): Vec3 => [0, 0, 0]);
    life.owner.forEach((item, cell) => {
      if (item === EMPTY) return;
      const sum = sums[item]!;
      const center = cells[cell]!.center;
      for (const axis of [0, 1, 2] as const) sum[axis] += center[axis];
    });
    targets.forEach((target, item) => {
      if (counts[item] === 0) return;
      target.center = normalize(sums[item]!);
      // The radius of a round cap with this many cells, against how far the cells really reach.
      const round = Math.acos(Math.max(-1, 1 - (2 * counts[item]!) / cells.length));
      let reach = 0;
      if ((slots[item]?.media?.arm ?? 'text') !== 'text') {
        life.owner.forEach((held, cell) => {
          if (held !== item) return;
          const c = cells[cell]!.center;
          const dot = c[0] * target.center[0] + c[1] * target.center[1] + c[2] * target.center[2];
          reach = Math.max(reach, Math.acos(Math.min(1, dot)));
        });
      }
      // A picture covers its ground; a card must stay whole, so it keeps to the round part.
      target.radius = Math.max(round * 0.98, reach * 0.95);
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
    const step = stepLife(topology, life, attention.income(budget));
    become(step.state);
    tally.births += step.births;
    tally.captures += step.captures;
    tally.deaths += step.deaths;
    measure();
  };

  // ---- camera ------------------------------------------------------------------------
  let yaw = 0;
  let pitch = 0.18;
  let zoom = 1;
  let spin = 0;
  let aim: { yaw: number; pitch: number } | null = null;
  let focused = -1;
  let hovered = -1;
  let pointer: { x: number; y: number } | null = null;
  let pointerMovedAt = 0;
  const drags = new Map<number, { x: number; y: number; startX: number; startY: number; moved: boolean }>();

  const distance = (): number => {
    const aspect = Math.max(0.1, canvas.clientWidth / Math.max(1, canvas.clientHeight));
    // Fit the sphere (radius ~1.1 with raised cells) in the shorter direction.
    const half = Math.min(FIELD_OF_VIEW / 2, Math.atan(Math.tan(FIELD_OF_VIEW / 2) * aspect));
    return 1.09 / Math.sin(half) / zoom;
  };
  const camera = () =>
    lookFrom(yaw, pitch, distance(), Math.max(0.1, canvas.clientWidth / Math.max(1, canvas.clientHeight)));

  const setFocus = (item: number): void => {
    if (item === focused) return;
    focused = item;
    options.onFocus?.(item);
  };
  const face = (item: number): void => {
    const [x, y, z] = targets[item]!.center;
    aim = { yaw: Math.atan2(x, z), pitch: Math.max(-1.1, Math.min(1.1, Math.asin(y))) };
    if (reduced) {
      yaw = aim.yaw;
      pitch = aim.pitch;
      aim = null;
    }
  };

  /** The cell under a canvas point, by ray and sphere. */
  const pick = (x: number, y: number): number => {
    const view = camera();
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    const px = ((2 * x) / Math.max(1, canvas.clientWidth) - 1) * (aspect / view.f);
    const py = (1 - (2 * y) / Math.max(1, canvas.clientHeight)) / view.f;
    const ray = normalize([
      view.right[0] * px + view.up[0] * py - view.back[0],
      view.right[1] * px + view.up[1] * py - view.back[1],
      view.right[2] * px + view.up[2] * py - view.back[2],
    ]);
    const radius = 1.04;
    const along = -(ray[0] * view.eye[0] + ray[1] * view.eye[1] + ray[2] * view.eye[2]);
    const missSquared = view.eye[0] ** 2 + view.eye[1] ** 2 + view.eye[2] ** 2 - along ** 2;
    if (missSquared > radius * radius) return -1;
    const t = along - Math.sqrt(radius * radius - missSquared);
    const hit: Vec3 = [view.eye[0] + ray[0] * t, view.eye[1] + ray[1] * t, view.eye[2] + ray[2] * t];
    let best = -1;
    let bestDot = -Infinity;
    cells.forEach((cell, index) => {
      const dot = cell.center[0] * hit[0] + cell.center[1] * hit[1] + cell.center[2] * hit[2];
      if (dot > bestDot) {
        bestDot = dot;
        best = index;
      }
    });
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
  const onDown = (event: PointerEvent): void => {
    const { x, y } = at(event);
    drags.set(event.pointerId, { x, y, startX: x, startY: y, moved: false });
    canvas.setPointerCapture(event.pointerId);
    spin = 0;
    aim = null;
    attention.wake();
  };
  const onMove = (event: PointerEvent): void => {
    const next = at(event);
    pointer = event.pointerType === 'touch' ? null : next;
    pointerMovedAt = performance.now();
    const drag = drags.get(event.pointerId);
    if (drag === undefined) return;
    const others = [...drags].filter(([id]) => id !== event.pointerId);
    if (others.length > 0) {
      const other = others[0]![1];
      const was = Math.hypot(drag.x - other.x, drag.y - other.y);
      const now = Math.hypot(next.x - other.x, next.y - other.y);
      if (was > 0) zoom = Math.max(0.7, Math.min(3.5, (zoom * now) / was));
      drag.moved = true;
      other.moved = true;
    } else if (drag.moved || Math.hypot(next.x - drag.startX, next.y - drag.startY) > DRAG_PX) {
      drag.moved = true;
      const turn = 2.2 / Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight)) / zoom;
      const dx = (drag.x - next.x) * turn;
      yaw += dx;
      spin = reduced ? 0 : dx;
      pitch = Math.max(-1.35, Math.min(1.35, pitch + (next.y - drag.y) * turn));
    }
    drag.x = next.x;
    drag.y = next.y;
    attention.wake();
  };
  const onUp = (event: PointerEvent): void => {
    const drag = drags.get(event.pointerId);
    drags.delete(event.pointerId);
    if (drag === undefined || drag.moved || event.type === 'pointercancel') return;
    const item = itemAt(drag.x, drag.y);
    if (item === -1) {
      setFocus(-1);
      return;
    }
    if (item === focused) {
      options.onOpen?.(item);
      return;
    }
    api.focus(item);
  };
  const onLeave = (): void => {
    pointer = null;
  };
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    zoom = Math.max(0.7, Math.min(3.5, zoom * Math.exp(-event.deltaY * 0.0012)));
    attention.wake();
  };
  const onLost = (event: Event): void => event.preventDefault();
  const onRestored = (): void => {
    renderer = new BoardRenderer(canvas, cells, capacity);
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

  const frame = (now: number): void => {
    request = requestAnimationFrame(frame);
    const started = performance.now();
    // A tab that was hidden does not owe the minutes it was away.
    const dt = Math.min(100, Math.max(0, now - last));
    last = now;
    // A machine that cannot keep up gets fewer pixels rather than fewer frames.
    interval += (dt - interval) * 0.08;
    if (interval > 40 && quality > 0.4) {
      quality *= 0.75;
      interval = 24;
    }

    hovered = pointer === null || drags.size > 0 ? -1 : itemAt(pointer.x, pointer.y);
    if (hovered !== -1 && started - pointerMovedAt < STARE_MS) attention.attend(hovered, dt / 900);
    if (focused !== -1 && hovered === -1) attention.attend(focused, dt / 2600);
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
    });
    for (let cell = 0; cell < progress.length; cell += 1) {
      if (progress[cell]! >= 1) continue;
      progress[cell] = Math.min(1, progress[cell]! + dt / 320);
      if (progress[cell] === 1) before[cell] = life.owner[cell]!;
    }
    if (aim !== null) {
      const turn = 1 - Math.exp(-dt / 520);
      yaw += angleDelta(yaw, aim.yaw) * turn;
      pitch += (aim.pitch - pitch) * turn;
    } else if (drags.size === 0 && Math.abs(spin) > 1e-5) {
      yaw += spin;
      spin *= Math.exp(-dt / 260);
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

    const ratio = Math.min(2, globalThis.devicePixelRatio || 1) * quality;
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const view = camera();
    const largest = Math.max(1, ...counts);
    renderer.draw(
      { matrix: view.matrix, eye: view.eye, width, height, focus: hovered !== -1 ? hovered : focused !== -1 ? focused : attention.gaze() },
      frames.map((shown, item): TerritoryFrame => {
        const slot = slots[item]!;
        const media = slot !== null && slot.frames > 0 ? slot.media : null;
        return {
          center: shown.center,
          radius: shown.radius,
          aspect: media?.aspect ?? 1,
          heat: Math.sqrt(counts[item]! / largest),
          accent: accent(slot?.item.group ?? 0),
          moving: media?.moving ?? false,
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

  /** `count` of these places, each as far as possible from those already chosen. */
  const spread = (places: readonly number[], count: number): number[] => {
    const chosen = places.slice(0, 1);
    while (chosen.length < Math.min(count, places.length)) {
      let best = -1;
      let bestNearest = Infinity;
      for (const place of places) {
        if (chosen.includes(place)) continue;
        const c = cells[homes[place]!]!.center;
        const nearest = Math.max(
          ...chosen.map((other) => {
            const o = cells[homes[other]!]!.center;
            return c[0] * o[0] + c[1] * o[1] + c[2] * o[2];
          })
        );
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
    slots[index]?.media?.close();
    slots[index] = null;
    attention.leave(index);
    become(bury(life, index));
    if (focused === index) setFocus(-1);
  };

  const api: Chamber = {
    admit: (items, near = -1) => {
      const origin = cells[homes[near === -1 ? 0 : near]!]!.center;
      const closeness = (index: number): number => {
        const c = cells[homes[index]!]!.center;
        return c[0] * origin[0] + c[1] * origin[1] + c[2] * origin[2];
      };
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
        const center = [...cells[homes[index]!]!.center] as Vec3;
        Object.assign(targets[index]!, { center, radius: 0.05 });
        Object.assign(frames[index]!, { center: [...center] as Vec3, radius: 0.05 });
      });
      measure();
      // Nobody should have to watch it grow who asked for no motion.
      if (reduced) for (let index = 0; index < 60; index += 1) generation();
      return places.slice(0, entering.length);
    },
    clear: () => {
      occupied().forEach(empty);
      measure();
    },
    attend: (item, amount = 1) => attention.attend(item, amount),
    focus: (item) => {
      if (item < 0) {
        setFocus(-1);
        return;
      }
      if (slots[item] === undefined || slots[item] === null) return;
      attention.attend(item, 3);
      face(item);
      setFocus(item);
    },
    report: () => {
      const shares = attention.shares();
      const view = camera();
      return {
        generation: life.generation,
        cells: cells.length,
        occupied: counts.reduce((sum, value) => sum + value, 0),
        ...tally,
        focus: focused,
        frameMs,
        items: occupied().map((index) => {
          const slot = slots[index]!;
          const c = targets[index]!.center;
          const m = view.matrix;
          const w = m[3]! * c[0] + m[7]! * c[1] + m[11]! * c[2] + m[15]!;
          const x = (m[0]! * c[0] + m[4]! * c[1] + m[8]! * c[2]) / w;
          const y = (m[1]! * c[0] + m[5]! * c[1] + m[9]! * c[2]) / w;
          const front = c[0] * view.eye[0] + c[1] * view.eye[1] + c[2] * view.eye[2] > 1;
          return {
            slot: index,
            id: slot.item.id,
            arm: slot.refusal !== null ? 'refused' : (slot.media?.arm ?? 'loading'),
            refusal: slot.refusal ?? slot.media?.stopped?.() ?? null,
            cells: counts[index]!,
            share: shares[index]!,
            frames: slot.frames,
            at: front ? [((x + 1) / 2) * canvas.clientWidth, ((1 - y) / 2) * canvas.clientHeight] : null,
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
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      occupied().forEach((index) => {
        slots[index]?.media?.close();
        slots[index] = null;
      });
      renderer.dispose();
    },
  };
  return api;
}
