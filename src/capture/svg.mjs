
import { n, color, rect, px } from '../util/binary.mjs';
import { KAPPA, roundedCorners } from '../util/geometry.mjs';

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

export { svgCapture };
