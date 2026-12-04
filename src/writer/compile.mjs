
import {
  n, ascii, hex, utf16hex, textHex, color, rgb,
  STANDARD_TYPE1_FONTS, MAX_DEFAULT_OPS, MAX_DEFAULT_PAGES
} from '../util/binary.mjs';
import { rounded } from '../util/geometry.mjs';
import { checkFontRights } from '../fonts/rights.mjs';
import { embeddedFont, resolveFonts, familyName, families } from '../fonts/resolve.mjs';
import { createWOFF2Decoder } from '../fonts/decode.mjs';
import { shading } from '../paint/gradients.mjs';
import { collectAtomicTextOps, pageSlices, indexPageOperations } from '../layout/pagination.mjs';
import { captureDOM } from '../capture/dom.mjs';
import { shapeIR, createHarfBuzzShaper } from '../shaping/harfbuzz.mjs';
import { documentSettings } from './standards.mjs';
import { writeStructure } from './structure.mjs';
import { Writer } from './writer.mjs';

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
