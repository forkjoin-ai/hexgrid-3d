/**
 * WHERE ATTENTION COMES FROM.
 *
 * Each item has a resting `salience` (what the page itself emphasises) and a live charge
 * that people add by looking, hovering, focusing and clicking, and that decays by half
 * every `halfLifeMs`. Income is the board's whole attention budget split by those shares:
 * attention is finite, so one thing growing is something else shrinking.
 *
 * Interest also lasts: each look lifts the item's resting salience a little, so what a person
 * keeps returning to settles at a larger size than it came with.
 *
 * When nobody is looking, the board looks for itself: a wandering gaze fixates the most
 * salient item, then inhibits its return (Itti and Koch's winner-take-all with inhibition
 * of return), so it tours the page in order of importance instead of staring. Any real
 * attention silences it at once. Deterministic: no `Math.random`.
 */

export interface AttentionOptions {
  readonly halfLifeMs?: number;
  readonly idleAfterMs?: number;
  readonly fixationMs?: number;
  readonly inhibitionHalfLifeMs?: number;
  /** Charge the wandering gaze gives one item, over one fixation. */
  readonly gazeCharge?: number;
  /** The most of the board one item may hold (0..1), so its rivals stay in sight. */
  readonly maxShare?: number;
  /** False for `prefers-reduced-motion`: the board stays still until someone acts. */
  readonly wander?: boolean;
}

const MAX_CHARGE = 12;
const FLOOR = 0.02;
/** How fast attending to one item takes charge from the others. */
const SHIFT = 0.35;
/** What one look adds to the resting salience, and how far looking can lift it. */
const LEARN = 0.04;
const MAX_SALIENCE = 2;
/** Being in front of someone is worth a little: one look's charge in this long, up to a limit. */
const SEEN_MS = 4000;
const SEEN_CHARGE = 1.5;
/** Turned away from, charge halves this fast. */
const HIDDEN_HALF_LIFE_MS = 2500;

export class AttentionField {
  private readonly salience: number[];
  private readonly charge: Float64Array;
  private readonly inhibition: Float64Array;
  private readonly options: Required<AttentionOptions>;
  private idleMs = 0;
  private fixationLeft = 0;
  private fixated = -1;

  /** One resting salience per place; 0 is an empty place. */
  constructor(salience: readonly number[], options: AttentionOptions = {}) {
    this.salience = salience.map((value) => (value === 0 ? 0 : Number.isFinite(value) ? Math.max(FLOOR, value) : FLOOR));
    this.charge = new Float64Array(salience.length);
    this.inhibition = new Float64Array(salience.length);
    this.options = {
      halfLifeMs: 9000,
      idleAfterMs: 6000,
      fixationMs: 4200,
      inhibitionHalfLifeMs: 120_000,
      gazeCharge: 2.4,
      maxShare: 0.2,
      wander: true,
      ...options,
    };
  }

  /** Something new to look at, unseen so far. */
  enter(item: number, salience: number): void {
    this.leave(item);
    this.salience[item] = Number.isFinite(salience) ? Math.max(FLOOR, salience) : FLOOR;
  }

  /** The item is gone: it has no share, and the gaze passes over it. */
  leave(item: number): void {
    this.salience[item] = 0;
    this.charge[item] = 0;
    this.inhibition[item] = 0;
    if (this.fixated === item) {
      this.fixated = -1;
      this.fixationLeft = 0;
    }
  }

  /** A person attended to `item`. `amount` 1 is roughly a deliberate look. */
  attend(item: number, amount: number): void {
    if (!(this.salience[item]! > 0) || !(amount > 0)) return;
    this.charge[item] = Math.min(MAX_CHARGE, this.charge[item]! + amount);
    this.salience[item] = Math.max(this.salience[item]!, Math.min(MAX_SALIENCE, this.salience[item]! + LEARN * amount));
    this.wake();
    // Attention moves, it is not added: looking here is looking away from there.
    const kept = Math.exp(-SHIFT * amount);
    for (let other = 0; other < this.charge.length; other += 1) {
      if (other !== item) this.charge[other] = this.charge[other]! * kept;
    }
  }

