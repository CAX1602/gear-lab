import { DXF_TEMPLATE } from './dxf-template.js';
import { involuteAngle } from './gear-geometry.js';

const TAU = Math.PI * 2;
const DEG = 180 / Math.PI;

function fmt(v) {
  if (!Number.isFinite(v)) throw new Error('DXF 坐标含非有限数');
  if (Math.abs(v) < 1e-9) return '0.0';
  const s = v.toFixed(10);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '.0') : `${s}.0`;
}

function polar(r, angle) {
  return { x: r * Math.cos(angle), y: r * Math.sin(angle) };
}

function degNorm(rad) {
  const deg = ((rad * DEG) % 360 + 360) % 360;
  return deg === 360 ? 0 : deg;
}

function basisVector(u, knots, p, count) {
  const end = knots[count];
  if (u >= end) {
    const arr = new Array(count).fill(0);
    arr[count - 1] = 1;
    return arr;
  }
  let b = new Array(count + p);
  for (let i = 0; i < count + p; i++) b[i] = knots[i] <= u && u < knots[i + 1] ? 1 : 0;
  for (let d = 1; d <= p; d++) {
    const next = new Array(count + p - d).fill(0);
    for (let i = 0; i < next.length; i++) {
      const d1 = knots[i + d] - knots[i];
      const d2 = knots[i + d + 1] - knots[i + 1];
      const left = d1 > 0 ? ((u - knots[i]) / d1) * b[i] : 0;
      const right = d2 > 0 ? ((knots[i + d + 1] - u) / d2) * b[i + 1] : 0;
      next[i] = left + right;
    }
    b = next;
  }
  return b;
}

function solveLinear(A, Bx, By) {
  const n = A.length;
  const m = A.map((row, i) => [...row, Bx[i], By[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    }
    if (pivot !== col) [m[col], m[pivot]] = [m[pivot], m[col]];
    const div = m[col][col];
    if (Math.abs(div) < 1e-14) throw new Error('样条插值矩阵奇异');
    for (let c = col; c < n + 2; c++) m[col][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col];
      if (f === 0) continue;
      for (let c = col; c < n + 2; c++) m[r][c] -= f * m[col][c];
    }
  }
  return m.map((row) => ({ x: row[n], y: row[n + 1] }));
}

