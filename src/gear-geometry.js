const TAU = Math.PI * 2;

export function involuteAngle(alphaRad) {
  return Math.tan(alphaRad) - alphaRad;
}

export function computeMetrics(raw) {
  const teeth = Math.max(6, Math.round(raw.teeth));
  const module = Number(raw.module);
  const pressureAngle = Number(raw.pressureAngle);
  const helixAngle = Math.max(-30, Math.min(30, Number(raw.helixAngle) || 0));
  const thickness = Number(raw.thickness);
  const beta = (helixAngle * Math.PI) / 180;
  const alphaN = (pressureAngle * Math.PI) / 180;
  const alpha = Math.atan(Math.tan(alphaN) / Math.cos(beta));
  const transverseModule = module / Math.cos(beta);
  const rp = (transverseModule * teeth) / 2;
  const rb = rp * Math.cos(alpha);
  const ra = rp + module;
  const rf = rp - 1.25 * module;
  const twistPerMm = Math.tan(beta) / rp;
  const axialPitch = Math.abs(Math.sin(beta)) > 1e-8 ? (Math.PI * module) / Math.abs(Math.sin(beta)) : Infinity;
  const overlapAxial = Number.isFinite(axialPitch) ? thickness / axialPitch : 0;
  const boreMax = Math.max(6, Math.floor(rf * 1.12));
  const bore = Math.min(boreMax, Math.max(6, Math.round(Number(raw.bore))));
  const boreRequested = Number(raw.bore);
  const boreClamped = bore !== boreRequested;
  const keyway = Boolean(raw.keyway);
  const rBore = bore / 2;
  const keyHalf = keyway ? Math.min(module * 1.05, rBore * 0.38) : 0;
  const yj = Math.sqrt(Math.max(0, rBore * rBore - keyHalf * keyHalf));
  const keyTop = keyway ? yj + keyHalf * 0.85 : rBore;
  const hubOuter = Math.max(
    rBore * 1.65,
    keyTop + Math.max(2.4, module * 0.75),
    rf * 0.28
  );
  const rimInner = rf - Math.max(module * 1.9, rf * 0.12);
  const span = rimInner - hubOuter;
  const spokeWidth = Math.max(module * 1.5, rf * 0.085);
  const pad = Math.max(0.2, Math.min(module * 0.45, Math.max(0, span) * 0.1));
  const rawSpokes = Math.max(0, Math.round(Number(raw.spokes)));
  const requestedSpokes = rawSpokes === 0 ? 0 : Math.max(3, Math.min(8, rawSpokes));

  function spokeFit(n) {
    if (n === 0) return { fits: true, n: 0, betaIn: 0, betaOut: 0 };
    const pitch = TAU / n;
    const betaAt = (r) =>
      pitch / 2 - Math.asin(Math.min(0.94, (spokeWidth / 2 + pad) / Math.max(0.1, r)));
    const betaIn = betaAt(hubOuter);
    const betaOut = betaAt(rimInner);
    const fits =
      span >= Math.max(module * 2.0, rf * 0.12) &&
      betaIn >= pitch * 0.13 &&
      betaOut >= pitch * 0.13 &&
      hubOuter < rimInner;
    return { fits, n, betaIn, betaOut };
  }

  const candidates = requestedSpokes === 0
    ? [0]
    : Array.from(new Set([requestedSpokes, 8, 7, 6, 5, 4, 3]))
        .filter((n) => n <= requestedSpokes)
        .sort((a, b) => b - a);
  let spokeChoice = spokeFit(0);
  for (const n of candidates) {
    const fit = spokeFit(n);
    if (fit.fits) {
      spokeChoice = fit;
      break;
    }
  }
  const effectiveSpokes = spokeChoice.fits ? spokeChoice.n : 0;
  const spokesAdjusted = effectiveSpokes !== requestedSpokes;
  const zMin = Math.max(1, Math.ceil((2 * Math.cos(beta)) / Math.sin(alpha) ** 2 - 1e-9));
  const spokesNormalized = requestedSpokes !== rawSpokes;
  const handLabel = helixAngle > 0 ? '右旋' : helixAngle < 0 ? '左旋' : '直齿';

  return {
    teeth,
    module,
    transverseModule,
    pressureAngle,
    helixAngle,
    handLabel,
    beta,
    alphaN,
    alphaT: alpha,
    alpha,
    thickness,
    rp,
    rb,
    ra,
    rf,
    twistPerMm,
    lead: Math.abs(twistPerMm) > 1e-9 ? TAU / twistPerMm : Infinity,
    axialPitch,
    overlapAxial,
    bore,
    boreMax,
    boreClamped,
    rBore,
    keyway,
    keyHalf,
    keyTop,
    hubOuter,
    rimInner,
    span,
    spokeWidth,
    requestedSpokes,
    spokesNormalized,
    effectiveSpokes,
    spokesAdjusted,
    spokeFit: effectiveSpokes > 0 ? spokeChoice : null,
    zMin,
    undercut: teeth < zMin,
    backlash: transverseModule * 0.06
  };
}

