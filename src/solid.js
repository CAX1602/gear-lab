import * as THREE from 'three';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';

export function getChamfer(profile) {
  const { module, thickness } = profile.metrics;
  const bevelSize = Math.min(module * 0.075, thickness * 0.035, 0.32);
  const bevelThickness = Math.min(bevelSize * 1.2, thickness * 0.14);
  const bodyDepth = thickness - 2 * bevelThickness;
  return { bevelSize, bevelThickness, bodyDepth };
}

function applyCreasedNormals(geometry, creaseAngleRad) {
  const pos = geometry.attributes.position.array;
  const vCount = pos.length / 3;
  const triCount = vCount / 3;
  const faceNormals = new Float32Array(vCount * 3);
  for (let t = 0; t < triCount; t++) {
    const i = t * 9;
    const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
    const ux = pos[i + 3] - ax, uy = pos[i + 4] - ay, uz = pos[i + 5] - az;
    const vx = pos[i + 6] - ax, vy = pos[i + 7] - ay, vz = pos[i + 8] - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      faceNormals[o] = nx;
      faceNormals[o + 1] = ny;
      faceNormals[o + 2] = nz;
    }
  }

  const qx = new Int32Array(vCount);
  const qy = new Int32Array(vCount);
  const qz = new Int32Array(vCount);
  const next = new Int32Array(vCount).fill(-1);
  const head = new Map();
  for (let v = 0; v < vCount; v++) {
    const x = Math.round(pos[v * 3] * 1000);
    const y = Math.round(pos[v * 3 + 1] * 1000);
    const z = Math.round(pos[v * 3 + 2] * 1000);
    qx[v] = x; qy[v] = y; qz[v] = z;
    const h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
    next[v] = head.get(h) ?? -1;
    head.set(h, v);
  }

  const creaseDot = Math.cos(creaseAngleRad);
  const normals = new Float32Array(vCount * 3);
  for (let v = 0; v < vCount; v++) {
    const fnBase = v * 3;
    const fnx = faceNormals[fnBase], fny = faceNormals[fnBase + 1], fnz = faceNormals[fnBase + 2];
    const x = qx[v], y = qy[v], z = qz[v];
    let sx = 0, sy = 0, sz = 0;
    const h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
    for (let u = head.get(h) ?? -1; u !== -1; u = next[u]) {
      if (u !== v && (qx[u] !== x || qy[u] !== y || qz[u] !== z)) continue;
      const ub = u * 3;
      const onx = faceNormals[ub], ony = faceNormals[ub + 1], onz = faceNormals[ub + 2];
      if (fnx * onx + fny * ony + fnz * onz >= creaseDot) {
        sx += onx; sy += ony; sz += onz;
      }
    }
    const len = Math.hypot(sx, sy, sz) || 1;
    normals[fnBase] = sx / len;
    normals[fnBase + 1] = sy / len;
    normals[fnBase + 2] = sz / len;
  }
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geometry;
}

function makeMachinedUVGenerator(ra) {
  const span = 2 * ra;
  return {
    generateTopUV(geometry, vertices, a, b, c) {
      return [a, b, c].map((i) => new THREE.Vector2(vertices[i * 3] / span + 0.5, vertices[i * 3 + 1] / span + 0.5));
    },
    generateSideWallUV(geometry, vertices, a, b, c, d) {
      const toUV = (i) => new THREE.Vector2(vertices[i * 3] / (span * 60) + 0.5, vertices[i * 3 + 1] / (span * 60) + 0.5);
      return [toUV(a), toUV(b), toUV(c), toUV(d)];
    }
  };
}

function createSpurGeometry(profile) {
  const { thickness, ra } = profile.metrics;
  const { bevelSize, bevelThickness, bodyDepth } = getChamfer(profile);
  const shape = new THREE.Shape(profile.outer.map((p) => new THREE.Vector2(p.x, p.y)));
  for (const hole of profile.holes) {
    shape.holes.push(new THREE.Path(hole.map((p) => new THREE.Vector2(p.x, p.y))));
  }

  const raw = new THREE.ExtrudeGeometry(shape, {
    depth: bodyDepth,
    steps: 1,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelOffset: -bevelSize,
    bevelSegments: 2,
    curveSegments: 1,
    UVGenerator: makeMachinedUVGenerator(ra)
  });
  raw.translate(0, 0, -bodyDepth / 2);
  return applyCreasedNormals(raw, THREE.MathUtils.degToRad(32));
}

