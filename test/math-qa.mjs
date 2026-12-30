import assert from 'node:assert/strict';
import { buildGearProfile, checkMeshInterference } from '../src/gear-geometry.js';
import { createGearGeometry, analyzeWatertight, exportBinarySTL } from '../src/solid.js';
import { signedArea } from '../src/gear-geometry.js';

const TAU = Math.PI * 2;

function cross2(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

function properCross(a, b, c, d) {
  const rx = b.x - a.x, ry = b.y - a.y;
  const sx = d.x - c.x, sy = d.y - c.y;
  const den = cross2(rx, ry, sx, sy);
  if (Math.abs(den) < 1e-10) return false;
  const qx = c.x - a.x, qy = c.y - a.y;
  const t = cross2(qx, qy, sx, sy) / den;
  const u = cross2(qx, qy, rx, ry) / den;
  return t > 1e-7 && t < 1 - 1e-7 && u > 1e-7 && u < 1 - 1e-7;
}

function hasSelfIntersection(pts) {
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = pts[j];
      const d = pts[(j + 1) % n];
      if (maxX < Math.min(c.x, d.x) || minX > Math.max(c.x, d.x) || maxY < Math.min(c.y, d.y) || minY > Math.max(c.y, d.y)) continue;
      if (properCross(a, b, c, d)) return { i, j };
    }
  }
  return null;
}

export function assertProfileValid(profile, label = '') {
  const m = profile.metrics;
  assert(profile.outer.length > m.teeth * 10, `${label} 外轮廓点数过少`);
  assert(signedArea(profile.outer) > 0, `${label} 外轮廓不是逆时针`);
  assert.equal(profile.holes.length, m.effectiveSpokes + 1, `${label} 孔洞数量不等于轮辐数+中心孔`);
  assert(![1, 2].includes(m.effectiveSpokes), `${label} 出现 1–2 根轮辐`);
  for (let h = 0; h < profile.holes.length; h++) {
    assert(signedArea(profile.holes[h]) < 0, `${label} 孔洞 #${h} 不是顺时针`);
  }

  for (const p of [...profile.outer, ...profile.holes.flat()]) {
    assert(Number.isFinite(p.x) && Number.isFinite(p.y), `${label} 出现非有限坐标`);
  }

  const radii = profile.outer.map((p) => Math.hypot(p.x, p.y));
  for (const r of radii) assert(r >= m.rf - 1e-3 && r <= m.ra + 1e-3, `${label} 齿廓半径越界 ${r}`);

  let totalAngle = 0;
  for (let i = 0; i < profile.outer.length; i++) {
    const a = profile.outer[i];
    const b = profile.outer[(i + 1) % profile.outer.length];
    assert(Math.hypot(a.x - b.x, a.y - b.y) > 1e-6, `${label} 相邻点重合`);
    const d = Math.atan2(Math.sin(Math.atan2(b.y, b.x) - Math.atan2(a.y, a.x)), Math.cos(Math.atan2(b.y, b.x) - Math.atan2(a.y, a.x)));
    assert(d >= -1e-7 && d < Math.PI, `${label} 外轮廓极角非单调递增: delta=${d} at ${i}`);
    totalAngle += d;
  }
  assert(Math.abs(totalAngle - TAU) < 1e-5, `${label} 外轮廓总极角不为 2π: ${totalAngle}`);

  const selfHit = hasSelfIntersection(profile.outer);
  assert.equal(selfHit, null, `${label} 外轮廓自交 ${JSON.stringify(selfHit)}`);

  if (m.keyway) assert(m.keyTop <= m.rf - 0.8, `${label} 键槽顶壁厚不足 keyTop=${m.keyTop} rf=${m.rf}`);

  const boreHole = profile.holes[0];
  for (const p of boreHole) {
    const r = Math.hypot(p.x, p.y);
    assert(r >= m.rBore - 1e-4 && r <= m.rf - 0.5, `${label} 中心孔轮廓异常`);
  }
  for (let h = 1; h < profile.holes.length; h++) {
    for (const p of profile.holes[h]) {
      const r = Math.hypot(p.x, p.y);
      assert(r >= m.hubOuter - 0.6 && r <= m.rimInner + 0.6, `${label} 轮辐窗越界 ${r} not in [${m.hubOuter}, ${m.rimInner}]`);
    }
  }
}

