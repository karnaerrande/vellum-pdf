
import { ascii, bytes } from '../util/binary.mjs';
import { parseTTF } from './parse.mjs';

/**
 * Build a sparse static TrueType (glyf) subset preserving glyph IDs, horizontal metrics,
 * and recursive composite glyph dependencies while stripping unused outlines.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Static TrueType binary.
 * @param {Iterable<string>} characters Characters to retain in the subset.
 * @param {Iterable<number>} [glyphIDs=[]] Additional shaped glyph IDs to retain.
 * @returns {Uint8Array} Rebuilt subset TrueType font binary with updated checksums.
 */
export function subsetTrueType(input, characters, glyphIDs = []) {
  const f = parseTTF(input);
  const b = f.b;
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tables = new Map();
  for (let j = 0; j < d.getUint16(4); j++) {
    const o = 12 + j * 16;
    const k = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    const a = d.getUint32(o + 8);
    const z = d.getUint32(o + 12);
    if (a + z > b.length) throw Error('Invalid sfnt table');
    tables.set(k, b.slice(a, a + z));
  }
  const head = tables.get('head');
  const loc = tables.get('loca');
  const gly = tables.get('glyf');
  if (!head || !loc || !gly) throw Error('Missing glyf/loca');
  const hd = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const locFmt = hd.getInt16(50);
  if (locFmt !== 0 && locFmt !== 1) throw Error('Invalid head.indexToLocFormat');
  const short = locFmt === 0;
  const expectedLocaBytes = (f.num + 1) * (short ? 2 : 4);
  if (loc.byteLength < expectedLocaBytes) throw Error('Truncated loca table');
  const ld = new DataView(loc.buffer, loc.byteOffset, loc.byteLength);
  const offset = j => (short ? ld.getUint16(j * 2) * 2 : ld.getUint32(j * 4));

  const keep = new Set([0]);
  const todo = [0];
  for (const c of characters) {
    const g = f.glyph(c.codePointAt(0));
    if (g < f.num && !keep.has(g)) {
      keep.add(g);
      todo.push(g);
    }
  }
  for (const g of glyphIDs) {
    if (!Number.isInteger(g) || g < 0 || g >= f.num) throw Error('Invalid shaped glyph ID');
    if (!keep.has(g)) {
      keep.add(g);
      todo.push(g);
    }
  }

  while (todo.length) {
    const g = todo.pop();
    const a = offset(g);
    const z = offset(g + 1);
    if (z < a || z > gly.length) throw Error('Invalid glyph bounds');
    if (z - a < 10) continue;
    const v = new DataView(gly.buffer, gly.byteOffset + a, z - a);
    if (v.getInt16(0) >= 0) continue;
    let pos = 10;
    let flags = 0;
    let guard = 0;
    do {
      if (++guard > 4096 || pos + 4 > z - a) throw Error('Invalid or truncated composite glyph');
      flags = v.getUint16(pos);
      const child = v.getUint16(pos + 2);
      if (child >= f.num) throw Error('Invalid composite glyph component');
      if (!keep.has(child)) {
        keep.add(child);
        todo.push(child);
      }
      const step = 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 64 ? 4 : flags & 128 ? 8 : 0);
      if (pos + step > z - a) throw Error('Composite glyph component args out of bounds');
      pos += step;
    } while (flags & 32);
  }

  const chunks = [];
  const locations = new Uint8Array((f.num + 1) * 4);
  const lv = new DataView(locations.buffer);
  let size = 0;
  for (let g = 0; g < f.num; g++) {
    lv.setUint32(g * 4, size);
    if (keep.has(g)) {
      const chunk = gly.slice(offset(g), offset(g + 1));
      const pad = new Uint8Array((4 - (chunk.length % 4)) % 4);
      chunks.push(chunk, pad);
      size += chunk.length + pad.length;
    }
  }
  lv.setUint32(f.num * 4, size);
  tables.set('glyf', bytes(...chunks));
  tables.set('loca', locations);
  hd.setInt16(50, 1);
  hd.setUint32(8, 0);
  tables.delete('DSIG');

  const sum = a => {
    let v = 0;
    for (let i = 0; i < a.length; i += 4) {
      v = (v + (((a[i] || 0) << 24) | ((a[i + 1] || 0) << 16) | ((a[i + 2] || 0) << 8) | (a[i + 3] || 0))) >>> 0;
    }
    return v;
  };
  const entries = [...tables].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const count = entries.length;
  const power = 2 ** Math.floor(Math.log2(count));
  let pos = 12 + count * 16;
  const directory = new Uint8Array(pos);
  const dv = new DataView(directory.buffer);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, count);
  dv.setUint16(6, power * 16);
  dv.setUint16(8, Math.log2(power));
  dv.setUint16(10, count * 16 - power * 16);
  const body = [];
  let headOffset = 0;
  entries.forEach(([k, a], j) => {
    const o = 12 + j * 16;
    directory.set(ascii(k), o);
    dv.setUint32(o + 4, sum(a));
    dv.setUint32(o + 8, pos);
    dv.setUint32(o + 12, a.length);
    if (k === 'head') headOffset = pos;
    const pad = new Uint8Array((4 - (a.length % 4)) % 4);
    body.push(a, pad);
    pos += a.length + pad.length;
  });
  const result = bytes(directory, ...body);
  new DataView(result.buffer).setUint32(headOffset + 8, (0xb1b0afba - sum(result)) >>> 0);
  return result;
}
