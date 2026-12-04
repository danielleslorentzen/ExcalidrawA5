import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

/**
 * Order keys ("fractional indexes"). Each notebook, section and page has a
 * `position` string; lists sort by plain string comparison of it. Moving one
 * item only changes that item's key, which keeps sync changes small.
 */

export const comparePositions = (a: { position: string }, b: { position: string }) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0;

export const byPosition = <T extends { position: string }>(items: readonly T[]) => [...items].sort(comparePositions);

/** A key between two neighbours (null = open end). */
export const between = (before: string | null | undefined, after: string | null | undefined) =>
  generateKeyBetween(before ?? null, after ?? null);

/** n keys in order between two neighbours. */
export const keysBetween = (before: string | null | undefined, after: string | null | undefined, n: number) =>
  generateNKeysBetween(before ?? null, after ?? null, n);

/**
 * Given items in their wanted order, returns new keys for as few of them as
 * possible: the longest run already in order keeps its keys, the rest get
 * keys between their kept neighbours.
 */
export function reposition(ordered: readonly { id: string; position: string | null }[]): Map<string, string> {
  const n = ordered.length;
  // Longest strictly increasing subsequence of positions (n is small).
  const len = new Array<number>(n).fill(0);
  const prev = new Array<number>(n).fill(-1);
  let best = -1;
  for (let i = 0; i < n; i++) {
    const pi = ordered[i].position;
    if (pi === null) continue;
    len[i] = 1;
    for (let j = 0; j < i; j++) {
      const pj = ordered[j].position;
      if (pj !== null && pj < pi && len[j] + 1 > len[i]) {
        len[i] = len[j] + 1;
        prev[i] = j;
      }
    }
    if (best === -1 || len[i] > len[best]) best = i;
  }
  const keep = new Set<number>();
  for (let i = best; i !== -1; i = prev[i]) keep.add(i);

  const out = new Map<string, string>();
  let i = 0;
  while (i < n) {
    if (keep.has(i)) {
      i++;
      continue;
    }
    // A run of items to re-key, between the kept items around it.
    let j = i;
    while (j < n && !keep.has(j)) j++;
    const lo = i > 0 ? (out.get(ordered[i - 1].id) ?? ordered[i - 1].position) : null;
    const hi = j < n ? ordered[j].position : null;
    const keys = keysBetween(lo, hi, j - i);
    for (let k = i; k < j; k++) out.set(ordered[k].id, keys[k - i]);
    i = j;
  }
  return out;
}
