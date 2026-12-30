import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  buildGearProfile,
  checkMeshInterference,
  meshPhase
} from './gear-geometry.js';
import { createGearGeometry, exportBinarySTL, analyzeWatertight } from './solid.js';
import { buildGearDXF } from './dxf-export.js';

const TAU = Math.PI * 2;
const $ = (id) => document.getElementById(id);

const SLIDERS = [
  { key: 'speedRpm', slot: 'speedSliderSlot', label: '设定转速', min: -30, max: 30, step: 1, format: (v) => `${v > 0 ? '+' : ''}${v} RPM` },
  { key: 'teeth', slot: 'geometrySliderSlot', label: '齿数 z', min: 12, max: 60, step: 1, format: (v) => `${v} 齿` },
  { key: 'module', slot: 'geometrySliderSlot', label: '模数 m（齿的大小）', min: 2, max: 6, step: 0.5, format: (v) => `${Number(v).toFixed(1)} mm` },
  { key: 'helixAngle', slot: 'geometrySliderSlot', label: '螺旋角 β', min: -30, max: 30, step: 1, format: (v) => (Number(v) === 0 ? '0°（直齿）' : `${Number(v) > 0 ? '+' : ''}${v}°（${Number(v) > 0 ? '右旋' : '左旋'}）`) },
  { key: 'pressureAngle', slot: 'geometrySliderSlot', label: '压力角 α', min: 14.5, max: 25, step: 0.5, format: (v) => `${Number(v).toFixed(1)}°` },
  { key: 'thickness', slot: 'geometrySliderSlot', label: '齿宽（厚度）b', min: 8, max: 36, step: 1, format: (v) => `${v} mm` },
  { key: 'bore', slot: 'geometrySliderSlot', label: '中心孔径', min: 6, max: 56, step: 1, format: (v) => `⌀ ${v} mm` },
  { key: 'spokes', slot: 'geometrySliderSlot', label: '轮辐数量', min: 0, max: 8, step: 1, format: (v) => (Number(v) === 0 ? '实心轮盘' : `${v} 根`) },
  { key: 'pinionTeeth', slot: 'pairSliderSlot', label: '小齿轮齿数', min: 12, max: 40, step: 1, format: (v) => `${v} 齿` }
];

const DEFAULT_GEAR = {
  teeth: 24,
  module: 4,
  helixAngle: 0,
  pressureAngle: 20,
  thickness: 18,
  bore: 20,
  spokes: 5,
  keyway: true,
  pinionTeeth: 18
};

const PRESETS = {
  classic: { ...DEFAULT_GEAR, pairEnabled: false, finish: 'steel', speedRpm: 6, autoSpin: true },
  helical: { teeth: 28, module: 3, helixAngle: 20, pressureAngle: 20, thickness: 28, bore: 22, spokes: 5, keyway: true, pinionTeeth: 18, pairEnabled: true, finish: 'steel', speedRpm: 8, autoSpin: true },
  highRatio: { teeth: 48, module: 3, helixAngle: 0, pressureAngle: 20, thickness: 16, bore: 24, spokes: 6, keyway: true, pinionTeeth: 18, pairEnabled: true, finish: 'brass', speedRpm: 8, autoSpin: true },
  heavy: { teeth: 16, module: 6, helixAngle: 0, pressureAngle: 25, thickness: 26, bore: 16, spokes: 4, keyway: true, pinionTeeth: 14, pairEnabled: true, finish: 'crimson', speedRpm: 4, autoSpin: true }
};

const FINISHES = {
  steel: { main: 0x455d73, pinion: 0xb87c24, roughness: 0.48, metalness: 0.88 },
  brass: { main: 0xb87c24, pinion: 0x496278, roughness: 0.48, metalness: 0.88 },
  crimson: { main: 0x942026, pinion: 0x9fb0c2, roughness: 0.44, metalness: 0.56 }
};

const state = {
  ...DEFAULT_GEAR,
  pairEnabled: false,
  autoSpin: true,
  speedRpm: 6,
  wireframe: false,
  guides: true,
  finish: 'steel',
  masterAngle: 0.32,
  coastOmega: 0,
  panelCollapsed: false
};

if (window.innerWidth <= 860) state.panelCollapsed = true;

const sliderInputs = new Map();
for (const cfg of SLIDERS) {
  const wrap = document.createElement('div');
  wrap.className = 'slider-control';
  const inputId = `slider-${cfg.key}`;
  const outId = `out-${cfg.key}`;
  wrap.innerHTML = `<div class="slider-head"><label for="${inputId}">${cfg.label}</label><output id="${outId}" for="${inputId}"></output></div>`;
  const input = document.createElement('input');
  input.type = 'range';
  input.id = inputId;
  input.min = cfg.min;
  input.max = cfg.max;
  input.step = cfg.step;
  input.value = state[cfg.key];
  input.dataset.param = cfg.key;
  wrap.appendChild(input);
  $(cfg.slot).appendChild(wrap);
  sliderInputs.set(cfg.key, input);
  input.addEventListener('input', () => {
    const v = Number(input.value);
    state[cfg.key] = cfg.key === 'spokes' ? (v === 0 ? 0 : Math.max(3, v)) : v;
    input.value = String(state[cfg.key]);
    $(outId).textContent = cfg.format(state[cfg.key]);
    scheduleRebuild('scale');
  });
}

