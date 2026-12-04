
import { n } from './binary.mjs';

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

export { KAPPA, parseCornerRadius, normalizeRadii, roundedCorners, rounded };
