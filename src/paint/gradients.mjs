
import { color, rgb, n } from '../util/binary.mjs';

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

export { gradient, radialGradient, shading };
