
import { ascii, h4, MAX_FONT_BYTES } from '../util/binary.mjs';
import { parseTTF, isIgnorableFormatChar } from './parse.mjs';
import { subsetTrueType } from './subset.mjs';
import { decodeFont } from './decode.mjs';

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

export { familyName, discoverFaces, families, rangeCovers, weightDistance, embeddedFont };
