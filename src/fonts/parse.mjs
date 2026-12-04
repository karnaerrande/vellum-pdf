
import { MAX_FONT_BYTES, toUint8 } from '../util/binary.mjs';

function parseTTF(input) {
  const b = toUint8(input);
  if (b.byteLength < 12 || b.byteLength > MAX_FONT_BYTES) throw Error('Invalid or unsupported TrueType font size');
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u = o => {
    if (o < 0 || o + 2 > b.byteLength) throw Error('Font binary truncated (uint16 out of bounds)');
    return d.getUint16(o);
  };
  const i = o => {
    if (o < 0 || o + 2 > b.byteLength) throw Error('Font binary truncated (int16 out of bounds)');
    return d.getInt16(o);
  };
  const l = o => {
    if (o < 0 || o + 4 > b.byteLength) throw Error('Font binary truncated (uint32 out of bounds)');
    return d.getUint32(o);
  };
  if (l(0) !== 0x00010000) throw Error('Expected uncompressed TrueType (glyf) font');
  const numTables = u(4);
  if (numTables === 0 || numTables > 256 || 12 + numTables * 16 > b.byteLength) {
    throw Error('Invalid TrueType table directory');
  }
  const tables = {};
  const lengths = {};
  for (let j = 0; j < numTables; j++) {
    const o = 12 + j * 16;
    const tag = String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
    const off = l(o + 8);
    const len = l(o + 12);
    if (off + len > b.byteLength) throw Error(`Invalid sfnt table bounds for ${tag}`);
    tables[tag] = off;
    lengths[tag] = len;
  }
  for (const t of ['head', 'hhea', 'hmtx', 'cmap', 'maxp', 'glyf']) {
    if (tables[t] === undefined) throw Error('Missing font table ' + t);
  }
  if (lengths.head < 54) throw Error('Invalid head table length');
  if (lengths.hhea < 36) throw Error('Invalid hhea table length');
  if (lengths.maxp < 6) throw Error('Invalid maxp table length');
  if (lengths.cmap < 4) throw Error('Invalid cmap table length');

  const h = tables.head;
  const hh = tables.hhea;
  const m = tables.hmtx;
  const units = u(h + 18);
  if (units < 16 || units > 16384) throw Error('Invalid font unitsPerEm: ' + units);
  const num = u(tables.maxp + 4);
  if (num === 0) throw Error('Font has zero glyphs');
  const hm = u(hh + 34);
  if (hm === 0 || hm > num || lengths.hmtx < hm * 4) throw Error('Invalid hmtx metrics count');

  const c = tables.cmap;
  const cmapEnd = c + lengths.cmap;
  const numSub = u(c + 2);
  if (c + 4 + numSub * 8 > cmapEnd) throw Error('Invalid cmap encoding records');

  let best = 0;
  let rank = 0;
  for (let j = 0; j < numSub; j++) {
    const o = c + 4 + j * 8;
    const platform = u(o);
    const encoding = u(o + 2);
    const isUnicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (!isUnicode) continue;
    const subRel = l(o + 4);
    const off = c + subRel;
    if (off + 6 > cmapEnd) continue;
    const fmt = u(off);
    const r = fmt === 12 ? 4 : fmt === 4 ? (platform === 3 && encoding === 1 ? 3 : 2) : 0;
    if (r > rank) {
      best = off;
      rank = r;
    }
  }
  if (!rank) throw Error('No Unicode cmap');

  // Validate selected cmap subtable header bounds up front
  if (rank === 4) {
    if (best + 16 > cmapEnd) throw Error('Truncated cmap format 12');
    const nGroups = l(best + 12);
    if (best + 16 + nGroups * 12 > cmapEnd) throw Error('Invalid cmap format 12 groups');
  } else {
    if (best + 16 > cmapEnd) throw Error('Truncated cmap format 4');
    const segCountX2 = u(best + 6);
    if (segCountX2 < 2 || segCountX2 % 2 !== 0) throw Error('Invalid cmap format 4 segCount');
    if (best + 16 + 4 * segCountX2 > cmapEnd) throw Error('Truncated cmap format 4 segments');
  }

  function glyph(cp) {
    if (rank === 4) {
      let lo = 0;
      let hi = l(best + 12) - 1;
      while (lo <= hi) {
        const j = (lo + hi) >>> 1;
        const o = best + 16 + j * 12;
        const a = l(o);
        const z = l(o + 4);
        if (cp < a) hi = j - 1;
        else if (cp > z) lo = j + 1;
        else {
          const gid = l(o + 8) + cp - a;
          return gid < num ? gid : 0;
        }
      }
      return 0;
    }
    if (cp > 65535) return 0;
    const k = u(best + 6) / 2;
    const e = best + 14;
    const a = e + 2 * k + 2;
    const delta = a + 2 * k;
    const ro = delta + 2 * k;
    for (let j = 0; j < k; j++) {
      if (cp <= u(e + 2 * j)) {
        const start = u(a + 2 * j);
        if (cp < start) return 0;
        const r = u(ro + 2 * j);
        let v;
        if (r) {
          const idxOff = ro + 2 * j + r + 2 * (cp - start);
          if (idxOff + 2 > cmapEnd) return 0;
          v = u(idxOff);
        } else {
          v = cp;
        }
        const gid = v ? (v + i(delta + 2 * j)) & 65535 : 0;
        return gid < num ? gid : 0;
      }
    }
    return 0;
  }

  return {
    b,
    units,
    glyph,
    width: g => Math.round((u(m + 4 * Math.min(Math.max(0, g), hm - 1)) * 1000) / units),
    bbox: [36, 38, 40, 42].map(o => Math.round((i(h + o) * 1000) / units)),
    asc: Math.round((i(hh + 4) * 1000) / units),
    desc: Math.round((i(hh + 6) * 1000) / units),
    num
  };
}

const isIgnorableFormatChar = cp => cp === 0x200c || cp === 0x200d || cp === 0xfeff || cp === 0x00ad;

export { parseTTF, isIgnorableFormatChar };