const panelScrollEl = document.querySelector('.panel-scroll');
function setupTouchRange(input) {
  let ts = null;
  let suppressUntil = 0;
  const stepCfg = () => ({
    min: Number(input.min),
    max: Number(input.max),
    step: Number(input.step) || 1
  });
  const snap = (v) => {
    const { min, max, step } = stepCfg();
    return Math.min(max, Math.max(min, Number((Math.round(v / step) * step).toFixed(4))));
  };
  const emit = (v) => {
    input.value = String(v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  input.addEventListener('touchstart', (e) => {
    if (input.disabled || e.touches.length !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    const t = e.touches[0];
    ts = { id: t.identifier, x0: t.clientX, y0: t.clientY, v0: Number(input.value), mode: null, scrollTop0: panelScrollEl.scrollTop };
  }, { passive: false });

  input.addEventListener('touchmove', (e) => {
    if (!ts) return;
    const t = Array.from(e.touches).find((p) => p.identifier === ts.id);
    if (!t) return;
    e.preventDefault();
    const dx = t.clientX - ts.x0;
    const dy = t.clientY - ts.y0;
    if (!ts.mode) {
      if (Math.hypot(dx, dy) < 8) return;
      ts.mode = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'slider' : 'scroll';
    }
    if (ts.mode === 'slider') {
      const rect = input.getBoundingClientRect();
      const usable = Math.max(40, rect.width - 20);
      const { min, max } = stepCfg();
      emit(snap(ts.v0 + (dx / usable) * (max - min)));
    } else {
      panelScrollEl.scrollTop = ts.scrollTop0 - dy;
    }
  }, { passive: false });

  const finish = (e) => {
    if (!ts) return;
    if (e.cancelable) e.preventDefault();
    if (e.type === 'touchend' && !ts.mode) {
      const t = e.changedTouches[0];
      if (t) {
        const rect = input.getBoundingClientRect();
        const ratio = Math.min(1, Math.max(0, (t.clientX - rect.left - 10) / Math.max(40, rect.width - 20)));
        const { min, max } = stepCfg();
        emit(snap(min + ratio * (max - min)));
      }
    }
    suppressUntil = performance.now() + 400;
    ts = null;
  };
  input.addEventListener('touchend', finish, { passive: false });
  input.addEventListener('touchcancel', finish, { passive: false });
  input.addEventListener('click', (e) => {
    if (performance.now() < suppressUntil) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
}
for (const input of sliderInputs.values()) setupTouchRange(input);

const canvas = $('sceneCanvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setClearColor(0x000000, 0);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.5, 10000);
camera.position.set(40, -70, 220);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.085;
controls.rotateSpeed = 0.75;
controls.zoomSpeed = 0.9;
controls.zoomToCursor = true;
controls.panSpeed = 0.7;
controls.screenSpacePanning = true;
controls.minDistance = 12;
controls.maxDistance = 4000;

function createStudioEnvironment() {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x070a10);
  const addCard = (w, h, rgb, pos) => {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(rgb[0], rgb[1], rgb[2]), side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
  };
  addCard(22, 3.2, [5.5, 4.9, 4.0], [-12, 14, 10]);
  addCard(18, 2.4, [2.2, 3.6, 5.5], [15, 6, 8]);
  addCard(26, 4.0, [3.0, 2.6, 2.2], [0, -15, -6]);
  addCard(10, 10, [0.5, 0.58, 0.7], [0, 0, 22]);
  addCard(30, 30, [0.12, 0.14, 0.18], [0, -20, 0]);
  addCard(4, 22, [1.4, 1.2, 0.9], [-18, -2, -4]);
  addCard(18, 3.0, [3.6, 3.9, 4.4], [10, 14, -14]);
  addCard(15, 2.6, [3.0, 2.5, 2.0], [-14, -9, -14]);
  addCard(16, 16, [0.5, 0.56, 0.68], [0, -3, -22]);
  return envScene;
}

const pmrem = new THREE.PMREMGenerator(renderer);
const studioEnv = createStudioEnvironment();
const envRT = pmrem.fromScene(studioEnv, 0.035);
scene.environment = envRT.texture;
scene.environmentIntensity = 1.0;
studioEnv.traverse((obj) => {
  if (obj.isMesh) {
    obj.geometry.dispose();
    obj.material.dispose();
  }
});
pmrem.dispose();

const hemi = new THREE.HemisphereLight(0xd6e7ff, 0x1a2230, 0.3);
scene.add(hemi);

const keyLight = new THREE.DirectionalLight(0xfff0d8, 1.3);
keyLight.position.set(70, 110, 180);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.bias = -0.0002;
keyLight.shadow.normalBias = 0.04;
keyLight.shadow.radius = 4;
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0x78c8ff, 1.15);
rimLight.position.set(-120, -60, 100);
scene.add(rimLight);

const warmBack = new THREE.DirectionalLight(0xffc36b, 0.65);
warmBack.position.set(110, -90, -90);
scene.add(warmBack);

function createBrushedTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#9c9c9c';
  ctx.fillRect(0, 0, 512, 512);
  let seed = 20261229;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 2800; i++) {
    const r = Math.sqrt(rand()) * 256;
    const g = Math.floor(145 + rand() * 55);
    ctx.beginPath();
    ctx.arc(256, 256, r, 0, TAU);
    ctx.strokeStyle = `rgb(${g},${g},${g})`;
    ctx.lineWidth = 0.4 + rand() * 0.85;
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return tex;
}

const brushedTex = createBrushedTexture();
const mainMat = new THREE.MeshPhysicalMaterial({
  color: FINISHES.steel.main,
  metalness: 0.88,
  roughness: FINISHES.steel.roughness,
  roughnessMap: brushedTex,
  clearcoat: 0.05,
  clearcoatRoughness: 0.42,
  envMapIntensity: 1.0
});
const pinionMat = new THREE.MeshPhysicalMaterial({
  color: FINISHES.steel.pinion,
  metalness: 0.88,
  roughness: 0.48,
  roughnessMap: brushedTex,
  clearcoat: 0.05,
  clearcoatRoughness: 0.42,
  envMapIntensity: 1.0
});

const mainMesh = new THREE.Mesh(new THREE.BufferGeometry(), mainMat);
mainMesh.castShadow = true;
mainMesh.receiveShadow = true;
scene.add(mainMesh);

const pinionMesh = new THREE.Mesh(new THREE.BufferGeometry(), pinionMat);
pinionMesh.castShadow = true;
pinionMesh.receiveShadow = true;
pinionMesh.visible = false;
scene.add(pinionMesh);

const pitchLineMat = new THREE.LineDashedMaterial({ color: 0xf2b457, dashSize: 3, gapSize: 2, transparent: true, opacity: 0.92, depthWrite: false });
const baseLineMat = new THREE.LineDashedMaterial({ color: 0x62c8e8, dashSize: 2.2, gapSize: 2.2, transparent: true, opacity: 0.85, depthWrite: false });
const outerLineMat = new THREE.LineDashedMaterial({ color: 0xb6c6d8, dashSize: 1.5, gapSize: 2.6, transparent: true, opacity: 0.5, depthWrite: false });

const guideGroup = new THREE.Group();
scene.add(guideGroup);
const pinionGuide = new THREE.LineLoop(new THREE.BufferGeometry(), pitchLineMat);
pinionGuide.visible = false;
scene.add(pinionGuide);

let gridMesh = null;
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.3, depthWrite: false })
);
shadowPlane.receiveShadow = true;
scene.add(shadowPlane);

let mainProfile = null;
let pinionProfile = null;
let meshCheck = { overlap: false };
let lastFitDistance = 200;
let systemCenter = new THREE.Vector3();
let systemHalfW = 50;
let systemHalfH = 50;

function makeCircleLine(radius, material, zOffset) {
  const pts = [];
  const segments = 160;
  for (let i = 0; i < segments; i++) {
    const a = (TAU * i) / segments;
    pts.push(new THREE.Vector3(radius * Math.cos(a), radius * Math.sin(a), zOffset));
  }
  const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), material);
  line.computeLineDistances();
  line.renderOrder = 3;
  return line;
}

