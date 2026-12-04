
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

export {
  enc, n, ascii, bytes, hex, h4, wellFormedString, utf16hex,
  textHex, color, rgb, rect, px, STANDARD_TYPE1_FONTS, font,
  MAX_FONT_BYTES, MAX_DEFAULT_OPS, MAX_DEFAULT_PAGES, MAX_DOM_DEPTH,
  toUint8, codec
};
