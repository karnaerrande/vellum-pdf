
const IDENTITY_CTM = [1, 0, 0, 1, 0, 0];
const isIdentityLinear = m =>
  Math.abs(m[0] - 1) < 1e-7 && Math.abs(m[1]) < 1e-7 && Math.abs(m[2]) < 1e-7 && Math.abs(m[3] - 1) < 1e-7;

function mulLinear(p, q) {
  return [
    p[0] * q[0] + p[2] * q[1],
    p[1] * q[0] + p[3] * q[1],
    p[0] * q[2] + p[2] * q[3],
    p[1] * q[2] + p[3] * q[3]
  ];
}

function invertCTM(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  const invDet = 1 / det;
  const a = m[3] * invDet;
  const b = -m[1] * invDet;
  const c = -m[2] * invDet;
  const d = m[0] * invDet;
  const e = -(a * m[4] + c * m[5]);
  const f = -(b * m[4] + d * m[5]);
  return [a, b, c, d, e, f];
}

function applyPoint(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function parseCSSTransform(transformStr) {
  if (!transformStr || transformStr === 'none') return { kind: 'none', linear: [1, 0, 0, 1] };
  let m = transformStr.match(/^matrix\(([^)]+)\)$/);
  if (m) {
    const v = m[1].split(',').map(Number);
    if (v.length === 6 && v.every(Number.isFinite)) {
      const det = v[0] * v[3] - v[1] * v[2];
      if (Math.abs(det) < 1e-9) return { kind: 'degenerate' };
      return { kind: '2d', linear: [v[0], v[1], v[2], v[3]] };
    }
  }
  m = transformStr.match(/^matrix3d\(([^)]+)\)$/);
  if (m) {
    const v = m[1].split(',').map(Number);
    if (v.length === 16 && v.every(Number.isFinite)) {
      const is2D =
        Math.abs(v[2]) < 1e-7 &&
        Math.abs(v[3]) < 1e-7 &&
        Math.abs(v[6]) < 1e-7 &&
        Math.abs(v[7]) < 1e-7 &&
        Math.abs(v[8]) < 1e-7 &&
        Math.abs(v[9]) < 1e-7 &&
        Math.abs(v[10] - 1) < 1e-7 &&
        Math.abs(v[11]) < 1e-7 &&
        Math.abs(v[14]) < 1e-7 &&
        Math.abs(v[15] - 1) < 1e-7;
      if (is2D) {
        const det = v[0] * v[5] - v[1] * v[4];
        if (Math.abs(det) < 1e-9) return { kind: 'degenerate' };
        return { kind: '2d', linear: [v[0], v[1], v[4], v[5]] };
      }
      return { kind: '3d' };
    }
  }
  return { kind: 'unsupported' };
}

export { IDENTITY_CTM, isIdentityLinear, mulLinear, invertCTM, applyPoint, parseCSSTransform };