function rebuildGuides() {
  for (const child of [...guideGroup.children]) {
    child.geometry.dispose();
    guideGroup.remove(child);
  }
  const m = mainProfile.metrics;
  const frontZ = m.thickness / 2 + 0.35;
  pitchLineMat.dashSize = m.module * 0.85;
  pitchLineMat.gapSize = m.module * 0.55;
  baseLineMat.dashSize = m.module * 0.65;
  baseLineMat.gapSize = m.module * 0.65;
  guideGroup.add(makeCircleLine(m.rp, pitchLineMat, frontZ));
  guideGroup.add(makeCircleLine(m.rb, baseLineMat, frontZ));
  guideGroup.add(makeCircleLine(m.ra, outerLineMat, frontZ));
  guideGroup.visible = state.guides;

  pinionGuide.geometry.dispose();
  if (pinionProfile) {
    pinionGuide.geometry = makeCircleLine(pinionProfile.metrics.rp, pitchLineMat, frontZ).geometry;
    pinionGuide.position.set(pinionMesh.position.x, pinionMesh.position.y, 0);
  }
  pinionGuide.visible = state.guides && state.pairEnabled;
  $('guideLegend').style.opacity = state.guides ? '1' : '0.35';
}

function rebuildBackdrop() {
  const minX = -mainProfile.metrics.ra;
  const maxX = state.pairEnabled ? pinionMesh.position.x + pinionProfile.metrics.ra : mainProfile.metrics.ra;
  const minY = -Math.max(mainProfile.metrics.ra, state.pairEnabled ? pinionProfile.metrics.ra : 0);
  const maxY = -minY;
  systemCenter.set((minX + maxX) / 2, (minY + maxY) / 2, 0);
  systemHalfW = Math.max(10, (maxX - minX) / 2);
  systemHalfH = Math.max(10, (maxY - minY) / 2);

  const span = Math.max(maxX - minX, maxY - minY) * 1.75;
  const zBack = -mainProfile.metrics.thickness / 2 - Math.max(3, mainProfile.metrics.module * 1.2);
  if (gridMesh) {
    gridMesh.geometry.dispose();
    scene.remove(gridMesh);
  }
  const divisions = Math.max(20, Math.min(80, Math.round(span / (mainProfile.metrics.module * 3))));
  gridMesh = new THREE.GridHelper(span, divisions, 0x35516e, 0x203247);
  gridMesh.rotation.x = Math.PI / 2;
  gridMesh.position.set(systemCenter.x, systemCenter.y, zBack - 0.4);
  gridMesh.material.transparent = true;
  gridMesh.material.opacity = 0.32;
  gridMesh.material.depthWrite = false;
  scene.add(gridMesh);

  shadowPlane.position.set(systemCenter.x, systemCenter.y, zBack);
  shadowPlane.scale.set(span * 1.4, span * 1.4, 1);

  const sc = span * 0.75;
  keyLight.target.position.set(systemCenter.x, 0, 0);
  scene.add(keyLight.target);
  keyLight.shadow.camera.left = -sc;
  keyLight.shadow.camera.right = sc;
  keyLight.shadow.camera.top = sc;
  keyLight.shadow.camera.bottom = -sc;
  keyLight.shadow.camera.near = 10;
  keyLight.shadow.camera.far = 700;
  keyLight.position.set(systemCenter.x - span * 0.36, systemCenter.y + span * 0.42, span * 0.56);
  keyLight.shadow.camera.updateProjectionMatrix();

  controls.minDistance = Math.max(mainProfile.metrics.module * 4, mainProfile.metrics.thickness * 1.3);
  controls.maxDistance = span * 6;
}

function isMobileLayout() {
  return window.innerWidth <= 860;
}

function applyViewOffset() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  let leftInset;
  let rightInset;
  let topInset;
  let bottomInset;
  if (isMobileLayout()) {
    leftInset = 16;
    rightInset = 16;
    bottomInset = state.panelCollapsed ? 76 : Math.min(h * 0.5, $('controlPanel').offsetHeight + 24);
    const teleBottom = $('telemetryPanel').getBoundingClientRect().bottom;
    topInset = Math.min(teleBottom + 8, Math.max(64, h - bottomInset - 150));
  } else {
    leftInset = state.panelCollapsed ? 24 : $('controlPanel').offsetWidth + 36;
    rightInset = $('telemetryPanel').offsetWidth + 36;
    topInset = 78;
    bottomInset = 64;
  }
  const availW = Math.max(180, w - leftInset - rightInset);
  const availH = Math.max(160, h - topInset - bottomInset);
  const cxScreen = leftInset + availW / 2;
  const cyScreen = topInset + availH / 2;
  const ox = w / 2 - cxScreen;
  const oy = h / 2 - cyScreen;
  camera.setViewOffset(w, h, ox, oy, w, h);

  const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const dW = systemHalfW / (tanHalf * camera.aspect * (availW / w));
  const dH = systemHalfH / (tanHalf * (availH / h));
  lastFitDistance = Math.max(dW, dH) * 1.14 + mainProfile.metrics.thickness * 0.85;
  return { cxScreen, cyScreen, availW, availH };
}

const DEFAULT_DIR = new THREE.Vector3(0.3, -0.44, 1).normalize();

function frameCamera(mode = 'scale') {
  const oldTarget = controls.target.clone();
  const offset = camera.position.clone().sub(oldTarget);
  const oldLen = offset.length() || lastFitDistance;
  const dir = mode === 'reset' || oldLen < 1 ? DEFAULT_DIR.clone() : offset.normalize();
  applyViewOffset();
  const dist = mode === 'reset' ? lastFitDistance : THREE.MathUtils.clamp(oldLen * (lastFitDistance / (frameCamera.prevFit || lastFitDistance)), controls.minDistance, controls.maxDistance);
  frameCamera.prevFit = lastFitDistance;
  controls.target.copy(systemCenter);
  camera.position.copy(systemCenter).addScaledVector(dir, dist);
  controls.update();
}