export function interpolateCubicBSpline(points) {
  const N = points.length;
  if (N < 4) throw new Error('三次样条至少需要 4 个采样点');
  const p = 3;
  const t = [0];
  for (let i = 1; i < N; i++) t.push(t[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const total = t[N - 1];
  for (let i = 0; i < N; i++) t[i] = total > 1e-12 ? t[i] / total : i / (N - 1);
  t[0] = 0;
  t[N - 1] = 1;

  const knots = [0, 0, 0, 0];
  const n = N - 1;
  for (let j = 2; j < n - p + 2; j++) knots.push(t[j]);
  knots.push(1, 1, 1, 1);

  const A = t.map((u) => basisVector(u, knots, p, N));
  const controlPoints = solveLinear(A, points.map((q) => q.x), points.map((q) => q.y));
  controlPoints[0] = { x: points[0].x, y: points[0].y };
  controlPoints[N - 1] = { x: points[N - 1].x, y: points[N - 1].y };
  return { degree: p, knots, controlPoints, params: t.slice(), samplePoints: points.map((q) => ({ x: q.x, y: q.y })) };
}

export function evalBSpline(spline, u) {
  const { degree: p, knots, controlPoints } = spline;
  const count = controlPoints.length;
  const basis = basisVector(u, knots, p, count);
  let x = 0;
  let y = 0;
  for (let i = 0; i < count; i++) {
    x += basis[i] * controlPoints[i].x;
    y += basis[i] * controlPoints[i].y;
  }
  return { x, y };
}

export function buildInvoluteSamples(m, count = 9) {
  const { teeth: z, rp, rb, ra, rf, alpha, backlash } = m;
  const invAlpha = involuteAngle(alpha);
  const psiP = Math.PI / (2 * z) - backlash / (4 * rp);
  const rStart = Math.max(rf, rb);
  const minTipPsi = Math.max(1e-4, Math.min(psiP * 0.35, (Math.PI / z) * 0.06));
  const psiAt = (r) => {
    const ar = Math.acos(Math.min(1, rb / Math.max(r, rb)));
    return psiP + invAlpha - involuteAngle(ar);
  };
  const radii = [];
  const psis = [];
  for (let i = 0; i < count; i++) {
    const r = rStart + ((ra - rStart) * i) / (count - 1);
    const prev = i === 0 ? Infinity : psis[i - 1];
    const psi = Math.min(prev, Math.max(minTipPsi, psiAt(r)));
    radii.push(r);
    psis.push(psi);
  }
  return { rStart, radii, psis, psiBase: psis[0], psiA: psis[psis.length - 1], psiRoot: psis[0] };
}

function lineEnt(a, b) {
  return { kind: 'LINE', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
}
function arcEnt(r, startAngle, endAngle) {
  return { kind: 'ARC', c: { x: 0, y: 0 }, r, startAngle, endAngle };
}
function circleEnt(r) {
  return { kind: 'CIRCLE', c: { x: 0, y: 0 }, r };
}
function splineEnt(samplePts) {
  const spline = interpolateCubicBSpline(samplePts);
  return { kind: 'SPLINE', spline, a: samplePts[0], b: samplePts[samplePts.length - 1] };
}

export function buildCadSketchEntities(profile) {
  const m = profile.metrics;
  const outer = [];
  const innerLoops = [];
  const inv = buildInvoluteSamples(m, 9);
  const { rStart, psiBase, psiA, psiRoot } = inv;

  for (let k = 0; k < m.teeth; k++) {
    const theta = (k * TAU) / m.teeth;
    const rootLeft = polar(m.rf, theta - psiRoot);

    if (m.rf < rStart) {
      const baseLeft = polar(rStart, theta - psiBase);
      outer.push(lineEnt(rootLeft, baseLeft));
    }

    const leftSamples = inv.radii.map((r, i) => polar(r, theta - inv.psis[i]));
    leftSamples[0] = m.rf < rStart ? polar(rStart, theta - psiBase) : rootLeft;
    outer.push(splineEnt(leftSamples));

    const tipLeft = polar(m.ra, theta - psiA);
    const tipRight = polar(m.ra, theta + psiA);
    outer.push(arcEnt(m.ra, theta - psiA, theta + psiA));

    const rightSamples = inv.radii.map((r, i) => polar(r, theta + inv.psis[i])).reverse();
    rightSamples[0] = tipRight;
    const rightEnd = polar(rStart, theta + psiBase);
    rightSamples[rightSamples.length - 1] = rightEnd;
    outer.push(splineEnt(rightSamples));

    if (m.rf < rStart) {
      const rootRight = polar(m.rf, theta + psiRoot);
      outer.push(lineEnt(rightEnd, rootRight));
    }

    outer.push(arcEnt(m.rf, theta + psiRoot, theta + TAU / m.teeth - psiRoot));
  }

  if (m.keyway) {
    const rBore = m.rBore;
    const gamma = Math.asin(Math.min(0.85, m.keyHalf / rBore));
    const aR = Math.PI / 2 - gamma;
    const aL = Math.PI / 2 + gamma;
    const pR = polar(rBore, aR);
    const pL = polar(rBore, aL);
    const pTR = { x: m.keyHalf, y: m.keyTop };
    const pTL = { x: -m.keyHalf, y: m.keyTop };
    innerLoops.push([
      lineEnt(pR, pTR),
      lineEnt(pTR, pTL),
      lineEnt(pTL, pL),
      arcEnt(rBore, aL, aR + TAU)
    ]);
  } else {
    innerLoops.push([circleEnt(m.rBore)]);
  }

  if (m.effectiveSpokes > 0 && m.spokeFit) {
    const n = m.effectiveSpokes;
    const pitch = TAU / n;
    const rIn = m.hubOuter;
    const rOut = m.rimInner;
    for (let j = 0; j < n; j++) {
      const phi = (j + 0.5) * pitch;
      const aInLo = phi - m.spokeFit.betaIn;
      const aInHi = phi + m.spokeFit.betaIn;
      const aOutLo = phi - m.spokeFit.betaOut;
      const aOutHi = phi + m.spokeFit.betaOut;
      const iLo = polar(rIn, aInLo);
      const oLo = polar(rOut, aOutLo);
      const oHi = polar(rOut, aOutHi);
      const iHi = polar(rIn, aInHi);
      innerLoops.push([
        lineEnt(iLo, oLo),
        arcEnt(rOut, aOutLo, aOutHi),
        lineEnt(oHi, iHi),
        arcEnt(rIn, aInLo, aInHi)
      ]);
    }
  }

  return { outer, innerLoops, inv };
}

function entStart(e) {
  if (e.kind === 'LINE') return e.a;
  if (e.kind === 'SPLINE') return e.spline.controlPoints[0];
  if (e.kind === 'ARC') return polar(e.r, e.startAngle);
  return null;
}

function entEnd(e) {
  if (e.kind === 'LINE') return e.b;
  if (e.kind === 'SPLINE') return e.spline.controlPoints[e.spline.controlPoints.length - 1];
  if (e.kind === 'ARC') return polar(e.r, e.endAngle);
  return null;
}

export function serializeDXFEntities(entities) {
  let handle = parseInt(DXF_TEMPLATE.baseMaxHandleHex, 16) + 1;
  const out = [];
  for (const e of entities) {
    const h = (handle++).toString(16).toUpperCase();
    out.push('0', e.kind, '5', h, '330', DXF_TEMPLATE.ownerHandle, '100', 'AcDbEntity', '8', '0');
    if (e.kind === 'LINE') {
      out.push('100', 'AcDbLine', '10', fmt(e.a.x), '20', fmt(e.a.y), '30', '0.0', '11', fmt(e.b.x), '21', fmt(e.b.y), '31', '0.0');
    } else if (e.kind === 'ARC') {
      out.push(
        '100', 'AcDbCircle', '10', fmt(e.c.x), '20', fmt(e.c.y), '30', '0.0', '40', fmt(e.r),
        '100', 'AcDbArc', '50', fmt(degNorm(e.startAngle)), '51', fmt(degNorm(e.endAngle))
      );
    } else if (e.kind === 'CIRCLE') {
      out.push('100', 'AcDbCircle', '10', fmt(e.c.x), '20', fmt(e.c.y), '30', '0.0', '40', fmt(e.r));
    } else if (e.kind === 'SPLINE') {
      const s = e.spline;
      out.push('100', 'AcDbSpline', '70', '8', '71', String(s.degree), '72', String(s.knots.length), '73', String(s.controlPoints.length), '74', '0');
      for (const k of s.knots) out.push('40', fmt(k));
      for (const p of s.controlPoints) out.push('10', fmt(p.x), '20', fmt(p.y), '30', '0.0');
    }
  }
  const prefix = DXF_TEMPLATE.prefix.replace(/\$HANDSEED\n5\n[0-9A-F]+\n/, `$HANDSEED\n5\n${handle.toString(16).toUpperCase()}\n`);
  return prefix + out.join('\n') + (out.length ? '\n' : '') + DXF_TEMPLATE.suffix;
}

export function buildGearDXF(profile) {
  const m = profile.metrics;
  const { outer, innerLoops, inv } = buildCadSketchEntities(profile);
  const entities = [...outer, ...innerLoops.flat()];
  const text = serializeDXFEntities(entities);

  const counts = { LINE: 0, ARC: 0, CIRCLE: 0, SPLINE: 0 };
  for (const e of entities) counts[e.kind]++;

  const loops = [outer, ...innerLoops];
  const loopGaps = [];
  for (const loop of loops) {
    if (loop.length === 1 && loop[0].kind === 'CIRCLE') {
      loopGaps.push(0);
      continue;
    }
    // Undirected degree check for every segment endpoint (ARC endpoints computed by trig, tolerance 1e-6 mm)
    const pts = [];
    for (const e of loop) {
      if (e.kind === 'CIRCLE') continue;
      pts.push(entStart(e), entEnd(e));
    }
    let maxGap = 0;
    for (let i = 0; i < pts.length; i++) {
      let best = Infinity;
      for (let j = 0; j < pts.length; j++) {
        if (i === j) continue;
        best = Math.min(best, Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y));
      }
      maxGap = Math.max(maxGap, best);
    }
    loopGaps.push(maxGap);
  }

  return {
    text,
    meta: {
      entityCount: entities.length,
      counts,
      loopCount: loops.length,
      maxEndpointGapMm: Math.max(...loopGaps, 0),
      outerEntityCount: outer.length,
      toothCount: m.teeth,
      module: m.module,
      helixAngle: m.helixAngle,
      pressureAngle: m.pressureAngle,
      thickness: m.thickness,
      pitchDiameter: m.rp * 2,
      outerDiameter: m.ra * 2,
      boreDiameter: m.bore,
      effectiveSpokes: m.effectiveSpokes,
      lead: m.lead,
      leftSamples: inv.radii.map((r, i) => polar(r, inv.psis[i] * -1)),
      invParams: inv
    }
  };
}
