
import { toUint8 } from '../util/binary.mjs';
import { parseTTF } from '../fonts/parse.mjs';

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