function applyFinish(name) {
  if (!FINISHES[name]) return;
  state.finish = name;
  const f = FINISHES[name];
  mainMat.color.setHex(f.main);
  mainMat.roughness = f.roughness;
  mainMat.metalness = f.metalness;
  pinionMat.color.setHex(f.pinion);
  pinionMat.metalness = 0.88;
  document.querySelectorAll('.swatch').forEach((btn) => {
    const active = btn.dataset.finish === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function applyRotation() {
  mainMesh.rotation.z = state.masterAngle;
  mainMesh.updateMatrixWorld();
  if (pinionProfile) {
    const z1 = mainProfile.metrics.teeth;
    const z2 = pinionProfile.metrics.teeth;
    pinionMesh.rotation.z = meshPhase(state.masterAngle, z1, z2, 0);
    pinionMesh.updateMatrixWorld();
  }
}

function syncControlsFromState() {
  $('keywayToggle').checked = state.keyway;
  $('pairToggle').checked = state.pairEnabled;
  $('wireframeToggle').checked = state.wireframe;
  $('guidesToggle').checked = state.guides;
  $('pairSliderSlot').classList.toggle('disabled', !state.pairEnabled);
  sliderInputs.get('pinionTeeth').disabled = !state.pairEnabled;
  document.body.classList.toggle('panel-collapsed', state.panelCollapsed);
  $('panelToggle').setAttribute('aria-expanded', String(!state.panelCollapsed));
  applyFinish(state.finish);
  syncMotionButton();
}

function syncMotionButton() {
  $('toggleSpin').setAttribute('aria-pressed', String(state.autoSpin));
  $('spinIcon').textContent = state.autoSpin ? '❚❚' : '▶';
  $('spinLabel').textContent = state.autoSpin ? '暂停' : '旋转';
  $('motionState').textContent = state.autoSpin ? '自动旋转中' : '手动 / 惯性';
  $('motionState').classList.toggle('paused', !state.autoSpin);
}

function syncTelemetryUI() {
  const m = mainProfile.metrics;
  for (const cfg of SLIDERS) {
    const input = sliderInputs.get(cfg.key);
    if (cfg.key === 'bore') {
      input.max = String(m.boreMax);
      input.value = String(m.bore);
      $(`out-${cfg.key}`).textContent = cfg.format(m.bore);
    } else {
      input.value = String(state[cfg.key]);
      $(`out-${cfg.key}`).textContent = cfg.format(state[cfg.key]);
    }
  }

  const isHelical = Math.abs(m.helixAngle) > 1e-6;
  document.querySelector('label[for="slider-module"]').textContent = isHelical ? '法向模数 mₙ' : '模数 m（齿的大小）';
  document.querySelector('label[for="slider-pressureAngle"]').textContent = isHelical ? '法向压力角 αₙ' : '压力角 α';

  $('mPitch').textContent = `⌀ ${(m.rp * 2).toFixed(1)}`;
  $('mOuter').textContent = `⌀ ${(m.ra * 2).toFixed(1)}`;
  $('mRoot').textContent = `⌀ ${(m.rf * 2).toFixed(1)}`;
  $('mBase').textContent = `⌀ ${(m.rb * 2).toFixed(1)}`;
  $('helixRow').hidden = !isHelical;
  $('mtRow').hidden = !isHelical;
  $('overlapRow').hidden = !isHelical;
  if (isHelical) {
    $('mHelix').textContent = `${m.helixAngle > 0 ? '+' : ''}${m.helixAngle}° ${m.handLabel}`;
    $('mMt').textContent = `${m.transverseModule.toFixed(2)} mm`;
    $('mOverlap').textContent = `${m.overlapAxial.toFixed(2)}${m.overlapAxial >= 1 ? ' ✓' : ''}`;
    $('overlapRow').title = `轴向重合度 εβ = 齿宽 × sin|β| / (π × 法向模数)；≥1 表示全齿宽方向始终保持啮合。导程 L ≈ ${m.lead.toFixed(0)} mm`;
  }
  $('ratioRow').hidden = !state.pairEnabled;
  $('centerRow').hidden = !state.pairEnabled;
  $('pairRatioHint').hidden = !state.pairEnabled;
  if (state.pairEnabled && pinionProfile) {
    const z2 = pinionProfile.metrics.teeth;
    $('mRatio').textContent = `${(m.teeth / z2).toFixed(2)} : 1`;
    $('mCenter').textContent = `${(m.rp + pinionProfile.metrics.rp).toFixed(1)} mm`;
    $('pairRatioHint').textContent = isHelical
      ? `平行轴外啮合：主 ${m.handLabel}，小齿轮自动配 ${pinionProfile.metrics.handLabel}（${pinionProfile.metrics.helixAngle}°），转向相反`
      : `外啮合反向联动：小齿轮转速 = −${m.teeth}/${z2} × 主转速`;
  }

  const uBadge = $('undercutBadge');
  const pMetrics = state.pairEnabled && pinionProfile ? pinionProfile.metrics : null;
  if (m.undercut || (pMetrics && pMetrics.undercut)) {
    uBadge.className = 'badge warn';
    if (m.undercut && pMetrics?.undercut) {
      uBadge.textContent = `⚠ 两齿轮齿数均低于各自不根切下限（${m.zMin} / ${pMetrics.zMin}），齿根为径向近似`;
    } else if (m.undercut) {
      uBadge.textContent = `⚠ 主齿轮齿数 z=${m.teeth} 低于不根切下限 ${m.zMin}，齿根采用径向近似`;
    } else {
      uBadge.textContent = `⚠ 小齿轮 ${pMetrics.teeth} 齿低于不根切下限 ${pMetrics.zMin}，齿根采用径向近似`;
    }
  } else {
    uBadge.className = 'badge ok';
    uBadge.textContent = `✓ 无根切风险（不根切最少 ${m.zMin} 齿）`;
  }

  const meshBadge = $('meshBadge');
  meshBadge.hidden = !state.pairEnabled;
  if (state.pairEnabled) {
    const pUnder = pinionProfile.metrics.undercut || m.undercut;
    if (meshCheck.overlap) {
      meshBadge.className = 'badge bad';
      meshBadge.textContent = `✕ 检出齿廓干涉：试试增大齿数/压力角，或减小配对齿数差`;
    } else if (pUnder) {
      meshBadge.className = 'badge warn';
      meshBadge.textContent = '△ 当前模型未重叠，但含低于不根切齿数的齿形';
    } else {
      meshBadge.className = 'badge ok';
      meshBadge.textContent = isHelical
        ? '✓ 螺旋啮合扫描（32 相位 × 5 截面）：无齿廓干涉'
        : '✓ 啮合全周期扫描（48 相位）：无齿廓干涉';
    }
  }

  const notes = [];
  if (m.spokesNormalized) notes.push(`轮辐取 0（实心）或 3–8 根，已取 ${m.requestedSpokes} 根`);
  if (m.boreClamped) notes.push(`孔径受齿根圆限制，已自动取 ⌀${m.bore} mm 以保留轮毂壁厚`);
  if (m.spokesAdjusted) {
    notes.push(m.effectiveSpokes === 0
      ? `轮辐空间不足，主齿轮已自动改为实心轮盘`
      : `${m.requestedSpokes} 根轮辐会过细，主齿轮已自动调整为 ${m.effectiveSpokes} 根`);
  }
  if (state.pairEnabled && pinionProfile && pinionProfile.metrics.effectiveSpokes === 0) {
    notes.push('小齿轮根部空间较小，采用实心轮盘结构（更贴近真实小齿轮）');
  }
  if (isHelical && m.overlapAxial < 1) {
    notes.push(`轴向重合度 εβ=${m.overlapAxial.toFixed(2)} 小于 1；增大齿宽或螺旋角可达到 ≥1 的连续啮合`);
  }
  if (isHelical && !state.pairEnabled) {
    notes.push('平行轴斜齿轮配对需要大小相等、旋向相反的螺旋角；开启「配对啮合演示」会自动配好');
  }
  $('geometryNote').hidden = notes.length === 0;
  $('geometryNote').textContent = notes.join('；');
}

function rebuild(mode = 'scale') {
  pendingRebuildMode = null;
  mainProfile = buildGearProfile(state);
  state.bore = mainProfile.metrics.bore;
  state.spokes = mainProfile.metrics.requestedSpokes;

  mainMesh.geometry.dispose();
  mainMesh.geometry = createGearGeometry(mainProfile);

  if (state.pairEnabled) {
    pinionProfile = buildGearProfile({
      teeth: state.pinionTeeth,
      module: state.module,
      helixAngle: -state.helixAngle,
      pressureAngle: state.pressureAngle,
      thickness: state.thickness,
      bore: Math.min(state.bore, 48),
      spokes: Math.min(4, state.spokes),
      keyway: state.keyway
    });
    const dist = mainProfile.metrics.rp + pinionProfile.metrics.rp;
    pinionMesh.position.set(dist, 0, 0);
    pinionMesh.geometry.dispose();
    pinionMesh.geometry = createGearGeometry(pinionProfile);
    pinionMesh.visible = true;
    const isHelicalPair = Math.abs(state.helixAngle) > 1e-6;
    meshCheck = isHelicalPair
      ? checkMeshInterference(mainProfile, pinionProfile, 0, 32, 4, 5)
      : checkMeshInterference(mainProfile, pinionProfile, 0, 48);
  } else {
    pinionProfile = null;
    pinionMesh.visible = false;
    meshCheck = { overlap: false };
  }

  mainMat.wireframe = state.wireframe;
  pinionMat.wireframe = state.wireframe;
  applyRotation();
  rebuildGuides();
  rebuildBackdrop();
  syncControlsFromState();
  syncTelemetryUI();
  frameCamera(mode);
  refreshOccluderRects();
}

let pendingRebuildMode = null;
let rebuildQueued = false;
function scheduleRebuild(mode = 'scale') {
  pendingRebuildMode = pendingRebuildMode === 'reset' ? 'reset' : mode;
  if (rebuildQueued) return;
  rebuildQueued = true;
  requestAnimationFrame(() => {
    rebuildQueued = false;
    if (pendingRebuildMode) rebuild(pendingRebuildMode);
  });
}

const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const tmpPoint = new THREE.Vector3();

function setRayFromClient(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNdc, camera);
}

function pickGear(clientX, clientY) {
  setRayFromClient(clientX, clientY);
  const targets = state.pairEnabled ? [mainMesh, pinionMesh] : [mainMesh];
  const hits = raycaster.intersectObjects(targets, false);
  return hits.length ? hits[0].object : null;
}

function pickDragKind(clientX, clientY) {
  setRayFromClient(clientX, clientY);
  const p = raycaster.ray.intersectPlane(dragPlane, tmpPoint);
  if (p) {
    const rMain = mainProfile.metrics.ra * 1.04;
    const candidates = [];
    const dMain = Math.hypot(p.x, p.y) / rMain;
    if (dMain <= 1) candidates.push({ kind: 'main', ratio: dMain });
    if (state.pairEnabled && pinionProfile) {
      const rPin = pinionProfile.metrics.ra * 1.04;
      const dPin = Math.hypot(p.x - pinionMesh.position.x, p.y - pinionMesh.position.y) / rPin;
      if (dPin <= 1) candidates.push({ kind: 'pinion', ratio: dPin });
    }
    if (candidates.length) {
      candidates.sort((a, b) => a.ratio - b.ratio);
      return candidates[0].kind;
    }
  }
  const hit = pickGear(clientX, clientY);
  return hit ? (hit === pinionMesh ? 'pinion' : 'main') : null;
}

function createDragTrack(kind, clientX, clientY) {
  const centerWorld = kind === 'pinion' ? pinionMesh.position.clone() : new THREE.Vector3(0, 0, 0);
  const cScreen = toScreen(centerWorld);
  const ox = clientX - cScreen.x;
  const oy = clientY - cScreen.y;
  const rPx = Math.hypot(ox, oy);
  let tx = 1;
  let ty = 0;
  if (rPx > 24) {
    tx = oy / rPx;
    ty = -ox / rPx;
  }
  const leverPx = THREE.MathUtils.clamp(Math.max(rPx, 46), 46, 180);
  return { startX: clientX, startY: clientY, tx, ty, leverPx, lastAccum: 0 };
}

let drag = null;
let pinchMode = false;
let pinchPrevDist = 0;
let autoResumeAt = 0;
const activeTouches = new Map();

function touchDistance() {
  const arr = [...activeTouches.values()];
  if (arr.length < 2) return 0;
  return Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
}

function scheduleControlsEnable() {
  setTimeout(() => {
    if (!drag && !pinchMode && activeTouches.size === 0) controls.enabled = true;
  }, 0);
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
  if (e.pointerType === 'touch') activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (activeTouches.size >= 2) {
    if (drag || !controls.enabled) {
      drag = null;
      pinchMode = true;
      pinchPrevDist = touchDistance();
      state.coastOmega = 0;
      controls.enabled = false;
      canvas.classList.remove('grabbing');
    }
    return;
  }

  const kind = pickDragKind(e.clientX, e.clientY);
  if (!kind) return;
  controls.enabled = false;
  state.coastOmega = 0;
  drag = {
    pointerId: e.pointerId,
    kind,
    ...createDragTrack(kind, e.clientX, e.clientY),
    lastTime: performance.now(),
    velocity: 0
  };
  try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic or already captured */ }
  canvas.classList.add('grabbing');
});

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' && activeTouches.has(e.pointerId)) {
    activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  if (pinchMode) {
    const d = touchDistance();
    if (d > 8 && pinchPrevDist > 8) {
      const off = camera.position.clone().sub(controls.target);
      const scale = THREE.MathUtils.clamp(pinchPrevDist / d, 0.7, 1.4);
      const nextLen = THREE.MathUtils.clamp(off.length() * scale, controls.minDistance, controls.maxDistance);
      camera.position.copy(controls.target).add(off.setLength(nextLen));
      pinchPrevDist = d;
    }
    return;
  }

  if (drag && e.pointerId === drag.pointerId) {
    const now = performance.now();
    const dt = Math.max((now - drag.lastTime) / 1000, 0.004);
    const accum = ((e.clientX - drag.startX) * drag.tx + (e.clientY - drag.startY) * drag.ty) / drag.leverPx;
    const deltaGear = accum - drag.lastAccum;
    drag.lastAccum = accum;
    const dMaster = drag.kind === 'main'
      ? deltaGear
      : -deltaGear * (pinionProfile.metrics.teeth / mainProfile.metrics.teeth);
    state.masterAngle += dMaster;
    applyRotation();
    const instOmega = dMaster / dt;
    drag.velocity = drag.velocity * 0.5 + instOmega * 0.5;
    drag.lastTime = now;
    return;
  }

  if (e.pointerType === 'mouse' && e.buttons === 0) {
    canvas.style.cursor = pickDragKind(e.clientX, e.clientY) ? 'grab' : '';
  }
});

