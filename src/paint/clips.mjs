
import { n } from '../util/binary.mjs';
import { KAPPA, rounded } from '../util/geometry.mjs';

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

export { cssClip };
