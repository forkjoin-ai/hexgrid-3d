import { describe, expect, it } from 'bun:test';
import { filmTable } from '../../scripts/film-table';
import { FILM_COLOURS, FILM_MAX_NM, FILM_STEPS } from '../../src/life/film';

const shown = Uint8Array.from(atob(FILM_COLOURS), (byte) => byte.charCodeAt(0));
const at = (nm: number): number[] => {
  const step = Math.round((nm / FILM_MAX_NM) * (FILM_STEPS - 1));
  return [...shown.slice(step * 3, step * 3 + 3)];
};

describe('the film', () => {
  it('is what the optics package says it is', () => {
    expect([...filmTable()]).toEqual([...shown]);
  });

  it('goes as a soap film does: black, silver, straw, purple, blue, green', () => {
    expect(at(0)).toEqual([0, 0, 0]);
    const silver = at(95);
    expect(Math.max(...silver) - Math.min(...silver)).toBeLessThan(20);
    const [red, green, blue] = at(150);
    expect(red! > green! && green! > blue!).toBe(true);
    expect(at(191)[1]!).toBeLessThan(Math.min(at(191)[0]!, at(191)[2]!));
    expect(at(230)[2]!).toBe(Math.max(...at(230)));
    expect(at(290)[1]!).toBe(Math.max(...at(290)));
  });
});