function endPointer(e) {
  if (e.pointerType === 'touch') activeTouches.delete(e.pointerId);

  if (pinchMode) {
    if (activeTouches.size < 2) {
      pinchMode = false;
      scheduleControlsEnable();
    }
    return;
  }

  if (!drag || e.pointerId !== drag.pointerId) return;
  const recent = performance.now() - drag.lastTime < 95;
  const v = drag.velocity;
  drag = null;
  canvas.classList.remove('grabbing');
  if (recent && Math.abs(v) > 0.25) state.coastOmega = THREE.MathUtils.clamp(v, -11, 11);
  autoResumeAt = performance.now() + 220;
  scheduleControlsEnable();
}

canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
window.addEventListener('blur', () => {
  if (drag) {
    drag = null;
    canvas.classList.remove('grabbing');
    scheduleControlsEnable();
  }
  activeTouches.clear();
  pinchMode = false;
});

$('toggleSpin').addEventListener('click', () => {
  state.autoSpin = !state.autoSpin;
  syncMotionButton();
});

$('nudgeBtn').addEventListener('click', () => {
  const dir = state.speedRpm < 0 ? -1 : 1;
  state.coastOmega = THREE.MathUtils.clamp(state.coastOmega + dir * 4.2, -14, 14);
});

$('keywayToggle').addEventListener('change', (e) => {
  state.keyway = e.target.checked;
  scheduleRebuild('scale');
});
$('pairToggle').addEventListener('change', (e) => {
  state.pairEnabled = e.target.checked;
  scheduleRebuild('reset');
});
$('wireframeToggle').addEventListener('change', (e) => {
  state.wireframe = e.target.checked;
  mainMat.wireframe = state.wireframe;
  pinionMat.wireframe = state.wireframe;
});
$('guidesToggle').addEventListener('change', (e) => {
  state.guides = e.target.checked;
  guideGroup.visible = state.guides;
  pinionGuide.visible = state.guides && state.pairEnabled;
  $('guideLegend').style.opacity = state.guides ? '1' : '0.35';
});