  /**
   * A person has the board in front of them: `facing` says how squarely each item is shown,
   * 1 in the middle to 0 out of sight. What is shown gains a little; what was turned away loses.
   */
  see(facing: readonly number[], deltaMs: number): void {
    const dt = Math.max(0, deltaMs);
    facing.forEach((shown, item) => {
      const charge = this.charge[item]!;
      if (shown > 0 && this.salience[item]! > 0) this.charge[item] = Math.max(charge, Math.min(SEEN_CHARGE * shown, charge + (shown * dt) / SEEN_MS));
      else this.charge[item] = charge * 2 ** (-dt / HIDDEN_HALF_LIFE_MS);
    });
  }

  /** A person is here, even if not looking at any item: the gaze stops wandering. */
  wake(): void {
    this.idleMs = 0;
    this.fixated = -1;
    this.fixationLeft = 0;
  }

  /** The item the board's own gaze is on, or -1. */
  gaze(): number {
    return this.fixated;
  }

  /** Advance time. Returns the item a new fixation landed on, or -1. */
  advance(deltaMs: number): number {
    const dt = Math.max(0, deltaMs);
    const keep = 2 ** (-dt / this.options.halfLifeMs);
    const forget = 2 ** (-dt / this.options.inhibitionHalfLifeMs);
    for (let item = 0; item < this.charge.length; item += 1) {
      this.charge[item] = this.charge[item]! * keep;
      this.inhibition[item] = this.inhibition[item]! * forget;
    }
    this.idleMs += dt;
    if (!this.options.wander || this.charge.length === 0 || this.idleMs < this.options.idleAfterMs) return -1;

    let landed = -1;
    if (this.fixationLeft <= 0) {
      let best = -1;
      let bestScore = -Infinity;
      for (let item = 0; item < this.salience.length; item += 1) {
        if (this.salience[item] === 0) continue;
        const score = this.salience[item]! * (1 - this.inhibition[item]!);
        if (score > bestScore) {
          bestScore = score;
          best = item;
        }
      }
      if (best === -1) return -1;
      this.fixated = best;
      this.inhibition[best] = 1;
      this.fixationLeft = this.options.fixationMs;
      landed = best;
    }
    const spent = Math.min(dt, this.fixationLeft);
    this.fixationLeft -= dt;
    this.charge[this.fixated] = Math.min(
      MAX_CHARGE,
      this.charge[this.fixated]! + (this.options.gazeCharge * spent) / this.options.fixationMs
    );
    return landed;
  }

  /** Each item's share of the board's attention; sums to 1 unless nothing is present. */
  shares(): number[] {
    const weights = this.salience.map((value, item) => value + this.charge[item]!);
    const total = weights.reduce((sum, value) => sum + value, 0);
    if (total === 0) return weights;
    const shares = weights.map((value) => value / total);
    // What an item cannot hold is split among the rest, in proportion; each pass caps at
    // least one more item, so this ends.
    const cap = Math.max(this.options.maxShare, 1 / weights.filter((value) => value > 0).length);
    const capped = new Set<number>();
    for (;;) {
      const over = shares.findIndex((share, item) => share > cap && !capped.has(item));
      if (over === -1) return shares;
      const spare = shares[over]! - cap;
      shares[over] = cap;
      capped.add(over);
      const rest = shares.reduce((sum, share, item) => (capped.has(item) ? sum : sum + share), 0);
      if (rest === 0) return shares;
      shares.forEach((share, item) => {
        if (!capped.has(item)) shares[item] = share * (1 + spare / rest);
      });
    }
  }

  /** The budget split into integers that sum to it exactly (largest remainder). */
  income(budget: number): Int32Array {
    const exact = this.shares().map((share) => share * budget);
    if (exact.every((value) => value === 0)) return new Int32Array(exact.length);
    const out = Int32Array.from(exact, Math.floor);
    let left = budget - out.reduce((sum, value) => sum + value, 0);
    const order = exact
      .map((value, item) => ({ item, rest: value - Math.floor(value) }))
      .sort((a, b) => b.rest - a.rest || a.item - b.item);
    for (const { item } of order) {
      if (left <= 0) break;
      out[item] = out[item]! + 1;
      left -= 1;
    }
    return out;
  }
}
