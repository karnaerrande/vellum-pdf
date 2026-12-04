
import { color, rect, px, font, MAX_DEFAULT_OPS, MAX_DOM_DEPTH } from '../util/binary.mjs';
import { parseCornerRadius, roundedCorners, rounded } from '../util/geometry.mjs';
import { IDENTITY_CTM, isIdentityLinear, mulLinear, invertCTM, applyPoint, parseCSSTransform } from './transforms.mjs';
import { gradient } from '../paint/gradients.mjs';
import { cssClip } from '../paint/clips.mjs';
import { svgCapture } from './svg.mjs';
import { resolveListMarker, semanticCapture } from './semantic.mjs';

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

export { segmentLineForShaping };