document.querySelectorAll('.swatch').forEach((btn) => {
  btn.addEventListener('click', () => applyFinish(btn.dataset.finish));
});

document.querySelectorAll('[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = PRESETS[btn.dataset.preset];
    if (!p) return;
    Object.assign(state, p);
    state.coastOmega = 0;
    state.masterAngle = 0.32;
    rebuild('reset');
    showToast(`已载入「${btn.querySelector('strong').textContent}」预设`);
  });
});

$('resetParams').addEventListener('click', () => {
  Object.assign(state, DEFAULT_GEAR);
  rebuild('reset');
  showToast('齿形参数已恢复默认（24 齿 · m4 · 20°）');
});

$('resetView').addEventListener('click', () => {
  frameCamera('reset');
  showToast('视角已复位');
});

$('panelToggle').addEventListener('click', () => {
  state.panelCollapsed = !state.panelCollapsed;
  document.body.classList.toggle('panel-collapsed', state.panelCollapsed);
  $('panelToggle').setAttribute('aria-expanded', String(!state.panelCollapsed));
  frameCamera('scale');
  refreshOccluderRects();
  setTimeout(refreshOccluderRects, 320);
});

window.addEventListener('keydown', (e) => {
  if (!$('swGuideModal').hidden) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSwModal();
    }
    return;
  }
  if (e.target instanceof Element && e.target.closest('button, input, textarea, select')) return;
  if (e.code === 'Space') {
    e.preventDefault();
    state.autoSpin = !state.autoSpin;
    syncMotionButton();
  } else if (e.key === 'r' || e.key === 'R') {
    frameCamera('reset');
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    state.masterAngle -= Math.PI / 36;
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    state.masterAngle += Math.PI / 36;
  } else if (e.key === 'w' || e.key === 'W') {
    state.wireframe = !state.wireframe;
    $('wireframeToggle').checked = state.wireframe;
    mainMat.wireframe = state.wireframe;
    pinionMat.wireframe = state.wireframe;
  }
});

function dxfFilenameFor(profile) {
  const m = profile.metrics;
  const helixTag = m.helixAngle ? `-beta${m.helixAngle}` : '';
  return `gear-sketch${helixTag}-z${m.teeth}-m${m.module}-b${m.thickness}.dxf`;
}