function pushPoint(list, x, y) {
  const last = list[list.length - 1];
  if (!last || Math.hypot(last.x - x, last.y - y) > 1e-5) {
    list.push({ x, y });
  }
}

function polar(r, angle) {
  return { x: r * Math.cos(angle), y: r * Math.sin(angle) };
}

function cleanClosed(points) {
  const out = [];
  for (const p of points) pushPoint(out, p.x, p.y);
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-5) out.pop();
  }
  return out;
}

export function signedArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}

function chaikinClosed(points) {
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
    out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
  }
  return cleanClosed(out);
}

function buildOuter(m) {
  const { teeth: z, rp, rb, ra, rf, alpha, backlash } = m;
  const invAlpha = involuteAngle(alpha);
  const psiP = Math.PI / (2 * z) - backlash / (4 * rp);
  const rStart = Math.max(rf, rb);
  const minTipPsi = Math.max(1e-4, Math.min(psiP * 0.35, (Math.PI / z) * 0.06));

  function psiAt(r) {
    const ratio = Math.min(1, rb / Math.max(r, rb));
    const ar = Math.acos(ratio);
    return psiP + invAlpha - involuteAngle(ar);
  }

  const flankSteps = z <= 20 ? 10 : 8;
  const radii = [];
  const psis = [];
  for (let i = 0; i <= flankSteps; i++) {
    const r = rStart + ((ra - rStart) * i) / flankSteps;
    const prev = i === 0 ? Infinity : psis[i - 1];
    const psi = Math.min(prev, Math.max(minTipPsi, psiAt(r)));
    radii.push(r);
    psis.push(psi);
  }

  const psiBase = psis[0];
  const psiA = psis[psis.length - 1];
  const psiRoot = psiBase;

  const points = [];
  const tipSteps = 4;
  const rootArcSteps = 3;

  for (let k = 0; k < z; k++) {
    const theta = (k * TAU) / z;

    const rootLeft = polar(rf, theta - psiRoot);
    pushPoint(points, rootLeft.x, rootLeft.y);

    if (rf < rb) {
      const baseLeft = polar(rb, theta - psiBase);
      pushPoint(points, baseLeft.x, baseLeft.y);
    }

    for (let i = 1; i <= flankSteps; i++) {
      const p = polar(radii[i], theta - psis[i]);
      pushPoint(points, p.x, p.y);
    }

    for (let j = 1; j <= tipSteps; j++) {
      const angle = theta - psiA + (2 * psiA * j) / tipSteps;
      const p = polar(ra, angle);
      pushPoint(points, p.x, p.y);
    }

    for (let i = flankSteps - 1; i >= 0; i--) {
      const p = polar(radii[i], theta + psis[i]);
      pushPoint(points, p.x, p.y);
    }

    if (rf < rb) {
      const rootRight = polar(rf, theta + psiRoot);
      pushPoint(points, rootRight.x, rootRight.y);
    }

    const arcStart = theta + psiRoot;
    const arcEnd = theta + TAU / z - psiRoot;
    for (let j = 1; j <= rootArcSteps; j++) {
      const angle = arcStart + ((arcEnd - arcStart) * j) / (rootArcSteps + 1);
      const p = polar(rf, angle);
      pushPoint(points, p.x, p.y);
    }
  }

  return cleanClosed(points);
}

