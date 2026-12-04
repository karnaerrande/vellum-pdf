/**
 * Ridulian (ridulian-pdf) v1.1.0 — Browser-native vector HTML/CSS-to-PDF compiler.
 * MIT License. Zero mandatory runtime dependencies. Optional HarfBuzzJS and WOFF2 WASM adapters.
 *
 * Built from src/ via `npm run build`. Edit modules in src/ rather than editing this file directly.
 */

// --- src/util/binary.mjs ---
const enc = new TextEncoder();

/** Format finite real numbers for PDF syntax without scientific notation or -0. */
const n = v => {
  if (!Number.isFinite(v)) return '0';
  const clamped = Math.max(-1e12, Math.min(1e12, v));
  const s = clamped.toFixed(4).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1');
  return s === '-0' || s === '-0.0' ? '0' : s;
};

const ascii = s => enc.encode(s);
const bytes = (...parts) => {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
};
const hex = a => Array.from(a, x => x.toString(16).padStart(2, '0')).join('');
const h4 = x => x.toString(16).padStart(4, '0');

/** Sanitize lone UTF-16 surrogates before encoding PDF UTF-16BE strings. */
function wellFormedString(input) {
  const s = String(input ?? '');
  if (typeof s.toWellFormed === 'function') return s.toWellFormed();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i] + s[i + 1];
        i++;
      } else out += '\ufffd';
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      out += '\ufffd';
    } else out += s[i];
  }
  return out;
}

const utf16hex = s => {
  const clean = wellFormedString(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ');
  return Array.from({ length: clean.length }, (_, i) => h4(clean.charCodeAt(i))).join('');
};

const cp1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const textHex = (s, warn) =>
  hex(
    Array.from(s, c => {
      const x = c.codePointAt(0);
      if (x < 128 || (x >= 160 && x <= 255)) return x;
      const i = cp1252.indexOf(c);
      if (i >= 0) return i + 128;
      warn(`Unsupported character U+${x.toString(16).toUpperCase()}`);
      return 63;
    })
  );

const color = s => {
  if (!s || typeof s !== 'string') return [0, 0, 0, 0];
  const a = s.match(/[-+]?(?:\d*\.\d+|\d+)/g)?.map(Number);
  return a && s.startsWith('rgb') && a.length >= 3
    ? [
        Math.max(0, Math.min(1, a[0] / 255)),
        Math.max(0, Math.min(1, a[1] / 255)),
        Math.max(0, Math.min(1, a[2] / 255)),
        Math.max(0, Math.min(1, a[3] ?? 1))
      ]
    : [0, 0, 0, 0];
};
const rgb = c => c.slice(0, 3).map(n).join(' ');
const rect = (r, root) => ({ x: r.left - root.left, y: r.top - root.top, w: r.width, h: r.height });
const px = s => parseFloat(s) || 0;

const STANDARD_TYPE1_FONTS = new Set([
  'Helvetica',
  'Helvetica-Bold',
  'Helvetica-Oblique',
  'Helvetica-BoldOblique',
  'Times-Roman',
  'Times-Bold',
  'Times-Italic',
  'Times-BoldItalic',
  'Courier',
  'Courier-Bold',
  'Courier-Oblique',
  'Courier-BoldOblique',
  'Symbol',
  'ZapfDingbats'
]);

const font = s => {
  const family = (s.fontFamily || '').toLowerCase();
  const base = /mono|courier/.test(family) ? 'Courier' : /^(times|georgia|serif)/.test(family) ? 'Times' : 'Helvetica';
  const bold = s.fontWeight === 'bold' || s.fontWeight === 'bolder' || Number(s.fontWeight) >= 600;
  const italic = /italic|oblique/.test(s.fontStyle);
  return base === 'Times'
    ? `Times-${bold ? (italic ? 'BoldItalic' : 'Bold') : italic ? 'Italic' : 'Roman'}`
    : base + (bold || italic ? '-' + (bold ? 'Bold' : '') + (italic ? 'Oblique' : '') : '');
};

const MAX_FONT_BYTES = 64 * 1024 * 1024;
const MAX_DEFAULT_OPS = 250000;
const MAX_DEFAULT_PAGES = 1000;
const MAX_DOM_DEPTH = 512;

function toUint8(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer ?? input, input.byteOffset ?? 0, input.byteLength);
  }
  throw Error('Expected Uint8Array or ArrayBuffer binary data');
}

async function codec(data, format, compress = false, maxBytes = MAX_FONT_BYTES) {
  const C = compress ? globalThis.CompressionStream : globalThis.DecompressionStream;
  if (!C) throw Error('Browser compression streams unavailable');
  const stream = new Blob([data]).stream().pipeThrough(new C(format));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw Error('Stream exceeds maximum decompressed size limit');
    }
    chunks.push(value);
  }
  return bytes(...chunks);
}

// --- src/util/geometry.mjs ---
const KAPPA = 0.5522847498;

/** Parse CSS border-radius corner value ("12px", "50%", "20px 10px") into [rx, ry]. */
function parseCornerRadius(val, w, h) {
  if (!val || val === '0px' || val === '0') return [0, 0];
  const parts = val.trim().split(/\s+/);
  const resolve = (tok, base) => {
    if (!tok) return 0;
    if (tok.endsWith('%')) return Math.max(0, (parseFloat(tok) || 0) * base / 100);
    return Math.max(0, parseFloat(tok) || 0);
  };
  const rx = resolve(parts[0], w);
  const ry = resolve(parts[1] ?? parts[0], h);
  return [rx, ry];
}

/** Normalize 4 corners [[tlx,tly],[trx,try],[brx,bry],[blx,bly]] per CSS Backgrounds & Borders §4.5. */
function normalizeRadii(corners, w, h) {
  if (w <= 0 || h <= 0) return [[0, 0], [0, 0], [0, 0], [0, 0]];
  const [tl, tr, br, bl] = corners;
  const factors = [
    tl[0] + tr[0] > 0 ? w / (tl[0] + tr[0]) : 1,
    bl[0] + br[0] > 0 ? w / (bl[0] + br[0]) : 1,
    tl[1] + bl[1] > 0 ? h / (tl[1] + bl[1]) : 1,
    tr[1] + br[1] > 0 ? h / (tr[1] + br[1]) : 1
  ];
  const f = Math.min(1, ...factors);
  return corners.map(([rx, ry]) => [rx * f, ry * f]);
}

function roundedCorners(x, y, w, h, corners) {
  const [[tlx, tly], [trx, try_], [brx, bry], [blx, bly]] = normalizeRadii(corners, w, h);
  const f = (...a) => a.map(n).join(' ');
  const cmds = [`${f(x + tlx, y)} m`, `${f(x + w - trx, y)} l`];
  if (trx > 0 || try_ > 0) {
    cmds.push(`${f(x + w - trx + KAPPA * trx, y, x + w, y + try_ - KAPPA * try_, x + w, y + try_)} c`);
  }
  cmds.push(`${f(x + w, y + h - bry)} l`);
  if (brx > 0 || bry > 0) {
    cmds.push(`${f(x + w, y + h - bry + KAPPA * bry, x + w - brx + KAPPA * brx, y + h, x + w - brx, y + h)} c`);
  }
  cmds.push(`${f(x + blx, y + h)} l`);
  if (blx > 0 || bly > 0) {
    cmds.push(`${f(x + blx - KAPPA * blx, y + h, x, y + h - bly + KAPPA * bly, x, y + h - bly)} c`);
  }
  cmds.push(`${f(x, y + tly)} l`);
  if (tlx > 0 || tly > 0) {
    cmds.push(`${f(x, y + tly - KAPPA * tly, x + tlx - KAPPA * tlx, y, x + tlx, y)} c`);
  }
  cmds.push('h');
  return cmds.join(' ');
}

function rounded(x, y, w, h, r, corners = null) {
  if (Array.isArray(corners) && corners.length === 4) return roundedCorners(x, y, w, h, corners);
  const rad = Math.max(0, Math.min(Number(r) || 0, w / 2, h / 2));
  if (rad === 0) {
    const f = (...a) => a.map(n).join(' ');
    return `${f(x, y)} m ${f(x + w, y)} l ${f(x + w, y + h)} l ${f(x, y + h)} l h`;
  }
  return roundedCorners(x, y, w, h, [[rad, rad], [rad, rad], [rad, rad], [rad, rad]]);
}

// --- src/capture/transforms.mjs ---
const IDENTITY_CTM = [1, 0, 0, 1, 0, 0];
const isIdentityLinear = m =>
  Math.abs(m[0] - 1) < 1e-7 && Math.abs(m[1]) < 1e-7 && Math.abs(m[2]) < 1e-7 && Math.abs(m[3] - 1) < 1e-7;

function mulLinear(p, q) {
  return [
    p[0] * q[0] + p[2] * q[1],
    p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3],
    p[1] * q[2] + p[3] * q[3]
  ];
}

function invertCTM(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  const invDet = 1 / det;
  const a = m[3] * invDet;
  const b = -m[1] * invDet;
  const c = -m[2] * invDet;
  const d = m[0] * invDet;
  const e = -(a * m[4] + c * m[5]);
  const f = -(b * m[4] + d * m[5]);
  return [a, b, c, d, e, f];
}

function applyPoint(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function parseCSSTransform(transformStr) {
  if (!transformStr || transformStr === 'none') return { kind: 'none', linear: [1, 0, 0, 1] };
  let m = transformStr.match(/^matrix\(([^)]+)\)$/);
  if (m) {
    const v = m[1].split(',').map(Number);
    if (v.length === 6 && v.every(Number.isFinite)) {
      const det = v[0] * v[3] - v[1] * v[2];
      if (Math.abs(det) < 1e-9) return { kind: 'degenerate' };
      return { kind: '2d', linear: [v[0], v[1], v[2], v[3]] };
    }
  }
  m = transformStr.match(/^matrix3d\(([^)]+)\)$/);
  if (m) {
    const v = m[1].split(',').map(Number);
    if (v.length === 16 && v.every(Number.isFinite)) {
      const is2D =
        Math.abs(v[2]) < 1e-7 &&
        Math.abs(v[3]) < 1e-7 &&
        Math.abs(v[6]) < 1e-7 &&
        Math.abs(v[7]) < 1e-7 &&
        Math.abs(v[8]) < 1e-7 &&
        Math.abs(v[9]) < 1e-7 &&
        Math.abs(v[10] - 1) < 1e-7 &&
        Math.abs(v[11]) < 1e-7 &&
        Math.abs(v[14]) < 1e-7 &&
        Math.abs(v[15] - 1) < 1e-7;
      if (is2D) {
        const det = v[0] * v[5] - v[1] * v[4];
        if (Math.abs(det) < 1e-9) return { kind: 'degenerate' };
        return { kind: '2d', linear: [v[0], v[1], v[4], v[5]] };
      }
      return { kind: '3d' };
    }
  }
  return { kind: 'unsupported' };
}

// --- src/fonts/parse.mjs ---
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

// --- src/fonts/rights.mjs ---
function checkFontRights(input, subset) {
  const b = toUint8(input);
  if (b.byteLength < 12) throw Error('Invalid font binary');
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = d.getUint16(4);
  if (12 + count * 16 > b.byteLength) throw Error('Invalid font table directory');
  for (let j = 0; j < count; j++) {
    const o = 12 + j * 16;
    if (String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]) === 'OS/2') {
      const off = d.getUint32(o + 8);
      const len = d.getUint32(o + 12);
      if (len < 10 || off + 10 > b.byteLength) throw Error('Invalid OS/2 font table');
      const flags = d.getUint16(off + 8);
      // OpenType spec: bits 0-3 define usage permissions; if multiple bits are set (v0-v2), least restrictive wins.
      // Restricted License (0x0002) forbids embedding unless Preview & Print (0x0004) or Editable (0x0008) is also set.
      const perm = flags & 0x000f;
      if (perm === 0x0002) throw Error('Font embedding restricted by fsType (Restricted License)');
      if (flags & 0x0200) throw Error('Font embedding restricted by fsType (Bitmap embedding only)');
      if (subset && (flags & 0x0100)) throw Error('Font forbids subsetting; disable subsetFonts');
    }
  }
}

// --- src/fonts/subset.mjs ---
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

// --- src/fonts/decode.mjs ---
/**
 * Validate raw static TrueType bytes, decode WOFF1 via browser DecompressionStream,
 * or delegate WOFF2 decoding to a caller-supplied async decoder.
 *
 * @param {Uint8Array | ArrayBuffer | ArrayBufferView} input Raw TTF, WOFF1, or WOFF2 bytes.
 * @param {{ woff2Decoder?: (bytes: Uint8Array) => Uint8Array | ArrayBuffer | Promise<Uint8Array | ArrayBuffer> }} [options]
 * @returns {Promise<Uint8Array>} Decoded static TrueType font bytes.
 */
export async function decodeFont(input, { woff2Decoder } = {}) {
  const b = toUint8(input);
  if (b.byteLength < 12 || b.byteLength > MAX_FONT_BYTES) {
    throw Error('Invalid or unsupported font binary length');
  }
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const magic = d.getUint32(0);
  if (magic === 0x774f4632) {
    if (!woff2Decoder) throw Error('WOFF2 requires a decoder');
    const decoded = await woff2Decoder(b);
    // Copy out of potential WASM linear memory view so subsequent WASM calls cannot detach/overwrite font bytes
    const a = new Uint8Array(toUint8(decoded));
    parseTTF(a);
    return a;
  }
  if (magic !== 0x774f4646) {
    parseTTF(b);
    return b;
  }
  if (b.length < 44 || d.getUint32(4) !== 0x00010000 || d.getUint32(8) !== b.length) {
    throw Error('Unsupported or malformed WOFF');
  }
  const count = d.getUint16(12);
  const size = d.getUint32(16);
  if (!count || 44 + count * 20 > b.length || size > MAX_FONT_BYTES || size < 12 + 16 * count) {
    throw Error('Invalid WOFF size');
  }
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  const power = 2 ** Math.floor(Math.log2(count));
  v.setUint32(0, 0x00010000);
  v.setUint16(4, count);
  v.setUint16(6, power * 16);
  v.setUint16(8, Math.log2(power));
  v.setUint16(10, count * 16 - power * 16);
  let pos = 12 + count * 16;
  for (let j = 0; j < count; j++) {
    const o = 44 + j * 20;
    const t = 12 + j * 16;
    const off = d.getUint32(o + 4);
    const cl = d.getUint32(o + 8);
    const ol = d.getUint32(o + 12);
    if (off + cl > b.length || cl > ol || pos + ol > size) throw Error('Invalid WOFF table');
    const data = cl === ol ? b.slice(off, off + cl) : await codec(b.slice(off, off + cl), 'deflate', false, ol);
    if (data.length !== ol) throw Error('Invalid WOFF table length');
    out.set(b.slice(o, o + 4), t);
    v.setUint32(t + 4, d.getUint32(o + 16));
    v.setUint32(t + 8, pos);
    v.setUint32(t + 12, ol);
    out.set(data, pos);
    pos += Math.ceil(ol / 4) * 4;
  }
  if (pos !== size) throw Error('WOFF size mismatch');
  parseTTF(out);
  return out;
}

/**
 * Create a WOFF2 decoder callback from a wawoff2-compatible module or decompress function.
 *
 * @param {Function | { decompress?: Function, default?: Function | { decompress?: Function } }} module
 * @returns {(input: Uint8Array) => Promise<Uint8Array>}
 */
export function createWOFF2Decoder(module) {
  const fn =
    typeof module === 'function'
      ? module
      : typeof module?.decompress === 'function'
        ? module.decompress.bind(module)
        : typeof module?.default === 'function'
          ? module.default
          : typeof module?.default?.decompress === 'function'
            ? module.default.decompress.bind(module.default)
            : null;
  if (!fn) throw Error('Expected WOFF2 decompress function');
  return async input => {
    const data = await fn(toUint8(input));
    const out = new Uint8Array(toUint8(data));
    parseTTF(out);
    return out;
  };
}

