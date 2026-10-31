const HTML_ENTITY_VALUES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};
const HTML_ENTITY_PATTERN = /&(#(?:x[\da-f]{1,6}|\d{1,7})|[a-z][\da-z]+);/gi;

/**
 * Handles the hexgrid 3d decode HTMLEntities workflow.
 */
export function decodeHTMLEntities(str: string): string {
  return str.replace(HTML_ENTITY_PATTERN, (entity, reference: string) => {
    if (!reference.startsWith('#')) {
      return HTML_ENTITY_VALUES[reference.toLowerCase()] ?? entity;
    }
    const hexadecimal = reference[1]?.toLowerCase() === 'x';
    const digits = reference.slice(hexadecimal ? 2 : 1);
    const codePoint = Number.parseInt(digits, hexadecimal ? 16 : 10);
    if (
      !Number.isInteger(codePoint) ||
      codePoint < 0 ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return entity;
    }
    return String.fromCodePoint(codePoint);
  });
}

const HTML_ENTITY_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Encodes HTML's structural characters for safe text or attribute insertion. */
export function encodeHTMLEntities(str: string): string {
  return str.replace(/[&<>"']/g, (character) => HTML_ENTITY_ESCAPES[character] ?? character);
}