function buildBoreHole(m) {
  const { rBore, keyway, keyHalf, keyTop } = m;
  const points = [];
  if (keyway) {
    const gamma = Math.asin(Math.min(0.85, keyHalf / rBore));
    const aR = Math.PI / 2 - gamma;
    const aL = Math.PI / 2 + gamma;
    const aEnd = aR + TAU;
    const yj = rBore * Math.sin(aR);
    pushPoint(points, keyHalf, yj);
    pushPoint(points, keyHalf, keyTop);
    pushPoint(points, -keyHalf, keyTop);
    pushPoint(points, -keyHalf, yj);
    const steps = Math.max(48, Math.min(96, Math.ceil(rBore * 3)));
    for (let i = 1; i < steps; i++) {
      const angle = aL + ((aEnd - aL) * i) / steps;
      const p = polar(rBore, angle);
      pushPoint(points, p.x, p.y);
    }
  } else {
    const steps = Math.max(48, Math.min(96, Math.ceil(rBore * 3)));
    for (let i = 0; i < steps; i++) {
      const p = polar(rBore, (TAU * i) / steps);
      pushPoint(points, p.x, p.y);
    }
  }
  const ccw = cleanClosed(points);
  return ccw.reverse();
}

function buildSpokeHoles(m) {
  const n = m.effectiveSpokes;
  if (!n || !m.spokeFit) return [];
  const { hubOuter: rIn, rimInner: rOut, spokeFit } = m;
  const { betaIn, betaOut } = spokeFit;
  const pitch = TAU / n;
  const innerSteps = 12;
  const outerSteps = 12;
  const sideSteps = 4;
  const holes = [];

  for (let j = 0; j < n; j++) {
    const phi = (j + 0.5) * pitch;
    const points = [];

    for (let i = 0; i <= innerSteps; i++) {
      const angle = phi + betaIn - (2 * betaIn * i) / innerSteps;
      const p = polar(rIn, angle);
      pushPoint(points, p.x, p.y);
    }

    for (let i = 1; i <= sideSteps; i++) {
      const t = i / sideSteps;
      const r = rIn + (rOut - rIn) * t;
      const beta = betaIn + (betaOut - betaIn) * t;
      const p = polar(r, phi - beta);
      pushPoint(points, p.x, p.y);
    }

    for (let i = 1; i <= outerSteps; i++) {
      const angle = phi - betaOut + (2 * betaOut * i) / outerSteps;
      const p = polar(rOut, angle);
      pushPoint(points, p.x, p.y);
    }

    for (let i = 1; i < sideSteps; i++) {
      const t = i / sideSteps;
      const r = rOut + (rIn - rOut) * t;
      const beta = betaOut + (betaIn - betaOut) * t;
      const p = polar(r, phi + beta);
      pushPoint(points, p.x, p.y);
    }

    const smoothed = chaikinClosed(cleanClosed(points));
    holes.push(smoothed.reverse());
  }
  return holes;
}

export function buildGearProfile(raw) {
  const metrics = computeMetrics(raw);
  const outer = buildOuter(metrics);
  const holes = [buildBoreHole(metrics), ...buildSpokeHoles(metrics)];
  return { metrics, outer, holes };
}

export function meshPhase(theta1, z1, z2, phi = 0) {
  return ((z2 + 1) * Math.PI + (z1 + z2) * phi - z1 * theta1) / z2;
}

function cross2(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

function localSegments(points) {
  const n = points.length;
  const data = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    data[i * 4] = a.x;
    data[i * 4 + 1] = a.y;
    data[i * 4 + 2] = b.x;
    data[i * 4 + 3] = b.y;
  }
  return data;
}