// --- src/fonts/resolve.mjs ---
const familyName = x => x.trim().replace(/^['"]|['"]$/g, '').toLowerCase();

function discoverFaces(doc, warn) {
  const faces = [];
  const seen = new Set();
  const win = doc?.defaultView;
  if (!doc || !win) return faces;
  function scan(sheet) {
    if (!sheet || seen.has(sheet)) return;
    seen.add(sheet);
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      warn('Cannot inspect cross-origin stylesheet for fonts');
      return;
    }
    function walk(ruleList) {
      for (const r of ruleList || []) {
        if (r.type === 5) {
          const s = r.style;
          const src = s.getPropertyValue('src');
          const urls = [...src.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)]
            .map(m => {
              try {
                const u = new URL((m[1] ?? m[2] ?? m[3]).trim(), sheet.href || doc.baseURI);
                if (!/^(https?:|data:|blob:)$/i.test(u.protocol)) return null;
                return u.href;
              } catch {
                return null;
              }
            })
            .filter(Boolean);
          const fam = familyName(s.getPropertyValue('font-family'));
          if (fam && urls.length) {
            faces.push({
              family: fam,
              weight: s.getPropertyValue('font-weight') || '400',
              style: s.getPropertyValue('font-style') || 'normal',
              range: s.getPropertyValue('unicode-range'),
              urls
            });
          }
        } else if (r.type === 3) {
          scan(r.styleSheet);
        } else if (r.cssRules) {
          if (r.type === 4 && win.matchMedia && !win.matchMedia(r.conditionText).matches) continue;
          if (r.type === 12 && win.CSS?.supports && !win.CSS.supports(r.conditionText)) continue;
          walk(r.cssRules);
        }
      }
    }
    walk(rules);
  }
  const sheets = [...(doc.styleSheets || []), ...(doc.adoptedStyleSheets || [])];
  for (const sheet of sheets) {
    if (!sheet.disabled && (!sheet.media?.mediaText || !win.matchMedia || win.matchMedia(sheet.media.mediaText).matches)) {
      scan(sheet);
    }
  }
  return faces;
}

