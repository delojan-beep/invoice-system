// Dedupe keys: the same bank row gets the same key every time its file is imported, so a
// second import of an overlapping statement adds nothing. Pure and synchronous, so it can run
// in the browser as well as on the server.

import type { NormalisedRow } from "./types";

/** cyrb53: a small, stable, non-cryptographic 53-bit string hash, as 14 hex characters. */
export function stableHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return value.toString(16).padStart(14, "0");
}

export function normaliseDescription(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * One key per row, in file order. A bank's own transaction ID is used when there is one.
 * Otherwise the key is a hash of the date, amount, currency and description, plus which
 * occurrence of that same tuple this is in the file. That keeps two identical charges on the
 * same day as two rows, while a re-import of the same file produces the same keys.
 */
export function dedupeKeys(rows: readonly NormalisedRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    if (row.externalId) return `ext:${row.externalId.trim()}`;
    const tuple = [row.bookedOn, row.amountMinor, row.currencyCode, normaliseDescription(row.description)].join("|");
    const occurrence = (seen.get(tuple) ?? 0) + 1;
    seen.set(tuple, occurrence);
    return `h:${stableHash(`${tuple}|${occurrence}`)}`;
  });
}
