
import { MAX_DEFAULT_PAGES } from '../util/binary.mjs';

function collectAtomicTextOps(ops, out = []) {
  for (const o of ops) {
    if (o.type === 'text') out.push(o);
    else if (o.type === 'group' && Array.isArray(o.ops)) collectAtomicTextOps(o.ops, out);
  }
  return out;
}

function pageSlices(ir, height, smart, maxPages = MAX_DEFAULT_PAGES) {
  let top = 0;
  const out = [];
  const textOps = smart ? collectAtomicTextOps(ir.ops) : [];
  const keepBoxes = smart ? ir.keepTogether || [] : [];

  while (top < ir.height - 1e-6 || !out.length) {
    let end = Math.min(ir.height, top + height);
    if (smart && end < ir.height - 1e-6) {
      const minBreak = top + height * 0.25;
      let changed = true;
      let iter = 0;
      while (changed && iter++ < 32) {
        changed = false;
        for (const b of keepBoxes) {
          if (b.y < end - 0.5 && b.y + b.h > end + 0.5 && b.h < height * 0.75 && b.y > minBreak) {
            end = b.y;
            changed = true;
          }
        }
        for (const o of textOps) {
          if (o.y < end - 0.5 && o.y + o.h > end + 0.5 && o.h < height * 0.5 && o.y > minBreak) {
            end = o.y;
            changed = true;
          }
        }
      }
    }
    if (end <= top + 1e-4) end = Math.min(ir.height, top + height);
    if (end <= top) end = top + height;
    out.push([top, end]);
    top = end;
    if (out.length > maxPages) throw Error('Page limit exceeded');
  }
  return out;
}

/**
 * Assign IR operations to intersecting vertical page slices in O(N log P + K) time while
 * preserving original paint order within each page.
 *
 * @template {{ y: number, h: number }} T
 * @param {readonly T[]} ops Operations with finite y and non-negative h coordinates.
 * @param {ReadonlyArray<readonly [number, number]>} slices Sorted [top, bottom] page intervals.
 * @returns {T[][]} Array of per-page operation buckets.
 */
export function indexPageOperations(ops, slices) {
  if (!Array.isArray(ops) || !Array.isArray(slices)) throw Error('Invalid arguments to indexPageOperations');
  const buckets = slices.map(() => []);
  for (const o of ops) {
    if (!o || !Number.isFinite(o.y) || !Number.isFinite(o.h) || o.h < 0) {
      throw Error('Invalid operation geometry');
    }
    let lo = 0;
    let hi = slices.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (slices[mid][1] <= o.y) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < slices.length && slices[i][0] < o.y + o.h; i++) {
      const [top, bot] = slices[i];
      if (o.y + o.h > top && o.y < bot) buckets[i].push(o);
    }
  }
  return buckets;
}

export { collectAtomicTextOps, pageSlices };