function families(value) {
  return (String(value || '').match(/"[^"]*"|'[^']*'|[^,]+/g) || []).map(familyName).filter(Boolean);
}

function rangeCovers(range, cp) {
  if (!range) return true;
  return range.split(',').some(r => {
    const m = r.trim().match(/^u\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?$/i);
    if (!m) return false;
    const lo = parseInt(m[1].replace(/\?/g, '0'), 16);
    const hi = parseInt(m[2] || m[1].replace(/\?/g, 'f'), 16);
    return cp >= lo && cp <= hi;
  });
}

function weightDistance(value, requested) {
  const a = String(value || '400')
    .replace('normal', '400')
    .replace('bold', '700')
    .split(/\s+/)
    .map(Number);
  const w = requested === 'bold' ? 700 : requested === 'normal' ? 400 : Number(requested) || 400;
  if (!Number.isFinite(a[0])) return 1000;
  return Math.max(a[0] - w, w - (a[1] ?? a[0]), 0);
}

/**
 * Resolve text operations in a DocumentIR against explicit fontData, accessible CSS @font-face
 * rules, and named fallback fonts.
 *
 * @param {object} ir Document intermediate representation produced by captureDOM.
 * @param {Document | null} doc Source browser Document (for @font-face discovery).
 * @param {object} [options] Font resolution options (fontData, fetchFont, autoFonts, woff2Decoder, fallbackFonts).
 * @returns {Promise<Record<string, Uint8Array>>} Map of resolved font keys to decoded static TrueType bytes.
 */
export async function resolveFonts(
  ir,
  doc,
  { fontData = {}, fetchFont = globalThis.fetch, autoFonts = true, woff2Decoder, fallbackFonts = [] } = {}
) {
  if (!ir || !Array.isArray(ir.ops)) throw Error('Invalid IR: expected object with ops array');
  const result = {};
  const parsed = new Map();
  const warnings = new Set(ir.warnings || []);
  const warn = x => warnings.add(x);
  const faces = autoFonts && doc ? discoverFaces(doc, warn) : [];
  const cache = new Map();

  const register = (key, data) => {
    const f = parseTTF(data);
    result[key] = data;
    parsed.set(key, f);
    return key;
  };
  for (const [key, value] of Object.entries(fontData || {})) {
    register(key, await decodeFont(value, { woff2Decoder }));
  }

  const coversAll = (key, cps) =>
    parsed.has(key) && cps.every(cp => isIgnorableFormatChar(cp) || parsed.get(key).glyph(cp) > 0);
  const coverageCount = (key, cps) =>
    parsed.has(key) ? cps.filter(cp => isIgnorableFormatChar(cp) || parsed.get(key).glyph(cp) > 0).length : 0;

  async function loadFace(face) {
    if (cache.has(face)) return cache.get(face);
    const key = 'Face' + faces.indexOf(face);
    if (typeof fetchFont === 'function') {
      for (const url of face.urls) {
        try {
          if (!/^(https?:|data:|blob:)/i.test(url)) continue;
          const res = await fetchFont(url);
          if (!res || !res.ok) continue;
          const buf = await res.arrayBuffer();
          if (buf.byteLength > MAX_FONT_BYTES) throw Error('Font exceeds size limit');
          const data = await decodeFont(buf, { woff2Decoder });
          register(key, data);
          cache.set(face, key);
          return key;
        } catch {
          // Try next source URL in @font-face src list
        }
      }
    }
    cache.set(face, null);
    warn('Could not load supported TrueType source for ' + face.family);
    return null;
  }

  const supplied = new Map(Object.keys(fontData || {}).map(k => [familyName(k), k]));
  const selections = new Map();

  for (const o of ir.ops) {
    if (o.type !== 'text') continue;
    const cps = Array.from(o.value, c => c.codePointAt(0));
    if (coversAll(o.font, cps)) continue;

    const cacheKey = JSON.stringify([o.font, o.fontFamily, o.fontWeight, o.fontStyle, o.value]);
    if (selections.has(cacheKey)) {
      const cached = selections.get(cacheKey);
      if (cached) o.font = cached;
      continue;
    }

    let selected = null;
    let bestPartial = null;
    let bestPartialHits = 0;

    const considerPartial = key => {
      if (!key) return;
      const hits = coverageCount(key, cps);
      if (hits > bestPartialHits) {
        bestPartialHits = hits;
        bestPartial = key;
      }
    };

    for (const family of families(o.fontFamily || '')) {
      const direct = supplied.get(family);
      if (direct) {
        if (coversAll(direct, cps)) {
          selected = direct;
          break;
        }
        considerPartial(direct);
      }
      const sortFaces = list =>
        list.sort(
          (a, b) =>
            Number(b.style === o.fontStyle) - Number(a.style === o.fontStyle) ||
            weightDistance(a.weight, o.fontWeight) - weightDistance(b.weight, o.fontWeight) ||
            faces.indexOf(b) - faces.indexOf(a)
        );
      const exactRangeFaces = sortFaces(
        faces.filter(f => f.family === family && cps.every(cp => rangeCovers(f.range, cp)))
      );
      for (const face of exactRangeFaces) {
        const key = await loadFace(face);
        if (key && coversAll(key, cps)) {
          selected = key;
          break;
        }
        considerPartial(key);
      }
      if (selected) break;

      // Also check partial-range faces when run contains a missing glyph (.notdef)
      const anyRangeFaces = sortFaces(
        faces.filter(f => f.family === family && !exactRangeFaces.includes(f) && cps.some(cp => rangeCovers(f.range, cp)))
      );
      for (const face of anyRangeFaces) {
        const key = await loadFace(face);
        considerPartial(key);
      }
    }

    if (!selected) {
      for (const name of fallbackFonts || []) {
        const key = supplied.get(familyName(name));
        if (key && coversAll(key, cps)) {
          selected = key;
          break;
        }
        considerPartial(key);
      }
    }

    if (!selected && bestPartial && bestPartialHits > 0) {
      selected = bestPartial;
      warn('No single embedded font covers all characters in run: ' + o.value.slice(0, 40));
    }

    selections.set(cacheKey, selected);
    if (selected) o.font = selected;
    else if (parsed.has(o.font) || cps.some(cp => cp > 255)) {
      warn('No embedded font covers text: ' + o.value.slice(0, 40));
    }
  }
  ir.warnings = [...warnings];
  return result;
}

function embeddedFont(w, key, input, values, warn, subset, shaped = []) {
  const chars = [...new Set(values.flatMap(v => Array.from(v)))];
  const uniqueGlyphs = [...new Set(shaped)];
  if (chars.length + uniqueGlyphs.length > 65534) throw Error('Too many font characters');
  const f = parseTTF(subset ? subsetTrueType(input, chars, uniqueGlyphs) : input);
  const codes = new Map();
  const glyphCodes = new Map();
  const gids = new Uint8Array((chars.length + uniqueGlyphs.length + 1) * 2);
  const widths = [];
  const pairs = [];

  chars.forEach((ch, j) => {
    const cp = ch.codePointAt(0);
    let g = f.glyph(cp);
    const cid = j + 1;
    if ((!g || g >= f.num) && !isIgnorableFormatChar(cp)) {
      warn(`Font ${key} missing U+${cp.toString(16)}`);
      g = 0;
    }
    codes.set(ch, cid);
    gids[cid * 2] = g >> 8;
    gids[cid * 2 + 1] = g & 255;
    widths.push(f.width(g));
    pairs.push(`<${h4(cid)}> <${Array.from({ length: ch.length }, (_, k) => h4(ch.charCodeAt(k))).join('')}>`);
  });

  uniqueGlyphs.forEach((g, j) => {
    if (g === 0) warn(`Font ${key} shaped missing glyph (.notdef)`);
    const cid = chars.length + j + 1;
    glyphCodes.set(g, cid);
    gids[cid * 2] = g >> 8;
    gids[cid * 2 + 1] = g & 255;
    widths.push(f.width(g));
    pairs.push(`<${h4(cid)}> <FFFD>`);
  });

  const safeSuffix = key.replace(/[^A-Za-z0-9]/g, '') || 'Font';
  const name = (subset ? 'DOMPDF+' : 'DOMPDF') + safeSuffix;
  const file = w.stream(f.b, `/Length1 ${f.b.length}`);
  const desc = w.add(
    `<< /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [${f.bbox.join(' ')}] /ItalicAngle 0 /Ascent ${f.asc} /Descent ${f.desc} /CapHeight ${f.asc} /StemV 80 /FontFile2 ${file} 0 R >>`
  );
  const map = w.stream(gids);
  const cid = w.add(
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /CIDToGIDMap ${map} 0 R /DW ${f.width(0)} ${widths.length ? `/W [1 [${widths.join(' ')}]]` : ''} >>`
  );
  let cmap =
    '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /DOMPDFUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
  for (let j = 0; j < pairs.length; j += 100) {
    const a = pairs.slice(j, j + 100);
    cmap += `${a.length} beginbfchar\n${a.join('\n')}\nendbfchar\n`;
  }
  cmap += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  const uni = w.stream(ascii(cmap));
  return {
    id: w.add(
      `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${uni} 0 R >>`
    ),
    encode: v => Array.from(v, ch => h4(codes.get(ch) || 0)).join(''),
    encodeGlyph: g => h4(glyphCodes.get(g) || 0)
  };
}

// --- src/paint/gradients.mjs ---
function gradient(s, r) {
  if (!s || s === 'none') return null;
  if (s.startsWith('radial-gradient(')) return radialGradient(s, r);
  const m = s.match(/^linear-gradient\((.*)\)$/);
  if (!m) return null;
  const parts = m[1].split(/,(?![^()]*\))/).map(x => x.trim());
  let angle = 180;
  if (/deg$/.test(parts[0])) angle = parseFloat(parts.shift());
  else if (/rad$/.test(parts[0])) angle = (parseFloat(parts.shift()) * 180) / Math.PI;
  else if (/turn$/.test(parts[0])) angle = parseFloat(parts.shift()) * 360;
  else if (parts[0].startsWith('to ')) {
    const a = parts.shift();
    angle = {
      'to top': 0,
      'to right': 90,
      'to bottom': 180,
      'to left': 270,
      'to top right': 45,
      'to right top': 45,
      'to bottom right': 135,
      'to right bottom': 135,
      'to bottom left': 225,
      'to left bottom': 225,
      'to top left': 315,
      'to left top': 315
    }[a];
    if (angle === undefined) return null;
  }
  if (!Number.isFinite(angle) || parts.length < 2) return null;
  const stops = parts.map((p, j) => {
    const sm = p.match(/^(rgba?\([^)]*\))(?:\s+([\d.]+)%)?$/);
    return sm ? { c: color(sm[1]), t: sm[2] === undefined ? j / (parts.length - 1) : Number(sm[2]) / 100 } : null;
  });
  if (stops.some(x => !x || x.c[3] !== 1) || stops.some((x, j) => j && x.t <= stops[j - 1].t) || stops[0].t !== 0 || stops.at(-1).t !== 1) {
    return null;
  }
  const a = (angle * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const len = (Math.abs(dx) * r.w + Math.abs(dy) * r.h) / 2;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  return { stops, coords: [cx - dx * len, cy - dy * len, cx + dx * len, cy + dy * len] };
}

function radialGradient(s, r) {
  const m = s.match(/^radial-gradient\((.*)\)$/);
  if (!m) return null;
  const parts = m[1].split(/,(?![^()]*\))/).map(x => x.trim());
  const spec = parts.shift();
  const q = spec.match(/^circle(?: (closest-side|farthest-side|closest-corner|farthest-corner|[\d.]+px))?(?: at ([\d.]+)% ([\d.]+)%)?$/);
  if (!q || parts.length < 2) return null;
  const x = r.x + r.w * (q[2] === undefined ? 0.5 : +q[2] / 100);
  const y = r.y + r.h * (q[3] === undefined ? 0.5 : +q[3] / 100);
  const dx = [x - r.x, r.x + r.w - x];
  const dy = [y - r.y, r.y + r.h - y];
  const mode = q[1] || 'farthest-corner';
  const radius = mode.endsWith('px')
    ? parseFloat(mode)
    : mode === 'closest-side'
      ? Math.min(...dx, ...dy)
      : mode === 'farthest-side'
        ? Math.max(...dx, ...dy)
        : Math.hypot(
            mode === 'closest-corner' ? Math.min(...dx) : Math.max(...dx),
            mode === 'closest-corner' ? Math.min(...dy) : Math.max(...dy)
          );
  const stops = parts.map((p, j) => {
    const sm = p.match(/^(rgba?\([^)]*\))(?:\s+([\d.]+)%)?$/);
    return sm ? { c: color(sm[1]), t: sm[2] === undefined ? j / (parts.length - 1) : +sm[2] / 100 } : null;
  });
  if (!radius || stops.some((x, j) => !x || x.c[3] !== 1 || (j && x.t <= stops[j - 1]?.t)) || stops[0].t !== 0 || stops.at(-1).t !== 1) {
    return null;
  }
  return { kind: 3, stops, coords: [x, y, 0, x, y, radius] };
}

function shading(w, o) {
  const st = o.stops;
  const fs = st.slice(1).map((v, j) =>
    w.add(`<< /FunctionType 2 /Domain [0 1] /C0 [${rgb(st[j].c)}] /C1 [${rgb(v.c)}] /N 1 >>`)
  );
  const fn =
    fs.length === 1
      ? fs[0]
      : w.add(
          `<< /FunctionType 3 /Domain [0 1] /Functions [${fs.map(x => x + ' 0 R').join(' ')}] /Bounds [${st.slice(1, -1).map(x => n(x.t)).join(' ')}] /Encode [${fs.map(() => '0 1').join(' ')}] >>`
        );
  return w.add(
    `<< /ShadingType ${o.kind || 2} /ColorSpace /DeviceRGB /Coords [${o.coords.map(n).join(' ')}] /Function ${fn} 0 R /Extend [true true] >>`
  );
}

// --- src/paint/clips.mjs ---
function cssClip(s, r) {
  const v = s.trim();
  const f = (...a) => a.map(n).join(' ');
  const unit = (tok, base) =>
    /^[-+]?\d*\.?\d+%$/.test(tok)
      ? (parseFloat(tok) * base) / 100
      : /^[-+]?\d*\.?\d+px$|^0$/.test(tok)
        ? parseFloat(tok)
        : NaN;

  let m = v.match(/^polygon\((.*)\)$/);
  if (m) {
    const pts = m[1].split(',').map(x => x.trim());
    const evenodd = pts[0] === 'evenodd';
    if (evenodd || pts[0] === 'nonzero') pts.shift();
    const a = pts.map(p => p.split(/\s+/).map((tok, idx) => unit(tok, idx ? r.h : r.w)));
    if (a.length < 3 || a.some(p => p.length !== 2 || p.some(x => !Number.isFinite(x)))) return null;
    return { ...r, path: a.map((p, idx) => f(r.x + p[0], r.y + p[1]) + (idx ? ' l' : ' m')).join(' ') + ' h', evenodd };
  }

  m = v.match(/^circle\((?:([^a]+?)\s*)?(?:at\s+([^ ]+)\s+([^ )]+))?\)$/);
  if (m) {
    const refDiag = Math.hypot(r.w, r.h) / Math.SQRT2;
    const radTok = (m[1] || '50%').trim();
    const rad =
      radTok === 'closest-side'
        ? Math.min(r.w, r.h) / 2
        : radTok === 'farthest-side'
          ? Math.max(r.w, r.h) / 2
          : unit(radTok, refDiag);
    const cx = r.x + (m[2] ? unit(m[2], r.w) : r.w / 2);
    const cy = r.y + (m[3] ? unit(m[3], r.h) : r.h / 2);
    if (![rad, cx, cy].every(Number.isFinite) || rad < 0) return null;
    return { ...r, path: rounded(cx - rad, cy - rad, 2 * rad, 2 * rad, rad) };
  }

  m = v.match(/^ellipse\((?:([^a]+?)\s*)?(?:at\s+([^ ]+)\s+([^ )]+))?\)$/);
  if (m) {
    const radiiToks = (m[1] || '50% 50%').trim().split(/\s+/);
    const rx = radiiToks[0] === 'closest-side' ? r.w / 2 : unit(radiiToks[0], r.w);
    const ry = (radiiToks[1] ?? radiiToks[0]) === 'closest-side' ? r.h / 2 : unit(radiiToks[1] ?? radiiToks[0], r.h);
    const cx = r.x + (m[2] ? unit(m[2], r.w) : r.w / 2);
    const cy = r.y + (m[3] ? unit(m[3], r.h) : r.h / 2);
    if (![rx, ry, cx, cy].every(Number.isFinite) || rx < 0 || ry < 0) return null;
    const path = `${f(cx + rx, cy)} m ${f(cx + rx, cy + KAPPA * ry, cx + KAPPA * rx, cy + ry, cx, cy + ry)} c ${f(cx - KAPPA * rx, cy + ry, cx - rx, cy + KAPPA * ry, cx - rx, cy)} c ${f(cx - rx, cy - KAPPA * ry, cx - KAPPA * rx, cy - ry, cx, cy - ry)} c ${f(cx + KAPPA * rx, cy - ry, cx + rx, cy - KAPPA * ry, cx + rx, cy)} c h`;
    return { ...r, path };
  }

  m = v.match(/^inset\((.+)\)$/);
  if (m) {
    const [boxPart, roundPart] = m[1].split(/\s+round\s+/i);
    const vals = boxPart.trim().split(/\s+/);
    if (vals.length < 1 || vals.length > 4) return null;
    const top = unit(vals[0], r.h);
    const right = unit(vals[1] ?? vals[0], r.w);
    const bottom = unit(vals[2] ?? vals[0], r.h);
    const left = unit(vals[3] ?? vals[1] ?? vals[0], r.w);
    if (![top, right, bottom, left].every(Number.isFinite)) return null;
    const ix = r.x + left;
    const iy = r.y + top;
    const iw = Math.max(0, r.w - left - right);
    const ih = Math.max(0, r.h - top - bottom);
    let rad = 0;
    if (roundPart) {
      const rt = roundPart.trim().split(/\s+/)[0];
      rad = unit(rt, Math.min(iw, ih));
      if (!Number.isFinite(rad)) return null;
    }
    return { x: ix, y: iy, w: iw, h: ih, path: rounded(ix, iy, iw, ih, rad) };
  }

  return null;
}

// --- src/layout/pagination.mjs ---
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

// --- src/capture/svg.mjs ---
function svgCapture(el, origin, win, add, clips, opacity, warn) {
  const root = rect(el.getBoundingClientRect(), origin);
  for (const node of el.querySelectorAll('*')) {
    const tag = node.localName;
    if (['defs', 'title', 'desc', 'g', 'metadata', 'style'].includes(tag)) continue;
    if (node.closest('defs')) continue;
    const st = win.getComputedStyle(node);
    if (st.display === 'none' || st.visibility === 'hidden') continue;
    const a = k => Number(node.getAttribute(k) || 0);
    const f = (...v) => v.map(n).join(' ');
    let path = '';
    if (tag === 'rect') {
      const x = a('x');
      const y = a('y');
      const w = a('width');
      const h = a('height');
      const hasRx = node.hasAttribute('rx');
      const hasRy = node.hasAttribute('ry');
      const rx = hasRx ? a('rx') : hasRy ? a('ry') : 0;
      const ry = hasRy ? a('ry') : rx;
      path = roundedCorners(x, y, w, h, [[rx, ry], [rx, ry], [rx, ry], [rx, ry]]);
    } else if (tag === 'circle' || tag === 'ellipse') {
      const x = a('cx');
      const y = a('cy');
      const rx = tag === 'circle' ? a('r') : a('rx');
      const ry = tag === 'circle' ? a('r') : a('ry');
      path = `${f(x + rx, y)} m ${f(x + rx, y + KAPPA * ry, x + KAPPA * rx, y + ry, x, y + ry)} c ${f(x - KAPPA * rx, y + ry, x - rx, y + KAPPA * ry, x - rx, y)} c ${f(x - rx, y - KAPPA * ry, x - KAPPA * rx, y - ry, x, y - ry)} c ${f(x + KAPPA * rx, y - ry, x + rx, y - KAPPA * ry, x + rx, y)} c h`;
    } else if (tag === 'line') {
      path = `${f(a('x1'), a('y1'))} m ${f(a('x2'), a('y2'))} l`;
    } else if (tag === 'polygon' || tag === 'polyline') {
      const ptList = node.points;
      const len = ptList ? ptList.numberOfItems ?? ptList.length ?? 0 : 0;
      const pts = Array.from({ length: len }, (_, idx) => (ptList.getItem ? ptList.getItem(idx) : ptList[idx]));
      if (pts.length >= 2) {
        path = pts.map((p, j) => `${f(p.x, p.y)} ${j ? 'l' : 'm'}`).join(' ') + (tag === 'polygon' ? ' h' : '');
      }
    } else if (tag === 'path') {
      const tokens =
        (node.getAttribute('d') || '').match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi) || [];
      if (tokens.length > 100000) {
        warn('SVG path exceeds complexity limit');
        continue;
      }
      let j = 0;
      let op = '';
      let x = 0;
      let y = 0;
      let sx = 0;
      let sy = 0;
      let prevC2x = 0;
      let prevC2y = 0;
      let prevOp = '';
      while (j < tokens.length) {
        if (/^[a-z]$/i.test(tokens[j])) op = tokens[j++];
        const upper = op.toUpperCase();
        const rel = op !== upper;
        const k = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 }[upper];
        if (k === undefined || j + k > tokens.length) {
          path = '';
          break;
        }
        const v = tokens.slice(j, j + k).map(Number);
        if (v.some(z => !Number.isFinite(z))) {
          path = '';
          break;
        }
        j += k;
        const X = z => z + (rel ? x : 0);
        const Y = z => z + (rel ? y : 0);
        if (upper === 'Z') {
          path += ' h ';
          x = sx;
          y = sy;
          op = '';
          prevOp = 'Z';
          continue;
        }
        if (upper === 'M' || upper === 'L') {
          x = X(v[0]);
          y = Y(v[1]);
          path += ` ${f(x, y)} ${upper === 'M' ? 'm' : 'l'}`;
          if (upper === 'M') {
            sx = x;
            sy = y;
            op = rel ? 'l' : 'L';
          }
        } else if (upper === 'H') {
          x = X(v[0]);
          path += ` ${f(x, y)} l`;
        } else if (upper === 'V') {
          y = Y(v[0]);
          path += ` ${f(x, y)} l`;
        } else if (upper === 'C') {
          const z = [X(v[0]), Y(v[1]), X(v[2]), Y(v[3]), X(v[4]), Y(v[5])];
          path += ` ${f(...z)} c`;
          prevC2x = z[2];
          prevC2y = z[3];
          x = z[4];
          y = z[5];
        } else if (upper === 'S') {
          const c1x = prevOp === 'C' || prevOp === 'S' ? 2 * x - prevC2x : x;
          const c1y = prevOp === 'C' || prevOp === 'S' ? 2 * y - prevC2y : y;
          const c2x = X(v[0]);
          const c2y = Y(v[1]);
          const ex = X(v[2]);
          const ey = Y(v[3]);
          path += ` ${f(c1x, c1y, c2x, c2y, ex, ey)} c`;
          prevC2x = c2x;
          prevC2y = c2y;
          x = ex;
          y = ey;
        } else if (upper === 'Q') {
          const qx = X(v[0]);
          const qy = Y(v[1]);
          const ex = X(v[2]);
          const ey = Y(v[3]);
          path += ` ${f(x + (2 * (qx - x)) / 3, y + (2 * (qy - y)) / 3, ex + (2 * (qx - ex)) / 3, ey + (2 * (qy - ey)) / 3, ex, ey)} c`;
          prevC2x = qx;
          prevC2y = qy;
          x = ex;
          y = ey;
        } else if (upper === 'T') {
          const qx = prevOp === 'Q' || prevOp === 'T' ? 2 * x - prevC2x : x;
          const qy = prevOp === 'Q' || prevOp === 'T' ? 2 * y - prevC2y : y;
          const ex = X(v[0]);
          const ey = Y(v[1]);
          path += ` ${f(x + (2 * (qx - x)) / 3, y + (2 * (qy - y)) / 3, ex + (2 * (qx - ex)) / 3, ey + (2 * (qy - ey)) / 3, ex, ey)} c`;
          prevC2x = qx;
          prevC2y = qy;
          x = ex;
          y = ey;
        }
        prevOp = upper;
      }
    }
    if (!path) {
      warn(`Unsupported SVG geometry: ${tag}`);
      continue;
    }
    const t = node.getScreenCTM?.();
    if (!t) continue;
    const fill = color(st.fill);
    const stroke = color(st.stroke);
    if (
      st.fill.startsWith('url') ||
      st.stroke.startsWith('url') ||
      st.clipPath !== 'none' ||
      st.mask !== 'none' ||
      st.filter !== 'none'
    ) {
      warn('SVG paint server, clip, mask, filter or dash omitted');
    }
    const dash =
      st.strokeDasharray === 'none'
        ? []
        : st.strokeDasharray
            .split(/[,\s]+/)
            .filter(Boolean)
            .map(v => (/^[-\d.]+(?:px)?$/.test(v) ? px(v) : NaN));
    if (dash.some(v => !Number.isFinite(v) || v < 0)) warn('Unsupported SVG dash units');
    let alpha = opacity;
    for (let p = node; p && p !== el; p = p.parentElement) alpha *= Number(win.getComputedStyle(p).opacity);
    const nodeBox = rect(node.getBoundingClientRect(), origin);
    const box = nodeBox.w > 0 || nodeBox.h > 0 ? nodeBox : root;
    add(
      'path',
      box,
      {
        path: path.trim(),
        matrix: [t.a, t.b, t.c, t.d, t.e - origin.left, t.f - origin.top],
        fill,
        stroke,
        strokeWidth: px(st.strokeWidth),
        dash: dash.every(v => Number.isFinite(v) && v >= 0) && dash.some(v => v > 0) ? dash : [],
        dashOffset: px(st.strokeDashoffset),
        lineCap: { butt: 0, round: 1, square: 2 }[st.strokeLinecap] || 0,
        lineJoin: { miter: 0, round: 1, bevel: 2 }[st.strokeLinejoin] || 0,
        fillOpacity: Number.isFinite(Number(st.fillOpacity)) ? Number(st.fillOpacity) : 1,
        strokeOpacity: Number.isFinite(Number(st.strokeOpacity)) ? Number(st.strokeOpacity) : 1,
        evenodd: st.fillRule === 'evenodd',
        opacity: alpha
      },
      clips
    );
  }
}

// --- src/capture/semantic.mjs ---
function toRoman(num) {
  if (num <= 0 || num >= 4000) return String(num);
  const table = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
  ];
  let out = '';
  let v = num;
  for (const [val, sym] of table) {
    while (v >= val) {
      out += sym;
      v -= val;
    }
  }
  return out;
}

function toAlpha(num) {
  if (num <= 0) return String(num);
  let out = '';
  let v = num;
  while (v > 0) {
    v--;
    out = String.fromCharCode(97 + (v % 26)) + out;
    v = Math.floor(v / 26);
  }
  return out;
}

function computeListIndex(li, win) {
  if (li.hasAttribute('value')) {
    const explicit = parseInt(li.getAttribute('value'), 10);
    if (Number.isFinite(explicit)) return explicit;
  }
  const parent = li.parentElement;
  if (!parent) return 1;
  const reversed = parent.hasAttribute('reversed');
  const siblings = Array.from(parent.children).filter(
    c => c.tagName === 'LI' && win.getComputedStyle(c).display !== 'none'
  );
  const startAttr = parent.hasAttribute('start') ? parseInt(parent.getAttribute('start'), 10) : NaN;
  let current = Number.isFinite(startAttr) ? startAttr : reversed ? siblings.length : 1;
  for (const sib of siblings) {
    if (sib.hasAttribute('value')) {
      const v = parseInt(sib.getAttribute('value'), 10);
      if (Number.isFinite(v)) current = v;
    }
    if (sib === li) return current;
    current += reversed ? -1 : 1;
  }
  return 1;
}

function resolveListMarker(el, st, win) {
  if (st.display !== 'list-item') return null;
  const type = st.listStyleType || 'none';
  if (type === 'none') return null;
  if (st.listStyleImage && st.listStyleImage !== 'none') return { unsupportedImage: true };
  if (type === 'disc') return { kind: 'disc', text: '•' };
  if (type === 'circle') return { kind: 'circle', text: '◦' };
  if (type === 'square') return { kind: 'square', text: '▪' };
  const idx = computeListIndex(el, win);
  if (type === 'decimal') return { kind: 'text', text: `${idx}.` };
  if (type === 'decimal-leading-zero') return { kind: 'text', text: `${String(idx).padStart(2, '0')}.` };
  if (type === 'lower-alpha' || type === 'lower-latin') return { kind: 'text', text: `${toAlpha(idx)}.` };
  if (type === 'upper-alpha' || type === 'upper-latin') return { kind: 'text', text: `${toAlpha(idx).toUpperCase()}.` };
  if (type === 'lower-roman') return { kind: 'text', text: `${toRoman(idx).toLowerCase()}.` };
  if (type === 'upper-roman') return { kind: 'text', text: `${toRoman(idx)}.` };
  return { kind: 'disc', text: '•' };
}

const VALID_STRUCT_ROLES = new Set([
  'Document', 'Part', 'Art', 'Sect', 'Div', 'BlockQuote', 'Caption',
  'H', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P',
  'L', 'LI', 'Lbl', 'LBody',
  'Table', 'THead', 'TBody', 'TFoot', 'TR', 'TH', 'TD',
  'Span', 'Quote', 'Note', 'Reference', 'Code', 'Link', 'Figure', 'Formula'
]);

const ARIA_ROLE_MAP = {
  article: 'Art',
  region: 'Sect',
  main: 'Sect',
  navigation: 'Sect',
  complementary: 'Sect',
  banner: 'Div',
  contentinfo: 'Div',
  group: 'Div',
  list: 'L',
  listitem: 'LI',
  table: 'Table',
  grid: 'Table',
  rowgroup: 'TBody',
  row: 'TR',
  columnheader: 'TH',
  rowheader: 'TH',
  cell: 'TD',
  gridcell: 'TD',
  img: 'Figure',
  figure: 'Figure',
  blockquote: 'BlockQuote',
  code: 'Code',
  link: 'Link',
  paragraph: 'P'
};

// DOM-order semantic capture with list Lbl/LBody, <figure>, ARIA roles, and table Headers/ID mapping.
function semanticCapture(root) {
  const nodes = [];
  const map = new WeakMap();
  const lblMap = new WeakMap();
  const issues = [];
  const doc = root.ownerDocument;
  const win = doc.defaultView;

  const create = (role, parent, extra = {}) => {
    const id = nodes.length;
    nodes.push({ id, role, parent, kids: [], ...extra });
    if (parent !== null) nodes[parent].kids.push(id);
    return id;
  };

  const documentId = create('Document', null);
  const lang = root.closest('[lang]')?.lang || doc.documentElement.lang || '';
  if (!lang) issues.push('Document language missing');

  const tagRoles = {
    ARTICLE: 'Art', SECTION: 'Sect', MAIN: 'Sect', NAV: 'Sect', ASIDE: 'Sect',
    HEADER: 'Div', FOOTER: 'Div',
    H1: 'H1', H2: 'H2', H3: 'H3', H4: 'H4', H5: 'H5', H6: 'H6',
    P: 'P', UL: 'L', OL: 'L', LI: 'LI',
    TABLE: 'Table', THEAD: 'THead', TBODY: 'TBody', TFOOT: 'TFoot', TR: 'TR', TH: 'TH', TD: 'TD', CAPTION: 'Caption',
    BLOCKQUOTE: 'BlockQuote', FIGURE: 'Figure', FIGCAPTION: 'Caption',
    A: 'Link', IMG: 'Figure', CODE: 'Code',
    SPAN: 'Span', STRONG: 'Span', EM: 'Span', B: 'Span', I: 'Span', S: 'Span', DEL: 'Span', MARK: 'Span'
  };

  function walk(el, parent, hidden = false, depth = 0) {
    if (depth > MAX_DOM_DEPTH) throw Error('DOM nesting exceeds maximum supported depth');
    if (el.nodeType === 3) {
      if (el.data.trim() || (el.data.includes(' ') && el.parentElement && win.getComputedStyle(el.parentElement).display.startsWith('inline'))) {
        map.set(el, hidden ? null : create('Span', parent));
      } else {
        map.set(el, hidden ? null : parent);
      }
      return;
    }
    if (el.nodeType !== 1) return;
    const st = win.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' || Number(st.opacity) === 0) return;

    hidden = hidden || el.getAttribute('aria-hidden') === 'true';
    const tag = el.tagName.toUpperCase();
    const aria = el.getAttribute('role')?.trim().toLowerCase();
    const decorative = (tag === 'IMG' && el.getAttribute('alt') === '') || aria === 'presentation' || aria === 'none';

    if (hidden || (tag === 'IMG' && el.getAttribute('alt') === '')) {
      map.set(el, null);
      for (const child of el.childNodes) walk(child, parent, true, depth + 1);
      return;
    }

    let role = tagRoles[tag] || (tag === 'SVG' ? 'Figure' : st.display.startsWith('inline') ? 'Span' : 'Div');
    if (aria) {
      if (aria === 'presentation' || aria === 'none') {
        role = 'Div';
      } else if (aria === 'heading') {
        const lvl = Math.min(6, Math.max(1, parseInt(el.getAttribute('aria-level') || '2', 10) || 2));
        role = 'H' + lvl;
      } else if (ARIA_ROLE_MAP[aria]) {
        role = ARIA_ROLE_MAP[aria];
      } else {
        issues.push('ARIA role not mapped: ' + aria);
      }
    }

    // Avoid nested /Figure inside /Figure when <figure> wraps an <svg> or <img> alongside <figcaption>
    if ((tag === 'SVG' || tag === 'IMG') && nodes[parent]?.role === 'Figure') {
      const alt = el.getAttribute('alt') ?? el.getAttribute('aria-label') ?? el.querySelector?.('title')?.textContent;
      if (alt && !nodes[parent].alt) nodes[parent].alt = alt;
      map.set(el, parent);
      return;
    }

    const extra = {};
    if (el.hasAttribute('lang') && el.lang) extra.lang = el.lang;
    if (role === 'Figure') {
      const figCaption = tag === 'FIGURE' ? el.querySelector('figcaption')?.textContent?.trim() : null;
      const childGraphicAlt = tag === 'FIGURE'
        ? (el.querySelector('[alt]')?.getAttribute('alt') || el.querySelector('[aria-label]')?.getAttribute('aria-label') || el.querySelector('svg title')?.textContent)
        : null;
      const alt = el.getAttribute('alt') ?? el.getAttribute('aria-label') ?? el.querySelector?.('title')?.textContent ?? childGraphicAlt ?? figCaption;
      if (alt) extra.alt = alt;
      else issues.push('Figure missing alternative text');
    }

    if (role === 'TH') {
      const scope = (el.getAttribute('scope') || '').toLowerCase();
      if (scope === 'row' || scope === 'rowgroup' || aria === 'rowheader') extra.scope = 'Row';
      else if (scope === 'col' || scope === 'colgroup' || aria === 'columnheader') extra.scope = 'Column';
      else if (scope === 'both') extra.scope = 'Both';
      else issues.push('Table header scope not explicit');
      if (el.id) extra.elemId = el.id;
    }
    if (role === 'TH' || role === 'TD') {
      extra.rowSpan = el.rowSpan || 1;
      extra.colSpan = el.colSpan || 1;
      if (el.hasAttribute('headers')) {
        const hdrs = el.getAttribute('headers').trim().split(/\s+/).filter(Boolean);
        if (hdrs.length) extra.headers = hdrs;
      }
    }

    const id = create(role, parent, extra);
    map.set(el, id);
    let target = id;
    if (role === 'LI') {
      const marker = resolveListMarker(el, st, win);
      if (marker?.unsupportedImage) {
        issues.push('Custom list-style-image marker not captured as Lbl');
      } else if (marker) {
        const lblId = create('Lbl', id);
        lblMap.set(el, lblId);
      }
      target = create('LBody', id);
    }
    if (tag === 'IMG' || tag === 'SVG') return;
    for (const child of el.childNodes) walk(child, target, hidden, depth + 1);
  }

  walk(root, documentId, false, 0);
  return { nodes, map, lblMap, lang, issues };
}

// --- src/capture/dom.mjs ---
const RTL_CHAR_RE = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;
const LETTER_RE = /\p{L}|\p{M}/u;

function charScriptBucket(cp) {
  if ((cp >= 0x0590 && cp <= 0x08ff) || (cp >= 0xfb1d && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfeff)) return 'arab_hebr';
  if (cp >= 0x0900 && cp <= 0x097f) return 'deva';
  if (cp >= 0x0980 && cp <= 0x0dff) return 'indic';
  if (cp >= 0x0e00 && cp <= 0x0fff) return 'thai';
  if (cp >= 0x0370 && cp <= 0x03ff) return 'grek';
  if (cp >= 0x0400 && cp <= 0x052f) return 'cyrl';
  if (cp >= 0x3040 && cp <= 0x9fff) return 'cjk';
  if (cp <= 0x024f || (cp >= 0x1e00 && cp <= 0x1eff)) return 'latn';
  return 'other';
}

function segmentLineForShaping(items, baseDir, language) {
  if (!items.length) return [];
  const meta = items.map(o => {
    const cp = o.value.codePointAt(0);
    const isRTL = RTL_CHAR_RE.test(o.value);
    const isLetter = LETTER_RE.test(o.value);
    const strong = isRTL ? 'rtl' : isLetter ? 'ltr' : null;
    const script = isLetter ? charScriptBucket(cp) : null;
    return { o, strong, script };
  });

  // Fast path: if all strong characters share the same direction AND script, keep as single run!
  const strongDirs = new Set(meta.map(m => m.strong).filter(Boolean));
  const strongScripts = new Set(meta.map(m => m.script).filter(Boolean));
  if (strongDirs.size <= 1 && strongScripts.size <= 1) {
    const singleDir = strongDirs.size === 1 ? [...strongDirs][0] : baseDir === 'rtl' ? 'rtl' : 'ltr';
    // Check if neutral digits at end of RTL inside LTR container jumped visually rightward:
    if (singleDir === baseDir || strongDirs.size === 0 || meta.every(m => m.strong || /^\s+$/.test(m.o.value))) {
      const first = items[0];
      const lx = Math.min(...items.map(g => g.lx ?? g.x));
      const lRight = Math.max(...items.map(g => (g.lx ?? g.x) + (g.lw ?? g.w)));
      const x = Math.min(...items.map(g => g.x));
      const right = Math.max(...items.map(g => g.x + g.w));
      const y = Math.min(...items.map(g => g.y));
      const bot = Math.max(...items.map(g => g.y + g.h));
      return [{
        ...first,
        x, y, w: right - x, h: bot - y,
        ...(first.ctm ? { lx, lw: lRight - lx } : {}),
        value: items.map(g => g.value).join(''),
        direction: singleDir,
        language,
        shapeRun: true
      }];
    }
  }

  // Multi-direction / multi-script segmentation using UAX #9 strong neighbor rules
  const resolved = meta.map((m, idx) => {
    if (m.strong) return { dir: m.strong, script: m.script };
    let prev = null;
    for (let k = idx - 1; k >= 0; k--) {
      if (meta[k].strong) { prev = meta[k]; break; }
    }
    let next = null;
    for (let k = idx + 1; k < meta.length; k++) {
      if (meta[k].strong) { next = meta[k]; break; }
    }
    if (prev && next && prev.strong === next.strong && prev.script === next.script) {
      return { dir: prev.strong, script: prev.script };
    }
    const fallbackDir = baseDir === 'rtl' ? 'rtl' : 'ltr';
    if (prev && prev.strong === fallbackDir) return { dir: fallbackDir, script: prev.script };
    if (next && next.strong === fallbackDir) return { dir: fallbackDir, script: next.script };
    return { dir: prev?.strong || next?.strong || fallbackDir, script: prev?.script || next?.script || 'latn' };
  });

  const segments = [];
  let cur = [items[0]];
  let curDir = resolved[0].dir;
  let curScript = resolved[0].script;
  for (let idx = 1; idx < items.length; idx++) {
    if (resolved[idx].dir !== curDir || resolved[idx].script !== curScript) {
      segments.push({ group: cur, dir: curDir });
      cur = [items[idx]];
      curDir = resolved[idx].dir;
      curScript = resolved[idx].script;
    } else {
      cur.push(items[idx]);
    }
  }
  segments.push({ group: cur, dir: curDir });

  return segments.map(({ group, dir }) => {
    const first = group[0];
    const lx = Math.min(...group.map(g => g.lx ?? g.x));
    const lRight = Math.max(...group.map(g => (g.lx ?? g.x) + (g.lw ?? g.w)));
    const x = Math.min(...group.map(g => g.x));
    const right = Math.max(...group.map(g => g.x + g.w));
    const y = Math.min(...group.map(g => g.y));
    const bot = Math.max(...group.map(g => g.y + g.h));
    return {
      ...first,
      x, y, w: right - x, h: bot - y,
      ...(first.ctm ? { lx, lw: lRight - lx } : {}),
      value: group.map(g => g.value).join(''),
      direction: dir,
      language,
      shapeRun: true
    };
  });
}

/**
 * Traverse a rendered browser DOM element in layered CSS paint order and capture an
 * intermediate representation (DocumentIR) of vector fills, paths, gradients, text, images,
 * links, clipping regions, transforms, transparency groups, and optional semantic tags.
 *
 * @param {Element} root Rendered DOM element attached to a Window document.
 * @param {{ strict?: boolean, shapeRuns?: boolean, tagged?: boolean, maxOperations?: number }} [options]
 * @returns {Promise<object>} Captured DocumentIR.
 */
export async function captureDOM(
  root,
  { strict = false, shapeRuns = false, tagged = false, maxOperations = MAX_DEFAULT_OPS } = {}
) {
  if (!root || root.nodeType !== 1 || !root.ownerDocument?.defaultView) {
    throw Error('source must be a rendered DOM element attached to a document window');
  }
  await root.ownerDocument.fonts?.ready;
  const win = root.ownerDocument.defaultView;
  const origin = root.getBoundingClientRect();
  const rootOps = [];
  const keepTogether = [];
  const warnings = new Set();
  const warn = s => warnings.add(s);
  const canvas = root.ownerDocument.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const metricsCache = new Map();
  const charWidthCache = new Map();
  const range = root.ownerDocument.createRange();
  const semantic = tagged ? semanticCapture(root) : null;

  let totalOpsCount = 0;
  const pushOp = (targetList, type, r, extra, clips, opOwner) => {
    if (++totalOpsCount > maxOperations) throw Error('DOM operation limit exceeded (' + maxOperations + ')');
    targetList.push({
      type,
      ...r,
      ...extra,
      clips: [...clips],
      ...(tagged ? { owner: opOwner } : {})
    });
  };

  function isPositioned(st) {
    return st.position !== 'static';
  }

  function establishesStackingContext(el, st, parentDisplay) {
    if (el === root) return true;
    const pos = isPositioned(st);
    const flexOrGridChild = /flex|grid/.test(parentDisplay || '');
    if ((pos || flexOrGridChild) && st.zIndex !== 'auto') return true;
    if (Number(st.opacity) < 1) return true;
    if (st.transform && st.transform !== 'none') return true;
    if (st.filter && st.filter !== 'none') return true;
    if (st.backdropFilter && st.backdropFilter !== 'none') return true;
    if (st.clipPath && st.clipPath !== 'none') return true;
    if (st.isolation === 'isolate') return true;
    if (st.mixBlendMode && st.mixBlendMode !== 'normal') return true;
    return false;
  }

  function isWrappedInline(el, st) {
    if (!st.display.startsWith('inline') || st.display !== 'inline') return false;
    const tag = el.tagName.toUpperCase();
    if (['IMG', 'SVG', 'CANVAS', 'INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return false;
    return el.getClientRects().length > 1;
  }

  function measureCharWidth(fontSpec, ch) {
    const k = fontSpec + '\0' + ch;
    let w = charWidthCache.get(k);
    if (w === undefined) {
      ctx.font = fontSpec;
      w = ctx.measureText(ch).width;
      charWidthCache.set(k, w);
    }
    return w;
  }

  /** Compute element's local coordinate frame & CTM when 2D transforms are active. */
  function computeElementFrame(el, st, parentLinear) {
    const parsed = parseCSSTransform(st.transform);
    if (parsed.kind === 'degenerate') return null;
    if (parsed.kind === '3d' || parsed.kind === 'unsupported') {
      warn('Unsupported CSS: ' + (parsed.kind === '3d' ? '3D transform' : 'transform'));
    }
    const ownLinear = parsed.kind === '2d' ? parsed.linear : [1, 0, 0, 1];
    const linear = mulLinear(parentLinear, ownLinear);
    const aabb = rect(el.getBoundingClientRect(), origin);
    if (isIdentityLinear(linear)) {
      return { aabb, box: aabb, linear, ctm: null, invCtm: null };
    }
    const lw = el.offsetWidth || aabb.w;
    const lh = el.offsetHeight || aabb.h;
    const cx = aabb.x + aabb.w / 2;
    const cy = aabb.y + aabb.h / 2;
    const e = cx - (linear[0] * (lw / 2) + linear[2] * (lh / 2));
    const f = cy - (linear[1] * (lw / 2) + linear[3] * (lh / 2));
    const ctm = [linear[0], linear[1], linear[2], linear[3], e, f];
    const invCtm = invertCTM(ctm);
    if (!invCtm) return null;
    return {
      aabb,
      box: { x: 0, y: 0, w: lw, h: lh },
      linear,
      ctm,
      invCtm
    };
  }

  function paintOwnBoxAndMarker(el, st, frame, clips, targetOps, owner) {
    const { aabb, box, ctm, invCtm } = frame;
    const ctmExtra = ctm ? { ctm } : {};

    // CSS clip-path on element itself
    let activeClips = clips;
    if (st.clipPath && st.clipPath !== 'none') {
      const cp = cssClip(st.clipPath, box);
      if (cp) {
        activeClips = [...activeClips, ctm ? { ...cp, ctm, invCtm } : cp];
      } else {
        warn('Unsupported CSS: clip-path');
      }
    }

    const unsupported = [
      ['filter', st.filter !== 'none'],
      ['backdrop-filter', st.backdropFilter && st.backdropFilter !== 'none'],
      ['background-image', st.backgroundImage !== 'none' && !gradient(st.backgroundImage, box)],
      ['box-shadow', st.boxShadow !== 'none'],
      ['text-shadow', st.textShadow !== 'none'],
      ['mix-blend-mode', st.mixBlendMode && st.mixBlendMode !== 'normal'],
      ['writing-mode', st.writingMode && st.writingMode !== 'horizontal-tb'],
      ['direction', !shapeRuns && st.direction === 'rtl']
    ];
    for (const [prop, bad] of unsupported) {
      if (bad) warn(`Unsupported CSS: ${prop}`);
    }
    if (st.position === 'fixed' || st.position === 'sticky') {
      warn(`Position ${st.position}: captured at current scroll position`);
    }
    for (const pseudo of ['::before', '::after']) {
      const content = win.getComputedStyle(el, pseudo).content;
      if (content && content !== 'none' && content !== 'normal') warn(`Generated content ${pseudo} omitted`);
    }

    const tagUpper = el.tagName.toUpperCase();
    if (st.breakInside === 'avoid' || st.breakInside === 'avoid-page' || tagUpper === 'TR') {
      if (aabb.w > 0 && aabb.h > 0) keepTogether.push(aabb);
    }

    const corners = [
      parseCornerRadius(st.borderTopLeftRadius, box.w, box.h),
      parseCornerRadius(st.borderTopRightRadius, box.w, box.h),
      parseCornerRadius(st.borderBottomRightRadius, box.w, box.h),
      parseCornerRadius(st.borderBottomLeftRadius, box.w, box.h)
    ];
    const hasRadius = corners.some(([rx, ry]) => rx > 0 || ry > 0);
    const uniformRadius =
      corners.every(([rx, ry]) => Math.abs(rx - corners[0][0]) < 1e-3 && Math.abs(ry - corners[0][0]) < 1e-3)
        ? corners[0][0]
        : 0;
    const radiusSpec = hasRadius ? { radius: uniformRadius, corners } : { radius: 0 };

    const bg = color(st.backgroundColor);
    const wrapped = !ctm && isWrappedInline(el, st);
    const clientFragments = wrapped
      ? Array.from(el.getClientRects()).map(cr => rect(cr, origin)).filter(cr => cr.w > 0 && cr.h > 0)
      : null;

    if (bg[3]) {
      if (clientFragments) {
        for (const frag of clientFragments) {
          pushOp(targetOps, 'fill', frag, { color: bg, opacity: 1, radius: uniformRadius }, activeClips, owner);
        }
      } else {
        pushOp(
          targetOps,
          'fill',
          aabb,
          { color: bg, opacity: 1, ...radiusSpec, ...(ctm ? { lx: box.x, ly: box.y, lw: box.w, lh: box.h, ctm } : {}) },
          activeClips,
          owner
        );
      }
    }

    const grad = gradient(st.backgroundImage, box);
    if (grad) {
      pushOp(
        targetOps,
        'gradient',
        aabb,
        { ...grad, opacity: 1, ...radiusSpec, ...(ctm ? { lx: box.x, ly: box.y, lw: box.w, lh: box.h, ctm } : {}) },
        activeClips,
        owner
      );
    }

    // Borders
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    const bw = px(st.borderTopWidth);
    const bc = color(st.borderTopColor);
    const bs = st.borderTopStyle;
    const uniformBorder =
      bw > 0 &&
      bc[3] &&
      ['solid', 'dashed', 'dotted'].includes(bs) &&
      sides.every(k => px(st[`border${k}Width`]) === bw && st[`border${k}Style`] === bs && st[`border${k}Color`] === st.borderTopColor) &&
      box.w >= bw &&
      box.h >= bw;

    if (uniformBorder) {
      const insetCorners = corners.map(([rx, ry]) => [Math.max(0, rx - bw / 2), Math.max(0, ry - bw / 2)]);
      const borderBoxes = clientFragments || [box];
      for (const bBox of borderBoxes) {
        const opBounds = clientFragments ? bBox : aabb;
        pushOp(
          targetOps,
          'path',
          opBounds,
          {
            path: roundedCorners(bBox.x + bw / 2, bBox.y + bw / 2, bBox.w - bw, bBox.h - bw, insetCorners),
            matrix: ctm || IDENTITY_CTM,
            fill: [0, 0, 0, 0],
            stroke: bc,
            strokeWidth: bw,
            fillOpacity: 1,
            strokeOpacity: 1,
            opacity: 1,
            dash: bs === 'dashed' ? [3 * bw, 2 * bw] : bs === 'dotted' ? [0, 2 * bw] : [],
            lineCap: bs === 'dotted' ? 1 : 0
          },
          activeClips,
          owner
        );
      }
    } else {
      for (const side of sides) {
        const width = px(st[`border${side}Width`]);
        const c = color(st[`border${side}Color`]);
        const style = st[`border${side}Style`];
        if (!width || !c[3] || style === 'none' || style === 'hidden') continue;
        if (style !== 'solid') warn(`Border style ${style} approximated as solid`);
        const lb = { ...box };
        if (side === 'Top') lb.h = width;
        if (side === 'Bottom') {
          lb.y += box.h - width;
          lb.h = width;
        }
        if (side === 'Left') lb.w = width;
        if (side === 'Right') {
          lb.x += box.w - width;
          lb.w = width;
        }
        pushOp(
          targetOps,
          'fill',
          ctm ? aabb : lb,
          { color: c, opacity: 1, radius: 0, ...(ctm ? { lx: lb.x, ly: lb.y, lw: lb.w, lh: lb.h, ctm } : {}) },
          activeClips,
          owner
        );
      }
      if (hasRadius && sides.some(k => px(st[`border${k}Width`]) > 0)) {
        warn('Non-uniform rounded border strokes approximated by rectangular edges');
      }
    }

    // Overflow clipping (padding box per CSS spec)
    const innerClips = [...activeClips];
    if (/hidden|clip|scroll|auto/.test(st.overflowX + ' ' + st.overflowY)) {
      const bt = px(st.borderTopWidth);
      const br = px(st.borderRightWidth);
      const bb = px(st.borderBottomWidth);
      const bl = px(st.borderLeftWidth);
      const padBox = {
        x: box.x + bl,
        y: box.y + bt,
        w: Math.max(0, box.w - bl - br),
        h: Math.max(0, box.h - bt - bb)
      };
      const padCorners = [
        [Math.max(0, corners[0][0] - bl), Math.max(0, corners[0][1] - bt)],
        [Math.max(0, corners[1][0] - br), Math.max(0, corners[1][1] - bt)],
        [Math.max(0, corners[2][0] - br), Math.max(0, corners[2][1] - bb)],
        [Math.max(0, corners[3][0] - bl), Math.max(0, corners[3][1] - bb)]
      ];
      const padClip = {
        ...padBox,
        radius: Math.max(0, uniformRadius - bt),
        corners: padCorners,
        ...(ctm ? { ctm, invCtm } : {})
      };
      innerClips.push(padClip);
    }

    // Native CSS list-item marker (•, ◦, ▪, 1., a., i.)
    const marker = resolveListMarker(el, st, win);
    if (marker && !marker.unsupportedImage) {
      const lblOwner = semantic?.lblMap.get(el) ?? owner;
      const size = px(st.fontSize) || 16;
      const mc = color(st.color);
      const inside = st.listStylePosition === 'inside';
      const padLeft = px(st.paddingLeft);
      const firstLineY = box.y + px(st.borderTopWidth) + px(st.paddingTop);
      const lineH = parseFloat(st.lineHeight) || size * 1.25;
      const baseline = firstLineY + (lineH - size) / 2 + size * 0.8;
      const markerClips = inside ? innerClips : activeClips;

      if (marker.kind === 'disc' || marker.kind === 'circle' || marker.kind === 'square') {
        const d = Math.max(3.5, size * 0.32);
        const mx = inside ? box.x + padLeft + d * 0.5 : box.x + padLeft - size * 0.95;
        const my = baseline - size * 0.32 - d / 2;
        const mBox = { x: mx, y: my, w: d, h: d };
        if (marker.kind === 'circle') {
          pushOp(
            targetOps,
            'path',
            ctm ? aabb : mBox,
            {
              path: rounded(mx, my, d, d, d / 2),
              matrix: ctm || IDENTITY_CTM,
              fill: [0, 0, 0, 0],
              stroke: mc,
              strokeWidth: Math.max(1, size * 0.08),
              fillOpacity: 1,
              strokeOpacity: 1,
              opacity: 1
            },
            markerClips,
            lblOwner
          );
        } else {
          pushOp(
            targetOps,
            'fill',
            ctm ? aabb : mBox,
            {
              color: mc,
              opacity: 1,
              radius: marker.kind === 'disc' ? d / 2 : 0,
              ...(ctm ? { lx: mx, ly: my, lw: d, lh: d, ctm } : {})
            },
            markerClips,
            lblOwner
          );
        }
      } else {
        const fontSpec = `${st.fontStyle} ${st.fontWeight} ${size}px ${st.fontFamily}`;
        const mw = measureCharWidth(fontSpec, marker.text);
        const mx = inside ? box.x + padLeft : box.x + padLeft - mw - size * 0.35;
        const mRect = { x: mx, y: firstLineY, w: mw, h: size };
        pushOp(
          targetOps,
          'text',
          ctm ? aabb : mRect,
          {
            value: marker.text,
            baseline,
            size,
            font: font(st),
            fontFamily: st.fontFamily,
            fontWeight: st.fontWeight,
            fontStyle: st.fontStyle,
            color: mc,
            opacity: 1,
            ...(ctm ? { lx: mx, ly: firstLineY, lw: mw, lh: size, ctm } : {})
          },
          markerClips,
          lblOwner
        );
      }
    } else if (marker?.unsupportedImage) {
      warn('Unsupported CSS: list-style-image');
    }

    return { activeClips, innerClips, ctmExtra, clientFragments };
  }

  async function paintLeafOrReplaced(el, st, frame, innerClips, targetOps, owner) {
    const tagUpper = el.tagName.toUpperCase();
    if (tagUpper === 'IMG') {
      try {
        await el.decode();
        const nw = el.naturalWidth;
        const nh = el.naturalHeight;
        if (!nw || !nh) throw Error('Empty image');
        const scaleDown = Math.min(1, 4096 / Math.max(nw, nh));
        canvas.width = Math.max(1, Math.round(nw * scaleDown));
        canvas.height = Math.max(1, Math.round(nh * scaleDown));
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
        pushOp(
          targetOps,
          'image',
          frame.aabb,
          {
            data,
            width: canvas.width,
            height: canvas.height,
            opacity: 1,
            ...(frame.ctm ? { lx: frame.box.x, ly: frame.box.y, lw: frame.box.w, lh: frame.box.h, ctm: frame.ctm } : {})
          },
          innerClips,
          owner
        );
        if (st.objectFit && st.objectFit !== 'fill') warn('Image object-fit approximated as fill');
      } catch {
        warn('Image unavailable or cross-origin canvas blocked');
      }
      return true;
    }
    if (el.localName === 'svg') {
      svgCapture(
        el,
        origin,
        win,
        (type, r, extra, cl) => pushOp(targetOps, type, r, extra, cl, owner),
        innerClips,
        1,
        warn
      );
      return true;
    }
    if (['SVG', 'CANVAS', 'VIDEO', 'INPUT', 'TEXTAREA', 'SELECT', 'IFRAME'].includes(tagUpper)) {
      warn(`${el.tagName} rendering unsupported`);
      return true;
    }
    return false;
  }

  function paintTextNode(textNode, parentEl, st, parentFrame, clips, targetOps) {
    const str = textNode.data;
    if (!str) return;
    // Preserve collapsed inter-element single spaces if browser actually laid them out with width > 0
    if (!str.trim() && !str.includes(' ')) return;
    const nodeOwner = semantic?.map.get(textNode) ?? semantic?.map.get(parentEl) ?? null;
    if (!shapeRuns && /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0fff\u1780-\u17ff]/u.test(str)) {
      warn('Complex-script text requires a shaping provider for accurate glyph positioning');
    }

    const size = px(st.fontSize);
    if (size <= 0) return;
    const fontSpec = `${st.fontStyle} ${st.fontWeight} ${size}px ${st.fontFamily}`;
    let metrics = metricsCache.get(fontSpec);
    if (!metrics) {
      ctx.font = fontSpec;
      metrics = ctx.measureText('Hg');
      metricsCache.set(fontSpec, metrics);
    }
    const c = color(st.color);
    const fontKey = font(st);
    const fontFamily = st.fontFamily;
    const fontWeight = st.fontWeight;
    const fontStyle = st.fontStyle;
    const decoLine = st.textDecorationLine || '';
    const underline = decoLine.includes('underline');
    const lineThrough = decoLine.includes('line-through');
    const asc = metrics.fontBoundingBoxAscent ?? size * 0.8;
    const desc = metrics.fontBoundingBoxDescent ?? size * 0.2;

    const runStart = targetOps.length;
    let offset = 0;
    for (const ch of str) {
      const start = offset;
      offset += ch.length;
      if (ch === '\n' || ch === '\r' || ch === '\t') continue;
      range.setStart(textNode, start);
      range.setEnd(textNode, offset);
      const b = range.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      const p = rect(b, origin);

      if (parentFrame.ctm && parentFrame.invCtm) {
        const vcx = p.x + p.w / 2;
        const vcy = p.y + p.h / 2;
        const [lcx, lcy] = applyPoint(parentFrame.invCtm, vcx, vcy);
        const lw = measureCharWidth(fontSpec, ch) || p.w;
        const lh = asc + desc;
        const lx = lcx - lw / 2;
        const ly = lcy - lh / 2;
        const baseline = lcy + (asc - desc) / 2;
        pushOp(
          targetOps,
          'text',
          p,
          { value: ch, baseline, size, font: fontKey, fontFamily, fontWeight, fontStyle, color: c, opacity: 1, lx, ly, lw, lh, ctm: parentFrame.ctm },
          clips,
          nodeOwner
        );
        if (underline) {
          pushOp(
            targetOps,
            'fill',
            p,
            { color: c, opacity: 1, radius: 0, lx, ly: baseline + size * 0.08, lw, lh: Math.max(0.5, size * 0.05), ctm: parentFrame.ctm },
            clips,
            nodeOwner
          );
        }
        if (lineThrough) {
          pushOp(
            targetOps,
            'fill',
            p,
            { color: c, opacity: 1, radius: 0, lx, ly: baseline - size * 0.28, lw, lh: Math.max(0.5, size * 0.05), ctm: parentFrame.ctm },
            clips,
            nodeOwner
          );
        }
      } else {
        const baseline = p.y + (p.h - asc - desc) / 2 + asc;
        pushOp(
          targetOps,
          'text',
          p,
          { value: ch, baseline, size, font: fontKey, fontFamily, fontWeight, fontStyle, color: c, opacity: 1 },
          clips,
          nodeOwner
        );
        if (underline) {
          pushOp(
            targetOps,
            'fill',
            { x: p.x, y: baseline + size * 0.08, w: p.w, h: Math.max(0.5, size * 0.05) },
            { color: c, opacity: 1, radius: 0 },
            clips,
            nodeOwner
          );
        }
        if (lineThrough) {
          pushOp(
            targetOps,
            'fill',
            { x: p.x, y: baseline - size * 0.28, w: p.w, h: Math.max(0.5, size * 0.05) },
            { color: c, opacity: 1, radius: 0 },
            clips,
            nodeOwner
          );
        }
      }
    }

    if (shapeRuns && targetOps.length > runStart) {
      const captured = targetOps.splice(runStart);
      let group = [];
      const lang = parentEl.closest('[lang]')?.lang || '';
      const flush = () => {
        if (!group.length) return;
        const segmented = segmentLineForShaping(group, st.direction, lang);
        for (const seg of segmented) targetOps.push(seg);
        group = [];
      };
      for (const o of captured) {
        if (o.type !== 'text') {
          flush();
          targetOps.push(o);
          continue;
        }
        if (group.length && Math.abs(o.baseline - group[0].baseline) > 0.75) flush();
        group.push(o);
      }
      flush();
    }
  }

  function emitLinkIfAnchor(el, frame, clientFragments, innerClips, targetOps, owner) {
    if (el.tagName.toUpperCase() !== 'A') return;
    const rawHref = el.getAttribute('href');
    if (!rawHref) return;
    const resolvedHref = el.href;
    if (!resolvedHref || !/^(https?:|mailto:)/i.test(resolvedHref)) {
      if (!rawHref.startsWith('#')) warn('Unsafe or unsupported link scheme omitted');
      return;
    }
    const label = (el.getAttribute('aria-label') || el.textContent || resolvedHref).trim().slice(0, 500);
    const rects = clientFragments && clientFragments.length ? clientFragments : [frame.aabb];
    for (const lr of rects) {
      if (lr.w > 0 && lr.h > 0) {
        pushOp(targetOps, 'link', lr, { url: resolvedHref, label }, innerClips, owner);
      }
    }
  }

  /**
   * True CSS 2.1 Appendix E stacking context painter:
   * 1. Own background & borders
   * 2. Negative z-index child stacking contexts (ascending z, DOM order)
   * 3. In-flow block-level non-positioned descendants
   * 4. Non-positioned floats
   * 5. In-flow inline-level text & non-positioned inline descendants
   * 6. Positioned descendants with z-index: auto / 0 and auto-z child stacking contexts
   * 7. Positive z-index child stacking contexts (ascending z, DOM order)
   */
  let domCounter = 0;

  async function renderStackingContext(scEl, parentClips, parentLinear, outOps, depth) {
    if (depth > MAX_DOM_DEPTH) throw Error('DOM nesting exceeds maximum supported depth');
    const st = win.getComputedStyle(scEl);
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return;
    const elOpacity = Number(st.opacity);
    if (elOpacity <= 0) return;

    const frame = computeElementFrame(scEl, st, parentLinear);
    if (!frame) return;

    const useGroupOpacity = elOpacity < 1;
    const localOps = useGroupOpacity ? [] : outOps;
    const groupClips = useGroupOpacity ? [] : parentClips;
    const owner = semantic?.map.get(scEl) ?? null;

    const { innerClips, clientFragments } = paintOwnBoxAndMarker(scEl, st, frame, groupClips, localOps, owner);
    if (await paintLeafOrReplaced(scEl, st, frame, innerClips, localOps, owner)) {
      finishGroupIfNeeded(useGroupOpacity, elOpacity, frame, parentClips, localOps, outOps, owner);
      return;
    }

    const negZ = [];
    const zeroAuto = [];
    const posZ = [];

    // Discover deferred positioned / child stacking contexts belonging to scEl, and paint normal flow
    function discoverDeferred(container, cSt, posClips, linear, d) {
      if (d > MAX_DOM_DEPTH) throw Error('DOM nesting exceeds maximum supported depth');
      const flexGrid = /flex|grid/.test(cSt.display || '');
      const kids = Array.from(container.children).map((child, idx) => {
        const cst = win.getComputedStyle(child);
        return { child, cst, idx, order: flexGrid ? Number(cst.order) || 0 : 0 };
      });
      if (flexGrid) kids.sort((a, b) => a.order - b.order || a.idx - b.idx);

      for (const { child, cst } of kids) {
        if (cst.display === 'none' || cst.visibility === 'hidden' || cst.visibility === 'collapse' || Number(cst.opacity) <= 0) {
          continue;
        }
        const pos = isPositioned(cst);
        const childSC = establishesStackingContext(child, cst, cSt.display);
        if (pos || childSC) {
          const zVal = (pos || flexGrid) && cst.zIndex !== 'auto' ? Number(cst.zIndex) || 0 : 0;
          const entry = { el: child, cst, z: zVal, childSC, clips: posClips, linear, domOrder: ++domCounter, depth: d + 1 };
          if (zVal < 0) negZ.push(entry);
          else if (zVal > 0) posZ.push(entry);
          else zeroAuto.push(entry);
          // If positioned with z-index: auto and NOT a stacking context, its own z != auto descendants ALSO participate in scEl!
          if (!childSC) {
            const childFrame = computeElementFrame(child, cst, linear);
            if (childFrame) {
              let nextPosClips = posClips;
              if (/hidden|clip|scroll|auto/.test(cst.overflowX + ' ' + cst.overflowY)) {
                const bt = px(cst.borderTopWidth), br = px(cst.borderRightWidth), bb = px(cst.borderBottomWidth), bl = px(cst.borderLeftWidth);
                nextPosClips = [...posClips, {
                  x: childFrame.box.x + bl,
                  y: childFrame.box.y + bt,
                  w: Math.max(0, childFrame.box.w - bl - br),
                  h: Math.max(0, childFrame.box.h - bt - bb),
                  radius: 0,
                  ...(childFrame.ctm ? { ctm: childFrame.ctm, invCtm: childFrame.invCtm } : {})
                }];
              }
              discoverDeferred(child, cst, nextPosClips, childFrame.linear, d + 1);
            }
          }
          continue;
        }
        // Non-positioned, non-stacking normal-flow element:
        // Note: static overflow:hidden does NOT clip positioned descendants whose containing block is outside `child`!
        const childFrame = computeElementFrame(child, cst, linear);
        if (childFrame) discoverDeferred(child, cst, posClips, childFrame.linear, d + 1);
      }
    }

    async function paintNormalFlow(container, cSt, cFrame, flowClips, d) {
      if (d > MAX_DOM_DEPTH) throw Error('DOM nesting exceeds maximum supported depth');
      const flexGrid = /flex|grid/.test(cSt.display || '');
      const rawNodes = Array.from(container.childNodes).map((node, idx) => {
        if (node.nodeType !== 1) return { node, idx, order: 0, phase: 3 };
        const nst = win.getComputedStyle(node);
        const pos = isPositioned(nst);
        const sc = establishesStackingContext(node, nst, cSt.display);
        if (pos || sc) return { node, nst, idx, order: 0, skip: true };
        const phase = nst.cssFloat !== 'none' ? 2 : nst.display.startsWith('inline') ? 3 : 1;
        return { node, nst, idx, order: flexGrid ? Number(nst.order) || 0 : 0, phase };
      });
      rawNodes.sort((a, b) => (a.phase || 0) - (b.phase || 0) || a.order - b.order || a.idx - b.idx);

      for (const item of rawNodes) {
        if (item.skip) continue;
        const { node } = item;
        if (node.nodeType === 3) {
          paintTextNode(node, container, cSt, cFrame, flowClips, localOps);
          continue;
        }
        if (node.nodeType !== 1) continue;
        const nst = item.nst;
        if (nst.display === 'none' || nst.visibility === 'hidden' || nst.visibility === 'collapse' || Number(nst.opacity) <= 0) {
          continue;
        }
        const nFrame = computeElementFrame(node, nst, cFrame.linear);
        if (!nFrame) continue;
        const nOwner = semantic?.map.get(node) ?? null;
        const { innerClips: nInnerClips, clientFragments: nFrags } = paintOwnBoxAndMarker(node, nst, nFrame, flowClips, localOps, nOwner);
        if (!(await paintLeafOrReplaced(node, nst, nFrame, nInnerClips, localOps, nOwner))) {
          await paintNormalFlow(node, nst, nFrame, nInnerClips, d + 1);
        }
        emitLinkIfAnchor(node, nFrame, nFrags, nInnerClips, localOps, nOwner);
      }
    }

    async function paintPositionedNonStacking(posEl, posSt, posClips, linear, d) {
      const pFrame = computeElementFrame(posEl, posSt, linear);
      if (!pFrame) return;
      const pOwner = semantic?.map.get(posEl) ?? null;
      const { innerClips: pInnerClips, clientFragments: pFrags } = paintOwnBoxAndMarker(posEl, posSt, pFrame, posClips, localOps, pOwner);
      if (!(await paintLeafOrReplaced(posEl, posSt, pFrame, pInnerClips, localOps, pOwner))) {
        await paintNormalFlow(posEl, posSt, pFrame, pInnerClips, d + 1);
      }
      emitLinkIfAnchor(posEl, pFrame, pFrags, pInnerClips, localOps, pOwner);
    }

    discoverDeferred(scEl, st, innerClips, frame.linear, depth);
    negZ.sort((a, b) => a.z - b.z || a.domOrder - b.domOrder);
    zeroAuto.sort((a, b) => a.domOrder - b.domOrder);
    posZ.sort((a, b) => a.z - b.z || a.domOrder - b.domOrder);

    // Layer 2: negative z-index
    for (const item of negZ) {
      if (item.childSC) await renderStackingContext(item.el, item.clips, item.linear, localOps, item.depth);
      else await paintPositionedNonStacking(item.el, item.cst, item.clips, item.linear, item.depth);
    }
    // Layers 3, 4, 5: normal-flow blocks, floats, inlines & text
    await paintNormalFlow(scEl, st, frame, innerClips, depth);
    // Layer 6: z-index: auto / 0 positioned elements & auto-z stacking contexts
    for (const item of zeroAuto) {
      if (item.childSC) await renderStackingContext(item.el, item.clips, item.linear, localOps, item.depth);
      else await paintPositionedNonStacking(item.el, item.cst, item.clips, item.linear, item.depth);
    }
    // Layer 7: positive z-index
    for (const item of posZ) {
      if (item.childSC) await renderStackingContext(item.el, item.clips, item.linear, localOps, item.depth);
      else await paintPositionedNonStacking(item.el, item.cst, item.clips, item.linear, item.depth);
    }

    emitLinkIfAnchor(scEl, frame, clientFragments, innerClips, localOps, owner);
    finishGroupIfNeeded(useGroupOpacity, elOpacity, frame, parentClips, localOps, outOps, owner);
  }

  function finishGroupIfNeeded(useGroupOpacity, elOpacity, frame, parentClips, localOps, outOps, owner) {
    if (!useGroupOpacity || !localOps.length) return;
    // Hoist links out of transparency group so page /Annots remain clickable
    const links = [];
    const paintOps = [];
    for (const o of localOps) {
      if (o.type === 'link') {
        o.clips = [...parentClips, ...o.clips];
        links.push(o);
      } else {
        paintOps.push(o);
      }
    }
    if (paintOps.length === 1 && paintOps[0].type !== 'group') {
      paintOps[0].opacity = (paintOps[0].opacity ?? 1) * elOpacity;
      paintOps[0].clips = [...parentClips, ...paintOps[0].clips];
      outOps.push(paintOps[0]);
    } else if (paintOps.length > 1 || (paintOps.length === 1 && paintOps[0].type === 'group')) {
      const minX = Math.min(frame.aabb.x, ...paintOps.map(o => o.x));
      const minY = Math.min(frame.aabb.y, ...paintOps.map(o => o.y));
      const maxX = Math.max(frame.aabb.x + frame.aabb.w, ...paintOps.map(o => o.x + o.w));
      const maxY = Math.max(frame.aabb.y + frame.aabb.h, ...paintOps.map(o => o.y + o.h));
      pushOp(
        outOps,
        'group',
        { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
        { opacity: elOpacity, ops: paintOps },
        parentClips,
        owner
      );
    }
    for (const l of links) outOps.push(l);
  }

  await renderStackingContext(root, [], [1, 0, 0, 1], rootOps, 0);

  const ir = {
    width: Math.max(origin.width, root.scrollWidth),
    height: Math.max(origin.height, root.scrollHeight),
    ops: rootOps,
    keepTogether,
    warnings: [...warnings],
    ...(semantic ? { semantic: { nodes: semantic.nodes, lang: semantic.lang, issues: semantic.issues } } : {})
  };
  if (strict && warnings.size) throw Error(ir.warnings.join('; '));
  return ir;
}

// --- src/shaping/harfbuzz.mjs ---
/**
 * Apply an external glyph shaper callback to shaped text runs in a DocumentIR.
 *
 * @param {object} ir DocumentIR captured with shapeRuns enabled.
 * @param {Record<string, Uint8Array>} fonts Resolved static TrueType font map.
 * @param {(input: object) => Array<{ id: number, x: number, y: number }> | Promise<Array<{ id: number, x: number, y: number }>>} shaper
 * @returns {Promise<object>} Mutated DocumentIR with shaped glyph runs attached.
 */
export async function shapeIR(ir, fonts, shaper) {
  if (!ir || !Array.isArray(ir.ops)) throw Error('Invalid IR');
  if (typeof shaper !== 'function') throw Error('Expected shaper callback function');
  async function walkOps(opsList) {
    for (const o of opsList) {
      if (o.type === 'group') {
        await walkOps(o.ops);
        continue;
      }
      if (o.type !== 'text' || !o.shapeRun) continue;
      if (!fonts?.[o.font]) {
        ir.warnings.push('Shaping skipped: no embedded font for ' + o.font);
        continue;
      }
      const f = parseTTF(fonts[o.font]);
      const glyphs = await shaper({
        text: o.value,
        font: fonts[o.font],
        size: o.size,
        direction: o.direction,
        language: o.language,
        width: o.ctm ? o.lw ?? o.w : o.w
      });
      if (
        !Array.isArray(glyphs) ||
        !glyphs.length ||
        glyphs.some(g => !Number.isInteger(g.id) || g.id < 0 || g.id >= f.num || !Number.isFinite(g.x) || !Number.isFinite(g.y))
      ) {
        throw Error('Invalid shaping result');
      }
      o.glyphs = glyphs;
    }
  }
  await walkOps(ir.ops);
  return ir;
}

/**
 * Create a shaping callback backed by a caller-supplied harfbuzzjs WASM module.
 * Supports both harfbuzzjs v1+ class API (with Direction enum) and hbjs factory API.
 *
 * @param {object} hb Caller-imported harfbuzzjs module namespace.
 * @returns {(input: { text: string, font: Uint8Array, size: number, direction?: string, language?: string }) => Array<{ id: number, x: number, y: number }>}
 */
export function createHarfBuzzShaper(hb) {
  const mod = hb?.Blob || hb?.createBlob ? hb : hb?.default;
  const isClassAPI = Boolean(mod?.Blob && mod.Face && mod.Font && mod.Buffer && typeof mod.shape === 'function');
  const isFactoryAPI = Boolean(
    mod?.createBlob && mod.createFace && mod.createFont && mod.createBuffer && typeof mod.shape === 'function'
  );
  if (!isClassAPI && !isFactoryAPI) throw Error('Expected harfbuzzjs module');

  const cache = new WeakMap();
  return ({ text, font, size, direction, language }) => {
    const keyObj = font instanceof Uint8Array || font instanceof ArrayBuffer ? font : toUint8(font);
    let entry = cache.get(keyObj);
    if (!entry) {
      const rawBytes = toUint8(font);
      const units = parseTTF(rawBytes).units;
      if (isClassAPI) {
        const slice = rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength);
        const blob = new mod.Blob(slice);
        const face = new mod.Face(blob);
        const f = new mod.Font(face);
        f.setScale(units, units);
        entry = { blob, face, f, units };
      } else {
        const blob = mod.createBlob(rawBytes);
        const face = mod.createFace(blob, 0);
        const f = mod.createFont(face);
        f.setScale(units, units);
        entry = { blob, face, f, units };
      }
      cache.set(keyObj, entry);
    }

    const buffer = isClassAPI ? new mod.Buffer() : mod.createBuffer();
    try {
      buffer.addText(text);
      if (language && typeof language === 'string' && /^[\x21-\x7e]+$/.test(language) && buffer.setLanguage) {
        buffer.setLanguage(language);
      }
      if (direction === 'rtl' || direction === 'ltr') {
        const dirVal = mod.Direction ? (direction === 'rtl' ? mod.Direction.RTL : mod.Direction.LTR) : direction;
        buffer.setDirection(dirVal);
      }
      if (buffer.guessSegmentProperties) buffer.guessSegmentProperties();

      mod.shape(entry.f, buffer);
      const factor = size / entry.units;

      if (typeof buffer.getGlyphInfos === 'function' && typeof buffer.getGlyphPositions === 'function') {
        const infos = buffer.getGlyphInfos();
        const positions = buffer.getGlyphPositions();
        let x = 0;
        let y = 0;
        return infos.map((g, idx) => {
          const p = positions[idx];
          const out = { id: g.codepoint, x: (x + p.xOffset) * factor, y: (y + p.yOffset) * factor };
          x += p.xAdvance;
          y += p.yAdvance;
          return out;
        });
      }
      if (typeof buffer.json === 'function') {
        const items = buffer.json();
        let x = 0;
        let y = 0;
        return items.map(item => {
          const out = { id: item.g, x: (x + item.dx) * factor, y: (y + item.dy) * factor };
          x += item.ax;
          y += item.ay;
          return out;
        });
      }
      throw Error('Unsupported HarfBuzz buffer output interface');
    } finally {
      if (typeof buffer.destroy === 'function') buffer.destroy();
    }
  };
}

/** Adapter for a wawoff2-compatible module (supports `{ decompress }`, default export, or bare `decompress` function). */

// --- src/writer/standards.mjs ---
// Archival output is a candidate unless validated externally (e.g. veraPDF). Caller supplies licensed ICC bytes.
const xml = v =>
  wellFormedString(v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '\ufffd')
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

function documentSettings({ standard = 'PDF-1.7', metadata = {}, iccProfile, documentId } = {}) {
  if (!['PDF-1.7', 'PDF-2.0', 'PDF/A-2b'].includes(standard)) throw Error('Unsupported standard: ' + standard);
  const archival = standard === 'PDF/A-2b';
  const version = standard === 'PDF-2.0' ? '2.0' : '1.7';
  const id = documentId ?? hex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
  if (!/^[0-9a-f]{32}$/i.test(id)) throw Error('documentId must be 32 hexadecimal characters');

  const profile = iccProfile ? toUint8(iccProfile) : null;
  if (archival && !profile) throw Error('PDF/A-2b candidate requires an RGB ICC profile');
  if (profile) {
    const d = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
    const tag = o => String.fromCharCode(...profile.slice(o, o + 4));
    if (
      profile.length < 132 ||
      d.getUint32(0) !== profile.length ||
      tag(36) !== 'acsp' ||
      tag(16) !== 'RGB ' ||
      !['mntr', 'prtr', 'scnr'].includes(tag(12)) ||
      ![2, 4].includes(profile[8])
    ) {
      throw Error('Invalid or unsupported RGB ICC profile');
    }
  }

  const parsedDate = new Date(metadata?.created ?? Date.now());
  if (Number.isNaN(parsedDate.getTime())) throw Error('Invalid metadata.created date');
  const date = parsedDate.toISOString();
  const uuid = id.toLowerCase().replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');

  const xmp = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" ${archival ? 'xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"' : ''}>
<dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xml(metadata?.title)}</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>${xml(metadata?.author)}</rdf:li></rdf:Seq></dc:creator><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xml(metadata?.subject)}</rdf:li></rdf:Alt></dc:description><xmp:CreateDate>${date}</xmp:CreateDate><xmp:ModifyDate>${date}</xmp:ModifyDate><pdf:Producer>Ridulian (ridulian-pdf) 1.1.0</pdf:Producer><xmpMM:DocumentID>uuid:${uuid}</xmpMM:DocumentID><xmpMM:InstanceID>uuid:${uuid}</xmpMM:InstanceID>${archival ? '<pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>' : ''}</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
  return { archival, version, id, profile, xmp, standard };
}

// --- src/writer/structure.mjs ---
function pdfLiteralId(s) {
  return '(' + String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[\r\n]/g, ' ') + ')';
}

function writeStructure(w, semantic, tree, pageRefs, marks, annotationMarks, formMarks = []) {
  if (!semantic || !Array.isArray(semantic.nodes) || !semantic.nodes.length) {
    throw Error('Invalid semantic structure in IR');
  }
  for (const item of semantic.nodes) {
    if (!VALID_STRUCT_ROLES.has(item.role)) throw Error('Invalid semantic role: ' + item.role);
  }
  const refs = semantic.nodes.map(() => w.reserve());
  const entries = new Map();
  for (let i = 0; i < pageRefs.length; i++) {
    entries.set(
      i,
      marks[i].map(id => {
        if (!Number.isInteger(id) || id < 0 || id >= refs.length) throw Error('Invalid semantic owner reference');
        return refs[id] + ' 0 R';
      })
    );
  }
  for (const fm of formMarks) {
    entries.set(
      fm.key,
      fm.owners.map(id => {
        if (!Number.isInteger(id) || id < 0 || id >= refs.length) throw Error('Invalid semantic owner reference');
        return refs[id] + ' 0 R';
      })
    );
  }
  for (const a of annotationMarks) {
    if (!Number.isInteger(a.owner) || a.owner < 0 || a.owner >= refs.length) {
      throw Error('Invalid annotation semantic owner');
    }
    entries.set(a.key, refs[a.owner] + ' 0 R');
  }

  const parentTree = w.add(
    `<< /Nums [${[...entries]
      .sort((a, b) => a[0] - b[0])
      .map(([key, value]) => `${key} ${Array.isArray(value) ? '[' + value.join(' ') + ']' : value}`)
      .join(' ')}] >>`
  );

  const content = semantic.nodes.map(() => []);
  for (let i = 0; i < marks.length; i++) {
    marks[i].forEach((owner, mcid) => {
      content[owner].push(`<< /Type /MCR /Pg ${pageRefs[i]} 0 R /MCID ${mcid} >>`);
    });
  }
  for (const fm of formMarks) {
    fm.owners.forEach((owner, mcid) => {
      content[owner].push(`<< /Type /MCR /Pg ${pageRefs[fm.page]} 0 R /Stm ${fm.streamId} 0 R /MCID ${mcid} >>`);
    });
  }
  for (const a of annotationMarks) {
    content[a.owner].push(`<< /Type /OBJR /Pg ${pageRefs[a.page]} 0 R /Obj ${a.annot} 0 R >>`);
  }

  const validElemIds = new Set(semantic.nodes.map(n => n.elemId).filter(Boolean));
  for (const item of semantic.nodes) {
    const kids = [...(item.kids || []).map(id => refs[id] + ' 0 R'), ...content[item.id]];
    const attrs = [];
    if (item.scope && ['Row', 'Column', 'Both'].includes(item.scope)) attrs.push('/Scope /' + item.scope);
    if (item.rowSpan > 1) attrs.push('/RowSpan ' + Math.trunc(item.rowSpan));
    if (item.colSpan > 1) attrs.push('/ColSpan ' + Math.trunc(item.colSpan));
    if (Array.isArray(item.headers)) {
      const matched = item.headers.filter(h => validElemIds.has(h));
      if (matched.length) attrs.push(`/Headers [${matched.map(pdfLiteralId).join(' ')}]`);
    }
    w.set(
      refs[item.id],
      `<< /Type /StructElem /S /${item.role} /P ${item.parent === null ? tree : refs[item.parent]} 0 R ${item.elemId ? `/ID ${pdfLiteralId(item.elemId)}` : ''} /K [${kids.join(' ')}] ${item.lang ? '/Lang <FEFF' + utf16hex(item.lang) + '>' : ''} ${item.alt ? '/Alt <FEFF' + utf16hex(item.alt) + '>' : ''} ${attrs.length ? '/A << /O /Table ' + attrs.join(' ') + ' >>' : ''} >>`
    );
  }
  const nextKey = pageRefs.length + formMarks.length + annotationMarks.length;
  w.set(tree, `<< /Type /StructTreeRoot /K [${refs[0]} 0 R] /ParentTree ${parentTree} 0 R /ParentTreeNextKey ${nextKey} >>`);
}

// --- src/writer/writer.mjs ---
class Writer {
  constructor() {
    this.objects = [null];
    this.streams = [];
  }
  reserve() {
    return this.objects.push(null) - 1;
  }
  set(i, s) {
    this.objects[i] = typeof s === 'string' ? ascii(s) : s;
  }
  add(s) {
    const i = this.reserve();
    this.set(i, s);
    return i;
  }
  stream(data, dict = '') {
    const id = this.reserve();
    this.writeStream(id, data, dict);
    if (!/\/Filter\b/.test(dict)) this.streams.push({ id, data, dict });
    return id;
  }
  writeStream(id, data, dict) {
    this.set(id, bytes(ascii(`<< /Length ${data.length} ${dict} >>\nstream\n`), data, ascii('\nendstream')));
  }
  async compress() {
    for (const { id, data, dict } of this.streams) {
      if (data.length < 64 || dict.includes('/Type /Metadata')) continue;
      const z = await codec(data, 'deflate', true);
      if (z.length + 24 < data.length) this.writeStream(id, z, dict + ' /Filter /FlateDecode');
    }
    this.streams = [];
  }
  finish(root, settings) {
    const chunks = [ascii(`%PDF-${settings.version}\n`), new Uint8Array([37, 226, 227, 207, 211, 10])];
    const offsets = [0];
    let pos = chunks.reduce((a, b) => a + b.length, 0);
    for (let i = 1; i < this.objects.length; i++) {
      if (!this.objects[i]) throw Error('Unresolved PDF object');
      if (pos > 9999999999) throw Error('PDF size exceeds xref byte offset limit');
      offsets.push(pos);
      const b = bytes(ascii(`${i} 0 obj\n`), this.objects[i], ascii('\nendobj\n'));
      chunks.push(b);
      pos += b.length;
    }
    chunks.push(
      ascii(
        `xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets
          .slice(1)
          .map(x => String(x).padStart(10, '0') + ' 00000 n \n')
          .join('')}trailer\n<< /Size ${offsets.length} /Root ${root} 0 R /ID [<${settings.id}> <${settings.id}>] >>\nstartxref\n${pos}\n%%EOF\n`
      )
    );
    return bytes(...chunks);
  }
}

// --- src/writer/compile.mjs ---
const SAFE_PATH_RE = /^(?:\s*(?:[-+]?(?:\d*\.\d+|\d+)\s+){2}m|\s*(?:[-+]?(?:\d*\.\d+|\d+)\s+){2}l|\s*(?:[-+]?(?:\d*\.\d+|\d+)\s+){6}c|\s*h\b)+\s*$/;

function validateAndNormalizeLinkURL(url) {
  if (typeof url !== 'string' || !url || /[\u0000-\u001f\u007f]/.test(url)) {
    throw Error('Invalid or unsafe link URL');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw Error('Malformed link URL: ' + url);
  }
  if (!/^(https?:|mailto:)$/i.test(parsed.protocol)) {
    throw Error('Disallowed link URL scheme: ' + parsed.protocol);
  }
  return parsed.href;
}

function validateOp(o) {
  if (!o || typeof o !== 'object') throw Error('Invalid IR operation');
  if (!['fill', 'path', 'gradient', 'text', 'image', 'link', 'group'].includes(o.type)) {
    throw Error('Unsupported IR operation type: ' + o.type);
  }
  if (![o.x, o.y, o.w, o.h].every(Number.isFinite) || o.w < 0 || o.h < 0) {
    throw Error('Invalid operation geometry');
  }
  if (o.ctm && (!Array.isArray(o.ctm) || o.ctm.length !== 6 || !o.ctm.every(Number.isFinite))) {
    throw Error('Invalid operation CTM matrix');
  }
  if (o.type === 'path') {
    if (typeof o.path !== 'string' || !SAFE_PATH_RE.test(o.path)) {
      throw Error('Invalid path syntax in IR');
    }
    if (!Array.isArray(o.matrix) || o.matrix.length !== 6 || !o.matrix.every(Number.isFinite)) {
      throw Error('Invalid path matrix in IR');
    }
  } else if (o.type === 'text') {
    if (typeof o.value !== 'string' || !Number.isFinite(o.size) || o.size <= 0 || !Number.isFinite(o.baseline)) {
      throw Error('Invalid text operation in IR');
    }
  } else if (o.type === 'image') {
    if (typeof o.data !== 'string' || !Number.isFinite(o.width) || o.width <= 0 || !Number.isFinite(o.height) || o.height <= 0) {
      throw Error('Invalid image operation in IR');
    }
  } else if (o.type === 'gradient') {
    if (!Array.isArray(o.stops) || o.stops.length < 2 || !Array.isArray(o.coords) || !o.coords.every(Number.isFinite)) {
      throw Error('Invalid gradient operation in IR');
    }
  } else if (o.type === 'link') {
    validateAndNormalizeLinkURL(o.url);
  } else if (o.type === 'group') {
    if (!Array.isArray(o.ops)) throw Error('Invalid group operation in IR');
    for (const child of o.ops) validateOp(child);
  }
}

function normalizeRunningBand(spec, defaultMargin) {
  if (!spec) return null;
  const obj = typeof spec === 'string' ? { text: spec } : spec;
  if (typeof obj !== 'object' || typeof obj.text !== 'string' || !obj.text.length) {
    throw Error('Running header/footer requires a non-empty text string');
  }
  const align = obj.align ?? 'center';
  if (!['left', 'center', 'right'].includes(align)) throw Error('Invalid header/footer align: ' + align);
  const fontSize = obj.fontSize ?? 9;
  if (!Number.isFinite(fontSize) || fontSize <= 0 || fontSize > 72) throw Error('Invalid header/footer fontSize');
  const explicitFont = obj.font != null;
  const fontKey = obj.font ?? 'Helvetica';
  let rgbColor = [0.35, 0.42, 0.48];
  if (Array.isArray(obj.color) && obj.color.length >= 3 && obj.color.slice(0, 3).every(Number.isFinite)) {
    rgbColor = obj.color.slice(0, 3).map(v => Math.max(0, Math.min(1, v)));
  } else if (typeof obj.color === 'string') {
    const hexM = obj.color.trim().match(/^#([0-9a-f]{6})$/i);
    if (hexM) {
      const h = hexM[1];
      rgbColor = [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
    } else {
      const parsed = color(obj.color);
      if (parsed[3]) rgbColor = parsed.slice(0, 3);
    }
  }
  const offset = obj.offset ?? Math.max(8, defaultMargin * 0.45);
  if (!Number.isFinite(offset) || offset < 0) throw Error('Invalid header/footer offset');
  return { text: obj.text, align, fontSize, font: fontKey, explicitFont, color: rgbColor, offset, skipFirstPage: Boolean(obj.skipFirstPage) };
}

/**
 * Synchronously compile a DocumentIR into an uncompressed native PDF binary.
 *
 * @param {object} ir Captured DocumentIR.
 * @param {object} [options] PDF page, scale, standard, metadata, tagging, fontData, header, footer, and limit options.
 * @returns {object} RenderPDFResult containing bytes, blob, pages, warnings, and download().
 */
export function compilePDF(
  ir,
  {
    page = { format: 'A4', margin: 24 },
    scale = 'fit',
    strict = false,
    fontData = {},
    smartPagination = true,
    subsetFonts = true,
    standard,
    metadata,
    iccProfile,
    documentId,
    tagged = false,
    language,
    header,
    footer,
    maxPages = MAX_DEFAULT_PAGES,
    maxOperations = MAX_DEFAULT_OPS,
    _deferCompression = false
  } = {}
) {
  if (!ir || typeof ir !== 'object' || !Array.isArray(ir.ops)) {
    throw Error('Invalid IR: expected object with ops array');
  }
  if (ir.ops.length > maxOperations) throw Error('IR operation count exceeds limit');
  for (const o of ir.ops) validateOp(o);

  const settings = documentSettings({ standard, metadata, iccProfile, documentId });
  const warnings = new Set(ir.warnings || []);
  const warn = s => warnings.add(s);
  const w = new Writer();
  const catalog = w.reserve();
  const pages = w.reserve();
  const fonts = new Map();
  const alphas = new Map();
  const images = new Map();
  const shades = new Map();
  const forms = new Map();
  const embedded = new Map();

  let [pw, ph] = Array.isArray(page?.format)
    ? page.format
    : page?.format === 'Letter'
      ? [612, 792]
      : [595.28, 841.89];
  if (page?.orientation === 'landscape') [pw, ph] = [ph, pw];
  const m = page?.margin ?? 24;
  if (![pw, ph, m, ir.width, ir.height].every(Number.isFinite) || m < 0 || pw <= 2 * m || ph <= 2 * m || ir.width <= 0 || ir.height <= 0) {
    throw Error('Invalid page or source dimensions');
  }

  const factor = scale === 'native' ? 0.75 : Math.min(0.75, (pw - 2 * m) / ir.width);
  const height = (ph - 2 * m) / factor;
  const slices = pageSlices(ir, height, smartPagination, maxPages);
  const count = slices.length;
  if (count > maxPages) throw Error('Page limit exceeded');
  if (ir.width * factor > pw - 2 * m + 1e-4) warn('Horizontal overflow clipped');

  function resource(map, key, make, prefix) {
    if (!map.has(key)) map.set(key, { name: prefix + (map.size + 1), id: make() });
    return map.get(key).name;
  }

  const allTextOps = collectAtomicTextOps(ir.ops);
  const textByFont = new Map();
  for (const o of allTextOps) {
    if (!textByFont.has(o.font)) textByFont.set(o.font, []);
    textByFont.get(o.font).push(o);
  }

  const headerCfg = normalizeRunningBand(header, m);
  const footerCfg = normalizeRunningBand(footer, m);
  const fontDataKeys = Object.keys(fontData || {});
  const fontDataByLower = new Map(fontDataKeys.map(k => [familyName(k), k]));
  const resolveBandFont = cfg => {
    if (!cfg) return;
    if (Object.prototype.hasOwnProperty.call(fontData || {}, cfg.font)) return;
    const direct = fontDataByLower.get(familyName(cfg.font));
    if (direct) {
      cfg.font = direct;
      return;
    }
    if (cfg.explicitFont) {
      const target = familyName(cfg.font);
      for (const o of allTextOps) {
        if (o.font && Object.prototype.hasOwnProperty.call(fontData || {}, o.font) && families(o.fontFamily || '').includes(target)) {
          cfg.font = o.font;
          return;
        }
      }
    } else if (settings.archival && fontDataKeys.length) {
      const firstUsed = allTextOps.find(o => o.font && Object.prototype.hasOwnProperty.call(fontData || {}, o.font));
      cfg.font = firstUsed ? firstUsed.font : fontDataKeys[0];
    }
  };
  resolveBandFont(headerCfg);
  resolveBandFont(footerCfg);
  const bandText = (cfg, pageNum) =>
    cfg.text.replace(/\{page\}/g, String(pageNum)).replace(/\{pages\}/g, String(count));
  for (const cfg of [headerCfg, footerCfg]) {
    if (!cfg) continue;
    for (let i = 0; i < count; i++) {
      if (cfg.skipFirstPage && i === 0) continue;
      if (!textByFont.has(cfg.font)) textByFont.set(cfg.font, []);
      textByFont.get(cfg.font).push({ value: bandText(cfg, i + 1), font: cfg.font });
    }
  }

  for (const [key, input] of Object.entries(fontData || {})) {
    const runs = textByFont.get(key) || [];
    const values = runs.map(o => o.value);
    if (values.length) {
      // Enforce OpenType fsType embedding & subsetting permissions in ALL modes
      checkFontRights(input, subsetFonts);
      const shapedIds = runs.filter(o => o.glyphs).flatMap(o => o.glyphs.map(g => g.id));
      const f = embeddedFont(w, key, input, values, warn, subsetFonts, shapedIds);
      embedded.set(key, f);
      resource(fonts, key, () => f.id, 'F');
    }
  }

  function checkArchivalOps(opsList) {
    for (const o of opsList) {
      if (o.type === 'text' && !embedded.has(o.font)) throw Error('PDF/A requires embedded font: ' + o.font);
      if (o.type === 'image') throw Error('Archival candidate currently rejects images (color provenance unverified)');
      if (o.type === 'link') throw Error('Archival candidate currently rejects link annotations');
      if (o.type === 'group') checkArchivalOps(o.ops);
    }
  }
  if (settings.archival) {
    checkArchivalOps(ir.ops);
    for (const cfg of [headerCfg, footerCfg]) {
      if (cfg && !embedded.has(cfg.font)) throw Error('PDF/A requires embedded font: ' + cfg.font);
    }
  }

  const fnt = key => {
    if (!embedded.has(key) && !STANDARD_TYPE1_FONTS.has(key)) {
      throw Error('Unsupported unembedded Type1 font name: ' + key);
    }
    return resource(
      fonts,
      key,
      () => w.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${key} /Encoding /WinAnsiEncoding >>`),
      'F'
    );
  };
  const alpha = a => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1));
    return resource(alphas, n(clamped), () => w.add(`<< /Type /ExtGState /ca ${n(clamped)} /CA ${n(clamped)} >>`), 'G');
  };
  const img = o =>
    resource(
      images,
      o.data,
      () => {
        let bin;
        try {
          bin = Uint8Array.from(atob(o.data), c => c.charCodeAt(0));
        } catch {
          throw Error('Invalid base64 image data');
        }
        return w.stream(
          bin,
          `/Type /XObject /Subtype /Image /Width ${Math.trunc(o.width)} /Height ${Math.trunc(o.height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`
        );
      },
      'I'
    );

  const ids = Array.from({ length: count }, () => w.reserve());
  if (tagged && !ir.semantic) throw Error('Tagged output requires semantic IR from captureDOM(source,{tagged:true})');
  const tree = tagged ? w.reserve() : null;
  const marks = ids.map(() => []);
  const formMarks = [];
  const annotationMarks = [];
  const resourcesDict = () =>
    `<< /Font << ${[...fonts.values()].map(x => `/${x.name} ${x.id} 0 R`).join(' ')} >> /ExtGState << ${[...alphas.values()].map(x => `/${x.name} ${x.id} 0 R`).join(' ')} >> /XObject << ${[...images.values(), ...forms.values()].map(x => `/${x.name} ${x.id} 0 R`).join(' ')} >> /Shading << ${[...shades.values()].map(x => `/${x.name} ${x.id} 0 R`).join(' ')} >> >>`;

  function applyClipCmds(clips, cmd) {
    for (const c of clips || []) {
      const clipPath = c.path || rounded(c.x, c.y, c.w, c.h, c.radius, c.corners);
      if (c.ctm && c.invCtm) {
        cmd.push(`${c.ctm.map(n).join(' ')} cm ${clipPath} ${c.evenodd ? 'W* n' : 'W n'} ${c.invCtm.map(n).join(' ')} cm`);
      } else {
        cmd.push(clipPath + (c.evenodd ? ' W* n' : ' W n'));
      }
    }
  }

  function renderOpsIntoStream(opsList, pageIdx, top, bot, cmd, ownerBucket, ann) {
    for (const o of opsList) {
      if (o.type === 'link') {
        const cleanUrl = validateAndNormalizeLinkURL(o.url);
        let x1 = Math.max(0, o.x);
        let x2 = Math.min((pw - 2 * m) / factor, o.x + o.w);
        let y1 = Math.max(top, o.y);
        let y2 = Math.min(bot, o.y + o.h);
        for (const c of o.clips || []) {
          if (!c.ctm) {
            x1 = Math.max(x1, c.x);
            x2 = Math.min(x2, c.x + c.w);
            y1 = Math.max(y1, c.y);
            y2 = Math.min(y2, c.y + c.h);
          }
        }
        if (x2 > x1 && y2 > y1) {
          const hasOwner = tagged && o.owner != null;
          if (hasOwner && (!Number.isInteger(o.owner) || o.owner < 0 || o.owner >= ir.semantic.nodes.length)) {
            throw Error('Invalid link semantic owner');
          }
          const annotEntry = {
            rectStr: [m + x1 * factor, ph - m - (y2 - top) * factor, m + x2 * factor, ph - m - (y1 - top) * factor].map(n).join(' '),
            urlHex: hex(ascii(cleanUrl)),
            contentsHex: utf16hex(o.label || cleanUrl),
            owner: hasOwner ? o.owner : null,
            page: pageIdx,
            id: w.reserve()
          };
          ann.push(annotEntry);
        }
        continue;
      }

      // Prevent duplicate text extraction / duplicate MCIDs when an oversized/unsmart-sliced text op crosses a page boundary
      const isSecondaryBoundarySlice = o.type === 'text' && o.y < top - 0.5 && o.y + o.h / 2 < top;
      if (isSecondaryBoundarySlice) continue;

      if (o.type === 'group') {
        const groupSubOps = o.ops.filter(sub => sub.y + sub.h > top && sub.y < bot);
        if (!groupSubOps.length) continue;
        const formCmd = [];
        const formOwners = [];
        renderOpsIntoStream(groupSubOps, pageIdx, top, bot, formCmd, formOwners, ann);
        if (!formCmd.length) continue;

        const formStreamId = w.reserve();
        const formName = 'Fm' + (forms.size + 1);
        forms.set(formStreamId, { name: formName, id: formStreamId, top, bot, o, formCmd, formOwners, pageIdx });

        if (tagged && !formOwners.length) cmd.push('/Artifact BMC');
        cmd.push('q');
        applyClipCmds(o.clips, cmd);
        cmd.push(`/${alpha(o.opacity ?? 1)} gs /${formName} Do`);
        cmd.push('Q');
        if (tagged && !formOwners.length) cmd.push('EMC');
        continue;
      }

      if (tagged && o.owner != null && (!Number.isInteger(o.owner) || o.owner < 0 || o.owner >= ir.semantic.nodes.length)) {
        throw Error('Invalid operation semantic owner');
      }
      const mark =
        tagged &&
        (o.type === 'text' || o.type === 'image' || (o.type === 'path' && ir.semantic.nodes[o.owner]?.role === 'Figure')) &&
        o.owner != null;

      if (tagged) {
        if (mark) {
          const mcid = ownerBucket.push(o.owner) - 1;
          cmd.push(`/${ir.semantic.nodes[o.owner].role} << /MCID ${mcid} >> BDC`);
        } else {
          cmd.push('/Artifact BMC');
        }
      }

      cmd.push('q');
      applyClipCmds(o.clips, cmd);
      if (o.ctm && o.type !== 'path') cmd.push(`${o.ctm.map(n).join(' ')} cm`);

      const bx = o.ctm ? o.lx ?? 0 : o.x;
      const by = o.ctm ? o.ly ?? 0 : o.y;
      const bw = o.ctm ? o.lw ?? o.w : o.w;
      const bh = o.ctm ? o.lh ?? o.h : o.h;

      cmd.push(`/${alpha((o.opacity ?? 1) * (o.color?.[3] ?? 1))} gs`);

      if (o.type === 'fill') {
        cmd.push(`${rgb(o.color)} rg ${rounded(bx, by, bw, bh, o.radius, o.corners)} f`);
      } else if (o.type === 'path') {
        cmd.push(`${o.matrix.map(n).join(' ')} cm`);
        if (o.fill?.[3]) {
          cmd.push(`/${alpha((o.opacity ?? 1) * o.fill[3] * (o.fillOpacity ?? 1))} gs ${rgb(o.fill)} rg ${o.path} ${o.evenodd ? 'f*' : 'f'}`);
        }
        if (o.stroke?.[3] && o.strokeWidth) {
          cmd.push(
            `/${alpha((o.opacity ?? 1) * o.stroke[3] * (o.strokeOpacity ?? 1))} gs ${rgb(o.stroke)} RG ${n(o.strokeWidth)} w ${o.lineCap || 0} J ${o.lineJoin || 0} j [${(o.dash || []).map(n).join(' ')}] ${n(o.dashOffset || 0)} d ${o.path} S`
          );
        }
      } else if (o.type === 'gradient') {
        const sh = resource(shades, JSON.stringify({ kind: o.kind, stops: o.stops, coords: o.coords }), () => shading(w, o), 'S');
        cmd.push(`${rounded(bx, by, bw, bh, o.radius, o.corners)} W n /${sh} sh`);
      } else if (o.type === 'text' && o.glyphs && embedded.has(o.font)) {
        const f = embedded.get(o.font);
        cmd.push(`/Span << /ActualText <FEFF${utf16hex(o.value)}> >> BDC`);
        for (const g of o.glyphs) {
          cmd.push(`${rgb(o.color)} rg BT /${fnt(o.font)} ${n(o.size)} Tf 1 0 0 -1 ${n(bx + g.x)} ${n(o.baseline - g.y)} Tm <${f.encodeGlyph(g.id)}> Tj ET`);
        }
        cmd.push('EMC');
      } else if (o.type === 'text') {
        const h = embedded.has(o.font) ? embedded.get(o.font).encode(o.value) : textHex(o.value, warn);
        cmd.push(`${rgb(o.color)} rg BT /${fnt(o.font)} ${n(o.size)} Tf 1 0 0 -1 ${n(bx)} ${n(o.baseline)} Tm <${h}> Tj ET`);
      } else if (o.type === 'image') {
        cmd.push(`${n(bw)} 0 0 ${n(-bh)} ${n(bx)} ${n(by + bh)} cm /${img(o)} Do`);
      }

      cmd.push('Q');
      if (tagged) cmd.push('EMC');
    }
  }

  const pageOps = indexPageOperations(ir.ops, slices);
  const pageDrafts = [];

  for (let i = 0; i < count; i++) {
    const [top, bot] = slices[i];
    const cmd = [
      `q ${n(factor)} 0 0 ${n(-factor)} ${n(m)} ${n(ph - m + top * factor)} cm`,
      `0 ${n(top)} ${n((pw - 2 * m) / factor)} ${n(bot - top)} re W n`
    ];
    const ann = [];
    renderOpsIntoStream(pageOps[i], i, top, bot, cmd, marks[i], ann);
    cmd.push('Q');

    // Optional opt-in running header & footer in PDF page coordinates
    for (const [kind, cfg] of [['Header', headerCfg], ['Footer', footerCfg]]) {
      if (!cfg || (cfg.skipFirstPage && i === 0)) continue;
      const label = bandText(cfg, i + 1);
      const estWidth = label.length * cfg.fontSize * 0.52;
      const bx =
        cfg.align === 'left'
          ? m
          : cfg.align === 'right'
            ? Math.max(m, pw - m - estWidth)
            : Math.max(m, (pw - estWidth) / 2);
      const by = kind === 'Header' ? ph - cfg.offset - cfg.fontSize * 0.8 : cfg.offset;
      const encoded = embedded.has(cfg.font) ? embedded.get(cfg.font).encode(label) : textHex(label, warn);
      if (tagged) cmd.push(`/Artifact << /Type /Pagination /Subtype /${kind} >> BDC`);
      cmd.push(
        `q /${alpha(1)} gs ${rgb(cfg.color)} rg BT /${fnt(cfg.font)} ${n(cfg.fontSize)} Tf 1 0 0 1 ${n(bx)} ${n(by)} Tm <${encoded}> Tj ET Q`
      );
      if (tagged) cmd.push('EMC');
    }

    const stream = w.stream(ascii(cmd.join('\n')));
    pageDrafts.push({ i, stream, ann });
  }

  // Finalize Form XObject transparency groups now that all shared resources & StructParents keys are known
  const resDictStr = resourcesDict();
  for (const [, fm] of forms) {
    let spEntry = '';
    if (tagged && fm.formOwners.length) {
      const key = count + formMarks.length;
      formMarks.push({ key, owners: fm.formOwners, page: fm.pageIdx, streamId: fm.id });
      spEntry = `/StructParents ${key}`;
    }
    const bbox = [
      Math.min(0, fm.o.x) - 4,
      Math.min(fm.top, fm.o.y) - 4,
      Math.max((pw - 2 * m) / factor, fm.o.x + fm.o.w) + 4,
      Math.max(fm.bot, fm.o.y + fm.o.h) + 4
    ].map(n).join(' ');
    const dict = `/Type /XObject /Subtype /Form /BBox [${bbox}] /Group << /Type /Group /S /Transparency /CS /DeviceRGB /I true >> /Resources ${resDictStr} ${spEntry}`;
    const data = ascii(fm.formCmd.join('\n'));
    w.writeStream(fm.id, data, dict);
    w.streams.push({ id: fm.id, data, dict });
  }

  // Finalize Link annotations & Page objects
  for (const { i, stream, ann } of pageDrafts) {
    const annotIds = [];
    for (const a of ann) {
      const key = a.owner !== null ? count + formMarks.length + annotationMarks.length : null;
      w.set(
        a.id,
        `<< /Type /Annot /Subtype /Link /F 4 /Rect [${a.rectStr}] /Border [0 0 0] /Contents <FEFF${a.contentsHex}> /A << /S /URI /URI <${a.urlHex}> >> ${key !== null ? `/StructParent ${key}` : ''} >>`
      );
      annotIds.push(a.id);
      if (key !== null) annotationMarks.push({ key, owner: a.owner, page: a.page, annot: a.id });
    }
    w.set(
      ids[i],
      `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${n(pw)} ${n(ph)}] /Resources ${resDictStr} /Contents ${stream} 0 R /Group << /Type /Group /S /Transparency /CS /DeviceRGB >> ${annotIds.length ? `/Annots [${annotIds.map(x => x + ' 0 R').join(' ')}]` : ''} ${tagged ? `/StructParents ${i} /Tabs /S` : ''} >>`
    );
  }

  w.set(pages, `<< /Type /Pages /Count ${ids.length} /Kids [${ids.map(x => x + ' 0 R').join(' ')}] >>`);
  const xmpId = w.stream(ascii(settings.xmp), '/Type /Metadata /Subtype /XML');
  let intent = '';
  if (settings.profile) {
    const icc = w.stream(settings.profile, '/N 3 /Alternate /DeviceRGB');
    const oi = w.add(
      `<< /Type /OutputIntent /S /GTS_PDFA1 /OutputConditionIdentifier (Custom RGB) /Info (Caller supplied RGB profile) /DestOutputProfile ${icc} 0 R >>`
    );
    intent = `/OutputIntents [${oi} 0 R]`;
  }
  if (tagged) writeStructure(w, ir.semantic, tree, ids, marks, annotationMarks, formMarks);
  const lang = language || ir.semantic?.lang;
  w.set(
    catalog,
    `<< /Type /Catalog /Pages ${pages} 0 R /Metadata ${xmpId} 0 R ${intent} ${tagged ? `/MarkInfo << /Marked true >> /StructTreeRoot ${tree} 0 R /ViewerPreferences << /DisplayDocTitle true >> ${lang ? '/Lang <FEFF' + utf16hex(lang) + '>' : ''}` : ''} >>`
  );

  if ((strict || settings.archival) && warnings.size) throw Error([...warnings].join('; '));

  const finish = () => {
    const data = w.finish(catalog, settings);
    return {
      standard: settings.standard,
      conformanceVerified: false,
      tagged,
      accessibilityWarnings: tagged ? [...(ir.semantic.issues || []).filter(x => x !== 'Document language missing' || !lang)] : [],
      bytes: data,
      blob: new Blob([data], { type: 'application/pdf' }),
      warnings: [...warnings],
      pages: count,
      download(name = 'document.pdf') {
        if (typeof document === 'undefined') throw Error('download() requires a browser document');
        const url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    };
  };
  return _deferCompression ? w.compress().then(finish) : finish();
}

