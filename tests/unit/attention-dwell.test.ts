import { describe, expect, it } from 'bun:test';
import { AttentionField } from '../../src/life/attention';

describe('dwelling on things', () => {
  it('gives what is in front of someone a little more, most in the middle', () => {
    const field = new AttentionField([1, 1, 1], { maxShare: 1 });
    for (let at = 0; at < 20; at += 1) field.see([1, 0.4, 0], 250);
    const [middle, edge, behind] = field.shares();
    expect(middle!).toBeGreaterThan(edge!);
    expect(edge!).toBeGreaterThan(behind!);
    expect(middle!).toBeLessThan(0.6);
  });

  it('takes from what is turned away', () => {
    const field = new AttentionField([1, 1], { maxShare: 1 });
    field.attend(0, 5);
    const before = field.shares()[0]!;
    for (let at = 0; at < 20; at += 1) field.see([0, 1], 250);
    expect(field.shares()[0]!).toBeLessThan(before * 0.7);
  });

  it('never takes away what a real look gave, while it is in sight', () => {
    const field = new AttentionField([1, 1], { maxShare: 1 });
    field.attend(0, 8);
    const before = field.shares()[0]!;
    field.see([0.2, 0], 250);
    expect(field.shares()[0]!).toBeGreaterThanOrEqual(before);
  });

  it('lets interest last: looked at often, a thing rests larger than it came', () => {
    const field = new AttentionField([1, 1], { maxShare: 1, wander: false });
    for (let at = 0; at < 10; at += 1) field.attend(0, 1);
    field.advance(10 * 60_000);
    expect(field.shares()[0]!).toBeGreaterThan(0.55);
  });

  it('leaves empty places empty', () => {
    const field = new AttentionField([1, 0]);
    field.see([1, 1], 1000);
    expect(field.shares()).toEqual([1, 0]);
  });
});
