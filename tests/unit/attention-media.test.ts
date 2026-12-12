import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { hasTritonRung, wrapText } from '../../src/life/media';

const width = (text: string): number => text.length;

describe('attention board media', () => {
  it('wraps words without losing any when they fit', () => {
    const text = 'small differences grow until two paths share nothing';
    const lines = wrapText(width, text, 16, 9);
    expect(lines.every((line) => line.length <= 16)).toBe(true);
    expect(lines.join(' ')).toBe(text);
  });

  it('marks a cut, both for too many lines and for a word too long', () => {
    const lines = wrapText(width, 'one two three four five six seven', 9, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1]!.endsWith('…')).toBe(true);
    expect(wrapText(width, 'antidisestablishmentarianism', 10, 3)).toEqual(['antidises…']);
  });

  it('tells a .ti with a triton rung from a plain PNG and from junk', () => {
    const seed = new URL('../../../../apps/triton-video/public/seed/becoming-knot.ti', import.meta.url);
    const ti = new Uint8Array(readFileSync(seed));
    expect(hasTritonRung(ti)).toBe(true);
    // The same container cut before the rung is still a PNG start, and has none.
    expect(hasTritonRung(ti.slice(0, 33))).toBe(false);
    expect(hasTritonRung(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(false);
  });
});