/**
 * Asynchronously compile a DocumentIR into a native PDF binary, applying Flate compression
 * via CompressionStream when available and beneficial.
 *
 * @param {object} ir Captured DocumentIR.
 * @param {object} [options] Compile options plus compress (default true).
 * @returns {Promise<object>} RenderPDFResult.
 */
export async function compilePDFAsync(ir, { compress = true, ...options } = {}) {
  if (!ir || typeof ir !== 'object' || !Array.isArray(ir.ops)) {
    throw Error('Invalid IR: expected object with ops array');
  }
  if (compress && !globalThis.CompressionStream) {
    ir = { ...ir, warnings: [...(ir.warnings || []), 'CompressionStream unavailable; writing uncompressed PDF'] };
    compress = false;
  }
  return compilePDF(ir, { ...options, _deferCompression: compress });
}

/**
 * End-to-end browser-native compilation pipeline: captureDOM -> resolveFonts -> optional shapeIR -> compilePDFAsync.
 *
 * @param {object} options RenderPDFOptions including source Element, page layout, fonts, standard, and optional WASM adapters.
 * @returns {Promise<object>} RenderPDFResult.
 */
export async function renderPDF({
  source,
  viewport,
  page,
  scale,
  strict = false,
  fontData,
  smartPagination,
  subsetFonts = true,
  autoFonts = true,
  fetchFont,
  compress = true,
  woff2Decoder,
  shaper,
  harfbuzz,
  woff2,
  fallbackFonts = [],
  standard,
  metadata,
  iccProfile,
  documentId,
  tagged = false,
  language,
  header,
  footer,
  maxPages,
  maxOperations
} = {}) {
  if (!shaper && harfbuzz) shaper = createHarfBuzzShaper(await harfbuzz);
  if (!woff2Decoder && woff2) woff2Decoder = createWOFF2Decoder(await woff2);
  if (!source?.ownerDocument?.defaultView) throw Error('source must be a rendered DOM element');
  if (viewport) {
    if (!Number.isFinite(viewport.width) || viewport.width <= 0 || (viewport.height != null && (!Number.isFinite(viewport.height) || viewport.height <= 0))) {
      throw Error('Invalid viewport dimensions');
    }
    if (
      source.ownerDocument.defaultView.innerWidth !== viewport.width ||
      (viewport.height != null && source.ownerDocument.defaultView.innerHeight !== viewport.height)
    ) {
      throw Error('Viewport mismatch: render source in an iframe of the requested dimensions first');
    }
  }
  const ir = await captureDOM(source, { shapeRuns: !!shaper, tagged, maxOperations });
  const resolved = await resolveFonts(ir, source.ownerDocument, {
    fontData,
    autoFonts,
    fetchFont,
    woff2Decoder,
    fallbackFonts
  });
  if (shaper) await shapeIR(ir, resolved, shaper);
  return compilePDFAsync(ir, {
    page,
    scale,
    strict,
    fontData: resolved,
    smartPagination,
    subsetFonts,
    compress,
    standard,
    metadata,
    iccProfile,
    documentId,
    tagged,
    language,
    header,
    footer,
    maxPages,
    maxOperations
  });
}