function openSwGuide(meta, filename) {
  const m = mainProfile.metrics;
  const isH = Math.abs(m.helixAngle) > 1e-6;
  $('swFileName').textContent = filename;
  document.querySelectorAll('.swThicknessInline').forEach((el) => { el.textContent = String(m.thickness); });
  $('swDxfSummary').innerHTML =
    `已按毫米单位导出（${meta.entityCount} 个草图实体，渐开线用平滑样条）：` +
    `齿数 <b>${m.teeth}</b> · 模数 <b>${m.module} mm</b> · 压力角 <b>${m.pressureAngle}°</b> · ` +
    `分度圆 <b>⌀${(m.rp * 2).toFixed(1)} mm</b> · 齿顶圆 <b>⌀${(m.ra * 2).toFixed(1)} mm</b> · ` +
    `中心孔 <b>⌀${m.bore} mm</b> · 齿宽 <b>${m.thickness} mm</b>`;

  if (isH) {
    $('swBossStep').innerHTML =
      `<b>先拉出齿顶圆毛坯 / 做直孔</b>：点 <b>特征 → 拉伸凸台/基体</b> 把圆柱毛坯拉伸到齿宽 <b class="swThicknessInline">${m.thickness}</b> mm；` +
      `中心孔和键槽用 <b>拉伸切除</b> 做直的通孔（斜齿轮的孔是沿轴直穿的，不要随齿一起扭成螺旋孔）。`;
  } else {
    $('swBossStep').innerHTML =
      `<b>改厚度 / 拉出 3D 零件</b>：点 <b>特征 → 拉伸凸台/基体</b>，拉伸深度填 <b class="swThicknessInline">${m.thickness}</b> mm（内环会自动留成通孔）。以后改厚度直接改拉伸深度。`;
  }

  const hNote = $('swHelixNote');
  if (isH) {
    hNote.hidden = false;
    hNote.textContent =
      `注意：当前是斜齿轮（螺旋角 ${m.helixAngle > 0 ? '+' : ''}${m.helixAngle}°，${m.handLabel}），这份 DXF 是中间截面齿廓，` +
      `不能直接直线拉伸当成斜齿轮（拉出来会是直齿）！导程 L ≈ ${m.lead.toFixed(1)} mm（做螺旋线时的螺距，旋向选${m.handLabel}）。` +
      `最稳妥的做法：用圆柱拉伸齿顶圆毛坯（⌀${(m.ra * 2).toFixed(1)} mm、厚 ${m.thickness} mm）+ 拉伸切除做直孔键槽，再沿螺旋线做扫描齿槽并圆周阵列；` +
      `只是想快速拉出可改实体的话，把螺旋角调回 0° 导出直齿轮草图最省事。`;
  } else {
    hNote.hidden = true;
    hNote.textContent = '';
  }
  $('swGuideModal').hidden = false;
}

function closeSwModal() {
  $('swGuideModal').hidden = true;
}

function exportDXF() {
  try {
    const { text, meta } = buildGearDXF(mainProfile);
    const filename = dxfFilenameFor(mainProfile);
    const blob = new Blob([text], { type: 'application/dxf;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    openSwGuide(meta, filename);
  } catch (err) {
    console.error(err);
    showToast('DXF 导出失败，请重试');
  }
}

$('exportDxf').addEventListener('click', exportDXF);
$('exportDxfMobile').addEventListener('click', exportDXF);
$('redownloadDxf').addEventListener('click', exportDXF);
$('closeSwModal').addEventListener('click', closeSwModal);
$('swGuideModal').addEventListener('click', (e) => {
  if (e.target === $('swGuideModal')) closeSwModal();
});

let toastTimer = 0;
function showToast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

$('exportStl').addEventListener('click', () => {
  try {
    const buffer = exportBinarySTL(mainMesh.geometry);
    const blob = new Blob([buffer], { type: 'model/stl' });
    const helixTag = mainProfile.metrics.helixAngle ? `-beta${mainProfile.metrics.helixAngle}` : '';
    const filename = `gear${helixTag}-z${mainProfile.metrics.teeth}-m${state.module}-b${mainProfile.metrics.thickness}.stl`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast(`已导出 ${filename}（${(buffer.byteLength / 1024).toFixed(0)} KB，单位毫米，单一封闭实体）`);
  } catch (err) {
    console.error(err);
    showToast('STL 导出失败，请重试');
  }
});

let cachedOccluderRects = [];
function refreshOccluderRects() {
  cachedOccluderRects = ['controlPanel', 'telemetryPanel']
    .filter((id) => id !== 'controlPanel' || !state.panelCollapsed)
    .map((id) => $(id).getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0);
}

const projA = new THREE.Vector3();
const projB = new THREE.Vector3();
function toScreen(v) {
  const p = v.clone().project(camera);
  return { x: (p.x * 0.5 + 0.5) * window.innerWidth, y: (-p.y * 0.5 + 0.5) * window.innerHeight, z: p.z };
}

function updateDimensionOverlay() {
  const group = $('dimGroup');
  if (!state.guides || !mainProfile) {
    group.style.display = 'none';
    return;
  }
  group.style.display = '';
  const m = mainProfile.metrics;
  const angle = state.masterAngle + 0.68;
  const z = m.thickness / 2 + 0.45;
  projA.set(m.rp * Math.cos(angle), m.rp * Math.sin(angle), z);
  projB.set(-m.rp * Math.cos(angle), -m.rp * Math.sin(angle), z);
  const a = toScreen(projA);
  const b = toScreen(projB);
  if (a.z > 1 || b.z > 1) {
    group.style.display = 'none';
    return;
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 30) {
    group.style.display = 'none';
    return;
  }
  let nx = dy / len;
  let ny = -dx / len;
  if (ny > 0) { nx = -nx; ny = -ny; }
  const mx = (a.x + b.x) / 2 + nx * 26;
  const my = (a.y + b.y) / 2 + ny * 26;
  const text = `分度圆 ⌀${(m.rp * 2).toFixed(1)} mm`;
  let tw = 18;
  for (const ch of text) tw += ch.charCodeAt(0) > 255 ? 12 : 7.2;

  const line = $('dimLine');
  line.setAttribute('x1', a.x.toFixed(1));
  line.setAttribute('y1', a.y.toFixed(1));
  line.setAttribute('x2', b.x.toFixed(1));
  line.setAttribute('y2', b.y.toFixed(1));
  for (const [id, p] of [['dimTickA', a], ['dimTickB', b]]) {
    const t = $(id);
    t.setAttribute('x1', (p.x - nx * 5).toFixed(1));
    t.setAttribute('y1', (p.y - ny * 5).toFixed(1));
    t.setAttribute('x2', (p.x + nx * 5).toFixed(1));
    t.setAttribute('y2', (p.y + ny * 5).toFixed(1));
  }
  const bg = $('dimLabelBg');
  const lx = mx - tw / 2;
  const ly = my - 12.5;
  const labelBlocked = cachedOccluderRects.some((r) => !(lx + tw < r.left || lx > r.right || ly + 25 < r.top || ly > r.bottom));
  bg.style.display = labelBlocked ? 'none' : '';
  bg.setAttribute('x', lx.toFixed(1));
  bg.setAttribute('y', ly.toFixed(1));
  bg.setAttribute('width', tw.toFixed(1));
  const label = $('dimLabel');
  label.style.display = labelBlocked ? 'none' : '';
  label.setAttribute('x', mx.toFixed(1));
  label.setAttribute('y', my.toFixed(1));
  label.textContent = text;
}

let lastTime = performance.now();
let measuredRpm = state.speedRpm;
let uiTimer = 0;

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(Math.max((now - lastTime) / 1000, 0), 0.05);
  lastTime = now;

  const before = state.masterAngle;
  if (!drag) {
    if (state.autoSpin && now >= autoResumeAt) {
      state.masterAngle += (state.speedRpm * TAU / 60) * dt;
    }
    if (Math.abs(state.coastOmega) > 0.004) {
      state.masterAngle += state.coastOmega * dt;
      state.coastOmega *= Math.exp(-2.1 * dt);
      state.coastOmega -= Math.sign(state.coastOmega) * Math.min(Math.abs(state.coastOmega), 0.45 * dt);
      if (Math.abs(state.coastOmega) < 0.01) state.coastOmega = 0;
    }
  }
  const instOmega = dt > 1e-5 ? (state.masterAngle - before) / dt : 0;
  const instRpm = (instOmega * 60) / TAU;
  measuredRpm += (instRpm - measuredRpm) * (drag ? 0.28 : 0.16);

  applyRotation();
  controls.update();
  renderer.render(scene, camera);
  updateDimensionOverlay();

  uiTimer += dt;
  if (uiTimer >= 0.05) {
    uiTimer = 0;
    const deg = ((state.masterAngle * 180 / Math.PI) % 360 + 360) % 360;
    $('angleValue').textContent = `${deg.toFixed(1)}°`;
    $('rpmValue').textContent = `${measuredRpm.toFixed(1)}`;
  }
}

function syncHintText() {
  const pill = document.querySelector('.hint-pill');
  if (window.innerWidth <= 860) {
    pill.innerHTML = '<span><b>按住齿轮任意位置</b> 拨动 / 甩动</span><i></i><span><b>拖空白</b> 转视角</span><i></i><span><b>双指</b> 缩放</span>';
  } else {
    pill.innerHTML = '<span><b>按住齿轮</b> 手拨 / 甩动</span><i></i><span><b>拖动空白</b> 环绕视角</span><i></i><span><b>滚轮</b> 缩放</span><i class="wide-only"></i><span class="wide-only"><b>空格</b> 暂停</span>';
  }
}

function onResize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  syncHintText();
  if (mainProfile) {
    applyViewOffset();
    frameCamera.prevFit = lastFitDistance;
  }
  refreshOccluderRects();
}
window.addEventListener('resize', onResize);
onResize();
rebuild('reset');
requestAnimationFrame(animate);