export function createTwistedGeometry(profile) {
  const m = profile.metrics;
  const halfT = m.thickness / 2;
  const twistDeg = Math.abs(m.twistPerMm * m.thickness) * (180 / Math.PI);
  const steps = Math.max(12, Math.ceil(twistDeg / 1.5));

  const outer = profile.outer.slice();
  if (THREE.ShapeUtils.isClockWise(outer)) outer.reverse();
  const holes = profile.holes.map((h) => {
    const arr = h.slice();
    if (!THREE.ShapeUtils.isClockWise(arr)) arr.reverse();
    return arr;
  });

  const triContour = outer.map((p) => new THREE.Vector2(p.x, p.y));
  const triHoles = holes.map((h) => h.map((p) => new THREE.Vector2(p.x, p.y)));
  const faces = THREE.ShapeUtils.triangulateShape(triContour, triHoles);

  const loops = [outer, ...holes];
  const flat = [];
  const ranges = [];
  for (const loop of loops) {
    ranges.push({ start: flat.length, count: loop.length });
    for (const p of loop) flat.push(p);
  }
  const nPts = flat.length;

  const sliceZ = new Float64Array(steps + 1);
  const sliceXY = new Array(steps + 1);
  for (let s = 0; s <= steps; s++) {
    const z = s === 0 ? -halfT : s === steps ? halfT : -halfT + (m.thickness * s) / steps;
    sliceZ[s] = z;
    const ang = m.twistPerMm * z;
    const c = Math.cos(ang);
    const sn = Math.sin(ang);
    const arr = new Float64Array(nPts * 2);
    for (let i = 0; i < nPts; i++) {
      const x = flat[i].x, y = flat[i].y;
      arr[i * 2] = x * c - y * sn;
      arr[i * 2 + 1] = x * sn + y * c;
    }
    sliceXY[s] = arr;
  }

  const pos = [];
  const uv = [];
  const span = 2 * m.ra;
  function pushVert(s, idx) {
    const x = sliceXY[s][idx * 2];
    const y = sliceXY[s][idx * 2 + 1];
    pos.push(x, y, sliceZ[s]);
    uv.push(x / span + 0.5, y / span + 0.5);
  }

  for (const { start, count } of ranges) {
    for (let k = 0; k < count; k++) {
      const i = start + k;
      const j = start + ((k + 1) % count);
      for (let s = 0; s < steps; s++) {
        pushVert(s, i); pushVert(s, j); pushVert(s + 1, j);
        pushVert(s, i); pushVert(s + 1, j); pushVert(s + 1, i);
      }
    }
  }

  function pushCap(s, up) {
    const xy = sliceXY[s];
    for (const [ia, ib, ic] of faces) {
      const crossZ =
        (xy[ib * 2] - xy[ia * 2]) * (xy[ic * 2 + 1] - xy[ia * 2 + 1]) -
        (xy[ib * 2 + 1] - xy[ia * 2 + 1]) * (xy[ic * 2] - xy[ia * 2]);
      const keep = up ? crossZ > 0 : crossZ < 0;
      if (keep) {
        pushVert(s, ia); pushVert(s, ib); pushVert(s, ic);
      } else {
        pushVert(s, ia); pushVert(s, ic); pushVert(s, ib);
      }
    }
  }
  pushCap(0, false);
  pushCap(steps, true);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  applyCreasedNormals(geometry, THREE.MathUtils.degToRad(32));
  geometry.userData.sliceSteps = steps;
  return geometry;
}

export function createGearGeometry(profile) {
  const geometry = Math.abs(profile.metrics.helixAngle) < 1e-6
    ? createSpurGeometry(profile)
    : createTwistedGeometry(profile);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.metrics = profile.metrics;
  return geometry;
}

export function exportBinarySTL(geometry) {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.updateMatrixWorld(true);
  const result = new STLExporter().parse(mesh, { binary: true });
  mesh.material.dispose();
  if (result instanceof DataView) {
    return result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength);
  }
  if (result instanceof Uint8Array) {
    return result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength);
  }
  if (result instanceof ArrayBuffer) return result;
  throw new Error('STL 导出返回了未知格式');
}

export function analyzeWatertight(geometry, quantum = 1e-4) {
  const pos = geometry.attributes.position;
  const index = geometry.index;
  const triCount = index ? index.count / 3 : pos.count / 3;
  const vertId = new Map();
  const coords = [];
  function vid(i) {
    const key = `${Math.round(pos.getX(i) / quantum)},${Math.round(pos.getY(i) / quantum)},${Math.round(pos.getZ(i) / quantum)}`;
    let id = vertId.get(key);
    if (id === undefined) {
      id = coords.length;
      vertId.set(key, id);
      coords.push([pos.getX(i), pos.getY(i), pos.getZ(i)]);
    }
    return id;
  }

  const edges = new Map();
  let degenerate = 0;
  let volume = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const ia = vid(i0);
    const ib = vid(i1);
    const ic = vid(i2);
    if (ia === ib || ib === ic || ic === ia) {
      degenerate++;
      continue;
    }
    const A = coords[ia];
    const B = coords[ib];
    const C = coords[ic];
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz < 1e-14) {
      degenerate++;
      continue;
    }
    volume += (A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0])) / 6;
    const pairs = [[ia, ib], [ib, ic], [ic, ia]];
    for (const [u, v] of pairs) {
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      const rec = edges.get(key) || { count: 0, balance: 0 };
      rec.count++;
      rec.balance += u < v ? 1 : -1;
      edges.set(key, rec);
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  let badOrientationEdges = 0;
  for (const rec of edges.values()) {
    if (rec.count === 1) openEdges++;
    else if (rec.count > 2) nonManifoldEdges++;
    if (rec.count === 2 && rec.balance !== 0) badOrientationEdges++;
  }

  geometry.computeBoundingBox();
  const size = new THREE.Vector3();
  geometry.boundingBox.getSize(size);
  return {
    triangles: triCount,
    degenerate,
    openEdges,
    nonManifoldEdges,
    badOrientationEdges,
    volume,
    ok: openEdges === 0 && nonManifoldEdges === 0 && badOrientationEdges === 0 && volume > 0,
    size: { x: size.x, y: size.y, z: size.z }
  };
}