export function analyzeBinarySTL(buffer) {
  const view = buffer instanceof DataView
    ? buffer
    : ArrayBuffer.isView(buffer)
      ? new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
      : new DataView(buffer);
  const triCount = view.getUint32(80, true);
  assert.equal(view.byteLength, 84 + 50 * triCount, 'STL 文件字节长度与三角形数不符');
  const ids = new Map();
  let vertexTotal = 0;
  const idOf = (x, y, z) => {
    const key = `${x},${y},${z}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = vertexTotal++;
      ids.set(key, id);
    }
    return id;
  };
  const edges = new Map();
  let degenerate = 0;
  for (let t = 0; t < triCount; t++) {
    const off = 84 + t * 50 + 12;
    const a = idOf(view.getFloat32(off, true), view.getFloat32(off + 4, true), view.getFloat32(off + 8, true));
    const b = idOf(view.getFloat32(off + 12, true), view.getFloat32(off + 16, true), view.getFloat32(off + 20, true));
    const c = idOf(view.getFloat32(off + 24, true), view.getFloat32(off + 28, true), view.getFloat32(off + 32, true));
    if (a === b || b === c || c === a) { degenerate++; continue; }
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      const rec = edges.get(key) || { count: 0, balance: 0 };
      rec.count++;
      rec.balance += u < v ? 1 : -1;
      edges.set(key, rec);
    }
  }
  let open = 0, nonManifold = 0, badOrient = 0;
  for (const r of edges.values()) {
    if (r.count === 1) open++;
    else if (r.count > 2) nonManifold++;
    if (r.count === 2 && r.balance !== 0) badOrient++;
  }
  return { triCount, degenerate, open, nonManifold, badOrient, ok: open === 0 && nonManifold === 0 && badOrient === 0 };
}

function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function runMathTests() {
  const t0 = Date.now();
  const fixed = [
    { teeth: 24, module: 4, pressureAngle: 20, thickness: 18, bore: 20, spokes: 5, keyway: true },
    { teeth: 12, module: 2, pressureAngle: 20, thickness: 8, bore: 56, spokes: 8, keyway: true },
    { teeth: 60, module: 6, pressureAngle: 25, thickness: 36, bore: 56, spokes: 8, keyway: false },
    { teeth: 12, module: 6, pressureAngle: 14.5, thickness: 36, bore: 40, spokes: 6, keyway: true },
    { teeth: 60, module: 2, pressureAngle: 25, thickness: 8, bore: 6, spokes: 0, keyway: false },
    { teeth: 36, module: 3.5, pressureAngle: 14.5, thickness: 12, bore: 18, spokes: 7, keyway: true },
    { teeth: 19, module: 2.5, pressureAngle: 20, thickness: 19, bore: 33, spokes: 3, keyway: true },
    { teeth: 41, module: 5.5, pressureAngle: 25, thickness: 27, bore: 12, spokes: 8, keyway: true },
    { teeth: 28, module: 3, pressureAngle: 20, helixAngle: 20, thickness: 28, bore: 22, spokes: 5, keyway: true },
    { teeth: 28, module: 3, pressureAngle: 20, helixAngle: -20, thickness: 28, bore: 22, spokes: 5, keyway: true },
    { teeth: 16, module: 4, pressureAngle: 20, helixAngle: 30, thickness: 36, bore: 50, spokes: 8, keyway: true },
    { teeth: 60, module: 5, pressureAngle: 25, helixAngle: -30, thickness: 34, bore: 60, spokes: 7, keyway: false }
  ];

  const rand = mulberry32(2600010610);
  const params = [...fixed];
  const helixChoices = [-30, -25, -20, -15, -10, 0, 10, 15, 20, 25, 30];
  for (let i = 0; i < 69; i++) {
    params.push({
      teeth: 12 + Math.floor(rand() * 49),
      module: 2 + Math.floor(rand() * 9) * 0.5,
      pressureAngle: [14.5, 17.5, 20, 22.5, 25][Math.floor(rand() * 5)],
      helixAngle: helixChoices[Math.floor(rand() * helixChoices.length)],
      thickness: 8 + Math.floor(rand() * 29),
      bore: 6 + Math.floor(rand() * 51),
      spokes: Math.floor(rand() * 9),
      keyway: rand() > 0.3
    });
  }

  let maxTris = 0;
  let rebuildMsTotal = 0;
  for (let i = 0; i < params.length; i++) {
    const label = `case#${i} ${JSON.stringify(params[i])}`;
    const ts = performance.now();
    const profile = buildGearProfile(params[i]);
    const geometry = createGearGeometry(profile);
    rebuildMsTotal += performance.now() - ts;

    assertProfileValid(profile, label);
    const w = analyzeWatertight(geometry);
    assert(w.ok, `${label} 网格非封闭流形: ${JSON.stringify(w)}`);
    assert(Math.abs(w.size.z - profile.metrics.thickness) < 1e-3, `${label} 厚度偏差 ${w.size.z}`);
    const hm = profile.metrics;
    assert(Math.sign(hm.twistPerMm) === Math.sign(hm.helixAngle), `${label} 螺旋角正负与扭转方向不一致`);
    if (hm.helixAngle !== 0) {
      const halfT = hm.thickness / 2;
      const p0 = profile.outer[0];
      const posArr = geometry.attributes.position;
      for (const zSlice of [-halfT, halfT]) {
        const ang = hm.twistPerMm * zSlice;
        const ex = p0.x * Math.cos(ang) - p0.y * Math.sin(ang);
        const ey = p0.x * Math.sin(ang) + p0.y * Math.cos(ang);
        let found = false;
        for (let v = 0; v < posArr.count; v++) {
          if (Math.abs(posArr.getZ(v) - zSlice) < 1e-3 && Math.hypot(posArr.getX(v) - ex, posArr.getY(v) - ey) < 1e-3) {
            found = true;
            break;
          }
        }
        assert(found, `${label} 实体在 z=${zSlice} 未找到按导程扭转后的顶点`);
      }
    }
    assert(Math.max(w.size.x, w.size.y) <= profile.metrics.ra * 2 + 0.02, `${label} 倒角后外径超限`);
    maxTris = Math.max(maxTris, w.triangles);

    const nAttr = geometry.attributes.normal;
    for (let n = 0; n < nAttr.count; n++) {
      const len = Math.hypot(nAttr.getX(n), nAttr.getY(n), nAttr.getZ(n));
      assert(Math.abs(len - 1) < 1e-3, `${label} 法线长度异常 ${len}`);
    }

    const uv = geometry.attributes.uv;
    assert(uv && uv.count === geometry.attributes.position.count, `${label} UV 属性缺失`);
    for (let u = 0; u < uv.count; u++) {
      assert(uv.getX(u) >= -1e-4 && uv.getX(u) <= 1.0001 && uv.getY(u) >= -1e-4 && uv.getY(u) <= 1.0001, `${label} UV 越界`);
    }

    const stl = exportBinarySTL(geometry);
    assert.equal(stl.byteLength, 84 + 50 * (geometry.attributes.position.count / 3), `${label} STL 字节数错误`);
    if (i < 8 || i % 10 === 0 || (profile.metrics.helixAngle !== 0 && i % 3 === 0)) {
      const sw = analyzeBinarySTL(stl);
      assert(sw.ok && sw.degenerate === 0, `${label} STL 文件本身非封闭流形: ${JSON.stringify(sw)}`);
    }
  }

  const freePairs = [
    [18, 18, 20], [24, 18, 20], [48, 18, 20], [60, 18, 20], [18, 60, 20],
    [25, 35, 20], [12, 12, 25], [14, 22, 25], [32, 32, 14.5], [40, 32, 14.5]
  ];
  for (const [z1, z2, alpha] of freePairs) {
    const p1 = buildGearProfile({ teeth: z1, module: 3.5, pressureAngle: alpha, thickness: 14, bore: 16, spokes: 4, keyway: true });
    const p2 = buildGearProfile({ teeth: z2, module: 3.5, pressureAngle: alpha, thickness: 14, bore: 12, spokes: 4, keyway: true });
    const rNear = checkMeshInterference(p1, p2, 0, 48, 3.5);
    const rFar = checkMeshInterference(p1, p2, 0, 48, 7);
    assert.equal(rNear.overlap, false, `无根切配对发生干涉 z1=${z1} z2=${z2} α=${alpha}: ${JSON.stringify(rNear)}`);
    assert.equal(rNear.overlap, rFar.overlap, `干涉搜索半径结果不一致 ${z1}/${z2}`);
  }

  const pA = buildGearProfile({ teeth: 24, module: 4, pressureAngle: 20, thickness: 18, bore: 12, spokes: 0, keyway: false });
  const pB = buildGearProfile({ teeth: 18, module: 4, pressureAngle: 20, thickness: 18, bore: 12, spokes: 0, keyway: false });
  assert.equal(checkMeshInterference(pA, pB, 0, 48).overlap, false, '基准 24:18 啮合不应干涉');
  const offPhase = Math.PI / pB.metrics.teeth;
  const pBShifted = {
    ...pB,
    outer: pB.outer.map((p) => ({
      x: p.x * Math.cos(offPhase) - p.y * Math.sin(offPhase),
      y: p.x * Math.sin(offPhase) + p.y * Math.cos(offPhase)
    }))
  };
  assert.equal(checkMeshInterference(pA, pBShifted, 0, 48).overlap, true, '人为错开半齿距时必须检出干涉（灵敏度自检）');

  const helicalPairs = [
    [28, 18, 20, 20], [28, 18, -20, 20], [24, 24, 25, 20], [16, 16, 20, 20],
    [40, 15, 30, 20], [15, 40, -30, 20], [34, 32, 12, 14.5], [18, 30, 30, 25],
    [22, 36, -18, 20], [32, 20, 22, 20]
  ];
  let helicalPairCount = 0;
  for (const [z1, z2, beta, alpha] of helicalPairs) {
    const p1 = buildGearProfile({ teeth: z1, module: 3, pressureAngle: alpha, helixAngle: beta, thickness: 26, bore: 20, spokes: 5, keyway: true });
    const p2 = buildGearProfile({ teeth: z2, module: 3, pressureAngle: alpha, helixAngle: -beta, thickness: 26, bore: 20, spokes: 5, keyway: true });
    assert(!p1.metrics.undercut && !p2.metrics.undercut, `测试配对本身含根切: ${z1}/${z2} β=${beta} α=${alpha}`);
    const r4 = checkMeshInterference(p1, p2, 0, 32, 4, 5);
    const r8 = checkMeshInterference(p1, p2, 0, 32, 8, 5);
    assert.equal(r4.overlap, false, `斜齿轮多截面啮合干涉 z1=${z1} z2=${z2} β=${beta}: ${JSON.stringify(r4)}`);
    assert.equal(r4.overlap, r8.overlap, '斜齿轮干涉搜索半径结果不一致');
    helicalPairCount++;
  }

  return {
    profilesTested: params.length,
    helicalPairsChecked: helicalPairCount,
    maxTriangles: maxTris,
    avgBuildAndGeometryMs: Number((rebuildMsTotal / params.length).toFixed(2)),
    freePairsChecked: freePairs.length,
    elapsedMs: Date.now() - t0
  };
}

import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Math QA passed:', JSON.stringify(runMathTests(), null, 2));
}