window.__GEAR_LAB__ = {
  ready: true,
  getState() {
    const m = mainProfile.metrics;
    return {
      ...state,
      boreApplied: m.bore,
      boreMax: m.boreMax,
      effectiveSpokes: m.effectiveSpokes,
      undercut: m.undercut,
      pinionUndercut: pinionProfile ? pinionProfile.metrics.undercut : false,
      pinionHelixAngle: pinionProfile ? pinionProfile.metrics.helixAngle : null,
      transverseModule: m.transverseModule,
      overlapAxial: m.overlapAxial,
      zMin: m.zMin,
      activeTouchCount: activeTouches.size,
      pinionSpokes: pinionProfile ? pinionProfile.metrics.effectiveSpokes : null,
      pinionVisible: pinionMesh.visible,
      pinionAngleRad: pinionMesh.rotation.z,
      masterAngleRad: mainMesh.rotation.z,
      meshOverlap: meshCheck.overlap,
      measuredRpm,
      cameraPosition: camera.position.toArray(),
      controlsTarget: controls.target.toArray(),
      metrics: { rp: m.rp, rb: m.rb, ra: m.ra, rf: m.rf, thickness: m.thickness },
      noteText: $('geometryNote').hidden ? '' : $('geometryNote').textContent,
      meshBadgeText: meshCheck && state.pairEnabled ? $('meshBadge').textContent : ''
    };
  },
  setParams(patch, mode = 'reset') {
    const allowed = ['teeth', 'module', 'helixAngle', 'pressureAngle', 'thickness', 'bore', 'spokes', 'keyway', 'pinionTeeth', 'pairEnabled', 'autoSpin', 'speedRpm', 'wireframe', 'guides', 'finish', 'panelCollapsed'];
    for (const k of allowed) if (k in patch) state[k] = patch[k];
    rebuild(mode);
    renderer.render(scene, camera);
  },
  setAngle(rad) {
    state.masterAngle = rad;
    state.coastOmega = 0;
    applyRotation();
    renderer.render(scene, camera);
    updateDimensionOverlay();
  },
  projectPoint(x, y, z) {
    return toScreen(new THREE.Vector3(x, y, z));
  },
  findGearScreenPoint(kind = 'main') {
    const profile = kind === 'pinion' ? pinionProfile : mainProfile;
    const mesh = kind === 'pinion' ? pinionMesh : mainMesh;
    if (!profile || !mesh.visible) return null;
    const m = profile.metrics;
    const r = m.effectiveSpokes > 0 ? (m.rimInner + m.rf) * 0.5 : m.rf * 0.78;
    for (let i = 0; i < 24; i++) {
      const localA = (TAU * i) / 24 + 0.13;
      const wx = r * Math.cos(localA);
      const wy = r * Math.sin(localA);
      const local = new THREE.Vector3(wx, wy, m.thickness * 0.2);
      local.applyAxisAngle(new THREE.Vector3(0, 0, 1), mesh.rotation.z);
      local.x += mesh.position.x;
      local.y += mesh.position.y;
      const s = toScreen(local);
      if (s.x < 4 || s.y < 4 || s.x > window.innerWidth - 4 || s.y > window.innerHeight - 4) continue;
      if (document.elementFromPoint(s.x, s.y) !== canvas) continue;
      setRayFromClient(s.x, s.y);
      if (raycaster.intersectObject(mesh, false).length > 0) return { x: s.x, y: s.y };
    }
    return null;
  },
  findBackgroundScreenPoint() {
    const candidates = [[0.52, 0.18], [0.5, 0.22], [0.58, 0.14], [0.4, 0.2]];
    for (const [fx, fy] of candidates) {
      const x = window.innerWidth * fx;
      const y = window.innerHeight * fy;
      if (document.elementFromPoint(x, y) === canvas && !pickDragKind(x, y)) return { x, y };
    }
    return null;
  },
  getCenterScreen() {
    return toScreen(new THREE.Vector3(0, 0, 0));
  },
  getGearCenterScreen(kind = 'main') {
    const mesh = kind === 'pinion' ? pinionMesh : mainMesh;
    return toScreen(mesh.position);
  },
  getTargetScreen() {
    return toScreen(controls.target);
  },
  analyzeCurrentGeometry() {
    return analyzeWatertight(mainMesh.geometry);
  },
  exportSTLBytes() {
    return exportBinarySTL(mainMesh.geometry);
  },
  exportDXFText() {
    return buildGearDXF(mainProfile).text;
  }
};