function transformNearby(local, theta, tx, ty, px, py, reach, out) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const minX = px - reach, maxX = px + reach, minY = py - reach, maxY = py + reach;
  let n = 0;
  for (let i = 0; i < local.length; i += 4) {
    const ax = local[i] * c - local[i + 1] * s + tx;
    const ay = local[i] * s + local[i + 1] * c + ty;
    const bx = local[i + 2] * c - local[i + 3] * s + tx;
    const by = local[i + 2] * s + local[i + 3] * c + ty;
    const loX = Math.min(ax, bx), hiX = Math.max(ax, bx);
    if (hiX < minX || loX > maxX) continue;
    const loY = Math.min(ay, by), hiY = Math.max(ay, by);
    if (hiY < minY || loY > maxY) continue;
    const o = n * 4;
    out[o] = ax; out[o + 1] = ay; out[o + 2] = bx; out[o + 3] = by;
    n++;
  }
  return n;
}

function buffersCross(bufA, countA, bufB, countB) {
  for (let i = 0; i < countA; i++) {
    const o = i * 4;
    const ax = bufA[o], ay = bufA[o + 1], bx = bufA[o + 2], by = bufA[o + 3];
    const aminx = Math.min(ax, bx), amaxx = Math.max(ax, bx);
    const aminy = Math.min(ay, by), amaxy = Math.max(ay, by);
    const rx = bx - ax, ry = by - ay;
    for (let j = 0; j < countB; j++) {
      const q = j * 4;
      if (amaxx < Math.min(bufB[q], bufB[q + 2]) || aminx > Math.max(bufB[q], bufB[q + 2])) continue;
      if (amaxy < Math.min(bufB[q + 1], bufB[q + 3]) || aminy > Math.max(bufB[q + 1], bufB[q + 3])) continue;
      const cx = bufB[q], cy = bufB[q + 1];
      const sx = bufB[q + 2] - cx, sy = bufB[q + 3] - cy;
      const den = cross2(rx, ry, sx, sy);
      if (Math.abs(den) < 1e-10) continue;
      const qx = cx - ax, qy = cy - ay;
      const t = cross2(qx, qy, sx, sy) / den;
      if (t <= 1e-6 || t >= 1 - 1e-6) continue;
      const u = cross2(qx, qy, rx, ry) / den;
      if (u > 1e-6 && u < 1 - 1e-6) return true;
    }
  }
  return false;
}

export function checkMeshInterference(profile1, profile2, phi = 0, samples = 36, reachModules = 3.5, axialSlices = 1) {
  const mT = profile1.metrics.transverseModule;
  const z1 = profile1.metrics.teeth;
  const z2 = profile2.metrics.teeth;
  const rp1 = profile1.metrics.rp;
  const rp2 = profile2.metrics.rp;
  const dist = rp1 + rp2;
  const cx2 = dist * Math.cos(phi);
  const cy2 = dist * Math.sin(phi);
  const px = rp1 * Math.cos(phi);
  const py = rp1 * Math.sin(phi);
  const reach = reachModules * mT;
  const twist1 = profile1.metrics.twistPerMm || 0;
  const twist2 = profile2.metrics.twistPerMm || 0;
  const halfT = profile1.metrics.thickness / 2;

  const zList = axialSlices > 1
    ? Array.from({ length: axialSlices }, (_, k) => -halfT + (profile1.metrics.thickness * k) / (axialSlices - 1))
    : [0];

  const local1 = localSegments(profile1.outer);
  const local2 = localSegments(profile2.outer);
  const buf1 = new Float64Array(local1.length);
  const buf2 = new Float64Array(local2.length);

  for (let zi = 0; zi < zList.length; zi++) {
    const z = zList[zi];
    for (let s = 0; s < samples; s++) {
      const baseTheta1 = (TAU * s) / (z1 * samples);
      const theta1 = baseTheta1 + twist1 * z;
      const theta2 = meshPhase(baseTheta1, z1, z2, phi) + twist2 * z;
      const n1 = transformNearby(local1, theta1, 0, 0, px, py, reach, buf1);
      const n2 = transformNearby(local2, theta2, cx2, cy2, px, py, reach, buf2);
      if (n1 > 0 && n2 > 0 && buffersCross(buf1, n1, buf2, n2)) {
        return { overlap: true, sample: s, z, theta1Deg: (baseTheta1 * 180) / Math.PI };
      }
    }
  }
  return { overlap: false, sample: -1, z: 0, theta1Deg: 0 };
}
