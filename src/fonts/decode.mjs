
import { MAX_FONT_BYTES, toUint8, codec } from '../util/binary.mjs';
import { parseTTF } from './parse.mjs';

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
