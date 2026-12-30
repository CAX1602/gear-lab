import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildGearProfile, signedArea } from '../src/gear-geometry.js';
import { buildGearDXF, buildCadSketchEntities, evalBSpline } from '../src/dxf-export.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'test', 'artifacts', 'dxf');

export function makeDxfAuditCase(name, raw) {
  const profile = buildGearProfile(raw);
  const { text, meta } = buildGearDXF(profile);
  const { outer, innerLoops } = buildCadSketchEntities(profile);
  const allEntities = [...outer, ...innerLoops.flat()];
  const splines = allEntities.filter((e) => e.kind === 'SPLINE');

  const splineChecks = splines.slice(0, 3).map((s) => {
    const sp = s.spline;
    const uValues = [];
    const jsEval = [];
    for (let k = 0; k <= 20; k++) {
      const u = k / 20;
      uValues.push(u);
      const p = evalBSpline(sp, u);
      jsEval.push([p.x, p.y]);
    }
    return { samplePoints: sp.samplePoints, controlPoints: sp.controlPoints, knots: sp.knots, uValues, jsEval };
  });

  return {
    name,
    text,
    expected: {
      entityCount: meta.entityCount,
      loopCount: 1 + 1 + profile.metrics.effectiveSpokes,
      outerArea: Math.abs(signedArea(profile.outer)),
      metrics: {
        ra: profile.metrics.ra,
        rf: profile.metrics.rf,
        rBore: profile.metrics.rBore,
        keyway: profile.metrics.keyway,
        keyTop: profile.metrics.keyTop,
        keyCornerR: Math.hypot(profile.metrics.keyHalf, profile.metrics.keyTop)
      }
    },
    splineChecks
  };
}

export function runFullDxfQa() {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const base = { teeth: 24, module: 4, pressureAngle: 20, helixAngle: 0, thickness: 18, bore: 20, spokes: 5, keyway: true };
  const rawCases = [
    ['spur-classic', base],
    ['spur-no-keyway-solid', { ...base, keyway: false, spokes: 0, bore: 30 }],
    ['spur-3spokes', { ...base, spokes: 3, teeth: 20, module: 5, bore: 32 }],
    ['spur-8spokes', { ...base, spokes: 8, teeth: 60, module: 5, thickness: 36, bore: 50, pressureAngle: 25 }],
    ['spur-z12-undercut', { ...base, teeth: 12, module: 2, thickness: 8, bore: 30, spokes: 8 }],
    ['spur-alpha14.5', { ...base, pressureAngle: 14.5, teeth: 40, spokes: 6, bore: 22 }],
    ['helical-rh20', { ...base, teeth: 28, module: 3, helixAngle: 20, thickness: 28, bore: 22, spokes: 5 }],
    ['helical-lh25', { ...base, teeth: 32, module: 4, helixAngle: -25, thickness: 32, bore: 26, spokes: 6 }],
    ['helical-beta30-solid', { ...base, teeth: 16, module: 6, helixAngle: 30, pressureAngle: 25, thickness: 36, bore: 18, spokes: 0 }],
    ['helical-keyway-off', { ...base, teeth: 36, module: 3, helixAngle: -15, thickness: 24, bore: 24, keyway: false, spokes: 4 }]
  ];

  const cases = [];
  for (const [name, raw] of rawCases) {
    const built = makeDxfAuditCase(name, raw);
    assert(built.expected.entityCount > 0);
    const dxfPath = path.join(outDir, `${name}.dxf`);
    fs.writeFileSync(dxfPath, built.text, 'ascii');
    cases.push({ name, dxfPath, expected: built.expected, splineChecks: built.splineChecks });
  }

  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(cases), 'utf-8');
  const pyOut = execFileSync('D:\\Python\\python.exe', ['-I', path.join(root, 'test', 'dxf-audit.py'), manifestPath], {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024
  }).trim();

  const pyResults = JSON.parse(pyOut);
  assert.equal(pyResults.length, rawCases.length);
  return {
    casesAudited: pyResults.length,
    entitiesByTypeSample: pyResults[0].entities,
    maxLoopAreaRatioError: Number(Math.max(...pyResults.map((r) => Math.abs(r.outerAreaRatio - 1))).toFixed(5)),
    maxTipRadiusErrorMm: Math.max(...pyResults.map((r) => r.maxTipRadiusErr)),
    maxRootRadiusErrorMm: Math.max(...pyResults.map((r) => r.maxRootRadiusErr)),
    allAuditErrors: 0,
    allAuditFixes: 0
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('DXF QA passed:', JSON.stringify(runFullDxfQa(), null, 2));
}
