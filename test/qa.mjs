import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser } from './cdp.mjs';
import { runMathTests, analyzeBinarySTL } from './math-qa.mjs';
import { makeDxfAuditCase } from './dxf-qa.mjs';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const standalone = path.resolve(root, '..', 'gear-lab.html');
const artifacts = path.join(root, 'test', 'artifacts');
const downloadDir = path.join(artifacts, 'downloads');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stlBounds(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = view.getUint32(80, true);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity, maxR = 0;
  for (let t = 0; t < n; t++) {
    const base = 84 + t * 50 + 12;
    for (let v = 0; v < 3; v++) {
      const o = base + v * 12;
      const x = view.getFloat32(o, true), y = view.getFloat32(o + 4, true), z = view.getFloat32(o + 8, true);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      maxR = Math.max(maxR, Math.hypot(x, y));
    }
  }
  return { minX, maxX, minY, maxY, minZ, maxZ, maxR, sizeX: maxX - minX, sizeY: maxY - minY, sizeZ: maxZ - minZ, triangles: n };
}

async function main() {
  fs.rmSync(artifacts, { recursive: true, force: true });
  fs.mkdirSync(downloadDir, { recursive: true });
  for (const f of fs.readdirSync(path.join(root, 'test'))) {
    if (/^shot-.*\.png$/.test(f)) fs.rmSync(path.join(root, 'test', f), { force: true });
  }

  console.log('1/8 纯数学、自交、流形与 STL 文件级测试…');
  const mathSummary = runMathTests();
  console.log('   通过:', JSON.stringify(mathSummary));

  console.log('2/8 启动无头 Chrome，通过 file:// 离线打开单文件…');
  const s = await launchBrowser({ width: 1440, height: 900 });
  const exceptions = [];
  const consoleErrors = [];
  const logErrors = [];
  const requests = [];
  s.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') logErrors.push(m.params.entry.text);
    if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
  });

  let helicalStlInfo = null;
  const getState = () => s.evaluate('window.__GEAR_LAB__.getState()');
  const setParams = async (patch, mode = 'reset') => {
    await s.evaluate(`window.__GEAR_LAB__.setParams(${JSON.stringify(patch)}, ${JSON.stringify(mode)}); true`);
    await s.sleep(60);
  };
  const setRange = async (key, value) => {
    await s.evaluate(`(() => { const el = document.getElementById('slider-${key}'); el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await s.sleep(130);
  };

  try {
    await s.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true }).catch(() =>
      s.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })
    );
    const fileUrl = pathToFileURL(standalone).href;
    await s.send('Page.navigate', { url: fileUrl });
    for (let i = 0; i < 200; i++) {
      if (await s.evaluate('Boolean(window.__GEAR_LAB__ && window.__GEAR_LAB__.ready)').catch(() => false)) break;
      await s.sleep(100);
    }
    await s.sleep(500);
    assert(await s.evaluate('Boolean(window.__GEAR_LAB__ && window.__GEAR_LAB__.ready)'), '页面初始化超时');

    const nonLocal = requests.filter((u) => !/^(file|data|blob):/.test(u));
    assert.deepEqual(nonLocal, [], `离线页面发起了外部网络请求: ${nonLocal.join(', ')}`);

    console.log('3/8 默认布局、防遮挡取景与初始实体检查…');
    await s.realClick('#toggleSpin');
    assert.equal((await getState()).autoSpin, false, '点击暂停按钮后 autoSpin 应变为 false');
    assert.match(await s.evaluate(`document.getElementById('motionState').textContent`), /手动/);
    await s.evaluate('window.__GEAR_LAB__.setAngle(0.45)');
    await s.sleep(150);

    let st = await getState();
    assert.equal(st.teeth, 24);
    assert.equal(st.effectiveSpokes, 5);
    assert.equal(st.undercut, false);
    const watertight0 = await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()');
    assert(watertight0.ok, `默认实体不封闭: ${JSON.stringify(watertight0)}`);

    const layout0 = await s.evaluate(`(() => {
      const api = window.__GEAR_LAB__;
      const st = api.getState();
      const panelR = document.getElementById('controlPanel').getBoundingClientRect();
      const teleR = document.getElementById('telemetryPanel').getBoundingClientRect();
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < 64; i++) {
        const a = i / 64 * Math.PI * 2;
        for (const z of [-st.metrics.thickness / 2, st.metrics.thickness / 2]) {
          const p = api.projectPoint(st.metrics.ra * Math.cos(a), st.metrics.ra * Math.sin(a), z);
          minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
      }
      return { minX, maxX, minY, maxY, panelRight: panelR.right, teleLeft: teleR.left, dimDisplay: getComputedStyle(document.getElementById('dimGroup')).display };
    })()`);
    assert(layout0.minX > layout0.panelRight + 4, `齿轮左缘被控制面板遮挡: ${JSON.stringify(layout0)}`);
    assert(layout0.maxX < layout0.teleLeft - 4, `齿轮右缘被状态面板遮挡: ${JSON.stringify(layout0)}`);
    assert(layout0.minY > 64 && layout0.maxY < 890, `齿轮上下超出安全区: ${JSON.stringify(layout0)}`);
    assert.equal(layout0.dimDisplay !== 'none', true, '尺寸标注默认应显示');
    await s.screenshot(path.join(artifacts, '01-default-steel.png'));

    console.log('4/8 真实鼠标：拨齿轮、甩动惯性、背景环绕、滚轮缩放…');
    const camBeforeDrag = st.cameraPosition;
    const pStart = await s.evaluate('window.__GEAR_LAB__.findGearScreenPoint("main")');
    assert(pStart, '找不到可命中的齿轮表面测试点');
    const center = await s.evaluate('window.__GEAR_LAB__.getCenterScreen()');
    const rDrag = Math.hypot(pStart.x - center.x, pStart.y - center.y);
    const a0 = Math.atan2(pStart.y - center.y, pStart.x - center.x);
    const dragPts = [pStart];
    for (let i = 1; i <= 10; i++) {
      const a = a0 - i * 0.075;
      dragPts.push({ x: center.x + rDrag * Math.cos(a), y: center.y + rDrag * Math.sin(a) });
    }
    const angleBefore = (await getState()).masterAngleRad;
    await s.dragPoints(dragPts, 9);
    const stAfterDrag = await getState();
    const dDrag = stAfterDrag.masterAngleRad - angleBefore;
    assert(dDrag > 0.2, `手拨齿轮角度变化异常: ${dDrag}`);
    for (let i = 0; i < 3; i++) assert(Math.abs(stAfterDrag.cameraPosition[i] - camBeforeDrag[i]) < 1e-3, '拨齿轮时相机不应移动');
    assert(Math.abs(stAfterDrag.coastOmega) > 0.15, `快速甩动后应有惯性角速度，实测 ${stAfterDrag.coastOmega}`);
    const angleAfterCoast0 = stAfterDrag.masterAngleRad;
    await s.sleep(180);
    const angleAfterCoast1 = (await getState()).masterAngleRad;
    assert(angleAfterCoast1 > angleAfterCoast0 + 0.02, '松手后惯性滑行没有继续转动');

    await s.evaluate('window.__GEAR_LAB__.setAngle(0.45)');
    const bg = await s.evaluate('window.__GEAR_LAB__.findBackgroundScreenPoint()');
    assert(bg, '找不到背景空白拖拽点');
    const camBeforeOrbit = (await getState()).cameraPosition;
    await s.dragPoints([
      bg,
      { x: bg.x + 35, y: bg.y + 10 },
      { x: bg.x + 75, y: bg.y + 22 },
      { x: bg.x + 120, y: bg.y + 35 }
    ], 25);
    const stAfterOrbit = await getState();
    const camMoved = Math.hypot(...stAfterOrbit.cameraPosition.map((v, i) => v - camBeforeOrbit[i]));
    assert(camMoved > 8, `拖背景应环绕视角，相机仅移动 ${camMoved}`);
    assert(Math.abs(stAfterOrbit.masterAngleRad - 0.45) < 1e-5, '拖背景转视角不应改变齿轮转角');

    const distBeforeWheel = Math.hypot(...stAfterOrbit.cameraPosition.map((v, i) => v - stAfterOrbit.controlsTarget[i]));
    await s.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: bg.x, y: bg.y, deltaX: 0, deltaY: -320 });
    await s.sleep(350);
    const stAfterWheel = await getState();
    const distAfterWheel = Math.hypot(...stAfterWheel.cameraPosition.map((v, i) => v - stAfterWheel.controlsTarget[i]));
    assert(distAfterWheel < distBeforeWheel * 0.95, `滚轮缩放无效: ${distBeforeWheel} -> ${distAfterWheel}`);

    await s.realClick('#resetView');
    await s.sleep(150);

    console.log('5/8 滑块、自动限幅、轮辐归一与开关…');
    await s.evaluate('document.querySelector(".panel-scroll").scrollTop = 0');
    const trackInfo = await s.evaluate(`(() => {
      const el = document.getElementById('slider-teeth');
      const r = el.getBoundingClientRect();
      const ratio = (Number(el.value) - Number(el.min)) / (Number(el.max) - Number(el.min));
      return { x: r.left + 7 + ratio * (r.width - 14), y: r.top + r.height / 2, w: r.width, value: Number(el.value) };
    })()`);
    await s.dragPoints([
      { x: trackInfo.x, y: trackInfo.y },
      { x: trackInfo.x + 22, y: trackInfo.y },
      { x: trackInfo.x + 48, y: trackInfo.y }
    ], 35);
    st = await getState();
    assert(st.teeth > trackInfo.value, `真实鼠标拖齿数滑块未生效: ${trackInfo.value} -> ${st.teeth}`);
    assert.equal(await s.evaluate(`document.getElementById('out-teeth').textContent`), `${st.teeth} 齿`);
    assert((await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()')).ok, '改齿数后实体不封闭');

    await setRange('teeth', 24);
    await setRange('bore', 40);
    await setRange('teeth', 12);
    await setRange('module', 2);
    st = await getState();
    assert.equal(st.boreApplied, st.boreMax, '孔径超过齿根圆允许上限时应自动钳制到上限');
    assert(st.boreApplied < 40, `极限孔径未收缩: ${st.boreApplied}`);
    assert.match(st.noteText, /孔径/);
    assert((await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()')).ok, '极限孔径实体不封闭');

    await setRange('spokes', 1);
    st = await getState();
    assert.equal(st.spokes, 3, '轮辐输入 1 应归一化为 3');
    assert(![1, 2].includes(st.effectiveSpokes));
    assert((await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()')).ok);

    await s.realClick('#resetParams');
    await s.sleep(80);
    st = await getState();
    assert.equal(st.teeth, 24);
    assert.equal(st.module, 4);
    assert.equal(st.effectiveSpokes, 5);

    await s.realClick('#wireframeToggle');
    assert.equal((await getState()).wireframe, true);
    await s.realClick('#wireframeToggle');
    assert.equal((await getState()).wireframe, false);

    await s.realClick('#guidesToggle');
    await s.sleep(80);
    assert.equal(await s.evaluate(`getComputedStyle(document.getElementById('dimGroup')).display`), 'none');
    await s.realClick('#guidesToggle');
    await s.sleep(80);
    assert.notEqual(await s.evaluate(`getComputedStyle(document.getElementById('dimGroup')).display`), 'none');

    console.log('6/8 啮合联动、传动比、拨小齿轮、干涉警告与预设…');
    await s.evaluate('document.querySelector(".panel-scroll").scrollTop = 0');
    await s.realClick('#pairToggle');
    await s.sleep(160);
    st = await getState();
    assert(st.pairEnabled && st.pinionVisible, '啮合演示开启后小齿轮应可见');
    assert.equal(st.meshOverlap, false);
    assert.match(st.meshBadgeText, /无齿廓干涉/);
    assert.equal(await s.evaluate(`document.getElementById('mRatio').textContent`), '1.33 : 1');
    assert.equal(await s.evaluate(`document.getElementById('mCenter').textContent`), '84.0 mm');

    await s.evaluate('window.__GEAR_LAB__.setParams({ autoSpin: true, speedRpm: 12 }, "reset")');
    const k0 = await getState();
    await s.sleep(650);
    const k1 = await getState();
    const dM = k1.masterAngleRad - k0.masterAngleRad;
    const dP = k1.pinionAngleRad - k0.pinionAngleRad;
    assert(dM > 0.1 && dP < -0.1, `啮合转向应相反且都在动: dM=${dM}, dP=${dP}`);
    assert(Math.abs(-dP / dM - 24 / 18) < 0.02, `实测角速度比应为 -24/18，实测 ${-dP / dM}`);

    await s.realClick('#toggleSpin');
    assert.equal((await getState()).autoSpin, false);
    await s.evaluate('window.__GEAR_LAB__.setAngle(0.35)');
    const pinPt = await s.evaluate('window.__GEAR_LAB__.findGearScreenPoint("pinion")');
    const pinC = await s.evaluate('window.__GEAR_LAB__.getGearCenterScreen("pinion")');
    assert(pinPt && pinC, '找不到小齿轮可命中拖拽点');
    const pr = Math.hypot(pinPt.x - pinC.x, pinPt.y - pinC.y);
    const pa0 = Math.atan2(pinPt.y - pinC.y, pinPt.x - pinC.x);
    const pPts = [pinPt];
    for (let i = 1; i <= 8; i++) {
      const a = pa0 + i * 0.07;
      pPts.push({ x: pinC.x + pr * Math.cos(a), y: pinC.y + pr * Math.sin(a) });
    }
    const bDragP = await getState();
    await s.dragPoints(pPts, 16);
    const aDragP = await getState();
    const mDelta = aDragP.masterAngleRad - bDragP.masterAngleRad;
    const pDelta = aDragP.pinionAngleRad - bDragP.pinionAngleRad;
    assert(Math.abs(pDelta) > 0.08, `直接拨小齿轮未转动: ${pDelta}`);
    assert(mDelta * pDelta < 0, '拨小齿轮时主齿轮应反向联动');
    assert(Math.abs(mDelta / pDelta) > 0.5 && Math.abs(mDelta / pDelta) < 1.05, `拨小齿轮传动比异常: ${mDelta / pDelta}`);

    await setParams({ pairEnabled: true, finish: 'steel', autoSpin: false }, 'reset');
    await s.evaluate('window.__GEAR_LAB__.setAngle(0.2)');
    await s.sleep(120);
    await s.screenshot(path.join(artifacts, '02-pair-overview.png'));

    const contactPt = await s.evaluate(`window.__GEAR_LAB__.projectPoint(48, 0, 9)`);
    for (let i = 0; i < 9; i++) {
      await s.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: contactPt.x, y: contactPt.y, deltaX: 0, deltaY: -220 });
      await s.sleep(70);
    }
    await s.sleep(450);
    const labelOverlap = await s.evaluate(`(() => {
      const bg = document.getElementById('dimLabelBg');
      if (getComputedStyle(bg).display === 'none') return false;
      const r = bg.getBoundingClientRect();
      for (const id of ['controlPanel', 'telemetryPanel']) {
        const p = document.getElementById(id).getBoundingClientRect();
        if (!(r.right < p.left || r.left > p.right || r.bottom < p.top || r.top > p.bottom)) return true;
      }
      return false;
    })()`);
    assert.equal(labelOverlap, false, '特写时尺寸角标不应半截叠在面板上');
    await s.screenshot(path.join(artifacts, '03-pair-contact-closeup.png'));
    await s.realClick('#resetView');

    await setParams({ teeth: 36, pinionTeeth: 12, pressureAngle: 14.5, pairEnabled: true }, 'reset');
    st = await getState();
    assert.equal(st.meshOverlap, true, '36:12 α14.5 应检出齿廓干涉');
    assert.match(st.meshBadgeText, /干涉/);
    assert.equal(await s.evaluate(`document.getElementById('meshBadge').classList.contains('bad')`), true, '干涉警告徽标应为红色 bad 样式');
    assert.equal(st.pinionUndercut, true, '14.5° 下小齿轮 12 齿应触发根切状态');
    assert.equal(await s.evaluate(`document.getElementById('undercutBadge').classList.contains('warn')`), true, '小齿轮根切时根切徽标也应变黄警告');
    await s.screenshot(path.join(artifacts, '04-interference-warning.png'));

    await s.realClick('[data-preset="highRatio"]');
    await s.sleep(150);
    st = await getState();
    assert.equal(st.teeth, 48);
    assert.equal(st.pinionTeeth, 18);
    assert(st.pairEnabled && st.meshOverlap === false && st.undercut === false);
    assert.equal(st.finish, 'brass');
    assert.equal(await s.evaluate(`document.getElementById('mRatio').textContent`), '2.67 : 1');
    assert((await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()')).ok);
    await s.screenshot(path.join(artifacts, '05-preset-high-ratio.png'));

    await s.realClick('[data-preset="heavy"]');
    await s.sleep(150);
    st = await getState();
    assert.equal(st.teeth, 16);
    assert.equal(st.module, 6);
    assert.equal(st.pressureAngle, 25);
    assert.equal(st.effectiveSpokes, 4);
    assert(st.pairEnabled && st.meshOverlap === false && st.undercut === false);
    assert.equal(st.finish, 'crimson');
    assert((await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()')).ok);
    await s.screenshot(path.join(artifacts, '06-preset-heavy.png'));

    console.log('6b 斜齿轮：预设、旋向配对、轴向多截面啮合、左旋滑块与斜齿 STL…');
    await s.realClick('[data-preset="helical"]');
    await s.sleep(180);
    st = await getState();
    assert.equal(st.helixAngle, 20);
    assert.equal(st.pinionHelixAngle, -20, '平行轴外啮合斜齿小齿轮应自动取相反旋向');
    assert(st.pairEnabled && st.pinionVisible);
    assert.equal(st.meshOverlap, false, `斜齿轮预设不应干涉: ${st.meshBadgeText}`);
    assert.equal(st.undercut, false);
    assert.equal(st.pinionUndercut, false);
    assert(st.overlapAxial > 1, `斜齿轮预设轴向重合度应大于 1，实测 ${st.overlapAxial}`);
    assert.equal(st.effectiveSpokes, 5);
    assert.match(st.meshBadgeText, /5 截面/);
    assert.match(await s.evaluate(`document.getElementById('mHelix').textContent`), /右旋/);
    assert.match(await s.evaluate(`document.getElementById('mMt').textContent`), /3\.19 mm/);
    assert.equal(await s.evaluate(`document.getElementById('helixRow').hidden`), false);
    assert.equal(await s.evaluate(`document.getElementById('out-helixAngle').textContent`), '+20°（右旋）');
    assert((await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()')).ok, '斜齿轮扭转实体不封闭');

    await s.realClick('#toggleSpin');
    assert.equal((await getState()).autoSpin, false);
    await s.evaluate('window.__GEAR_LAB__.setAngle(0.4); document.querySelector(".panel-scroll").scrollTop = 0;');
    await s.sleep(150);
    await s.screenshot(path.join(artifacts, '06b-helical-pair.png'));

    const bgHel = await s.evaluate('window.__GEAR_LAB__.findBackgroundScreenPoint()');
    await s.dragPoints([
      bgHel,
      { x: bgHel.x - 30, y: bgHel.y + 45 },
      { x: bgHel.x - 65, y: bgHel.y + 95 }
    ], 30);
    await s.sleep(200);
    await s.screenshot(path.join(artifacts, '06c-helical-oblique.png'));
    await s.realClick('#resetView');

    await setRange('helixAngle', -25);
    st = await getState();
    assert.equal(st.helixAngle, -25);
    assert.equal(st.pinionHelixAngle, 25);
    assert.equal(st.meshOverlap, false, `左旋 -25° 配对多截面不应干涉: ${st.meshBadgeText}`);
    assert.equal(await s.evaluate(`document.getElementById('out-helixAngle').textContent`), '-25°（左旋）');
    assert.match(await s.evaluate(`document.getElementById('mHelix').textContent`), /左旋/);
    assert((await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()')).ok);

    await setRange('helixAngle', 0);
    st = await getState();
    assert.equal(st.helixAngle, 0);
    assert.equal(st.pinionHelixAngle, 0);
    assert.equal(await s.evaluate(`document.getElementById('helixRow').hidden`), true, '螺旋角回到 0 时应隐藏斜齿指标');
    assert.equal(await s.evaluate(`document.getElementById('out-helixAngle').textContent`), '0°（直齿）');
    assert.match(st.meshBadgeText, /48 相位/);
    assert((await s.evaluate('window.__GEAR_LAB__.analyzeCurrentGeometry()')).ok);

    await setRange('helixAngle', 20);
    assert.equal((await getState()).helixAngle, 20);
    for (const f of fs.readdirSync(downloadDir)) fs.rmSync(path.join(downloadDir, f), { force: true });
    await s.realClick('#exportStl');
    let hStlPath = null;
    for (let i = 0; i < 100; i++) {
      const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.stl'));
      if (files.length) {
        const cand = path.join(downloadDir, files[0]);
        const s1 = fs.statSync(cand).size;
        await s.sleep(200);
        if (s1 > 10000 && s1 === fs.statSync(cand).size) {
          hStlPath = cand;
          break;
        }
      }
      await s.sleep(100);
    }
    assert(hStlPath && path.basename(hStlPath) === 'gear-beta20-z28-m3-b28.stl', `斜齿 STL 文件名异常: ${hStlPath}`);
    const hBuf = fs.readFileSync(hStlPath);
    const hMan = analyzeBinarySTL(hBuf);
    assert(hMan.ok && hMan.degenerate === 0, `斜齿轮 STL 非封闭实体: ${JSON.stringify(hMan)}`);
    const hBounds = stlBounds(hBuf);
    assert(Math.abs(hBounds.sizeZ - 28) < 1e-3, `斜齿 STL 齿宽应为 28mm，实测 ${hBounds.sizeZ}`);
    st = await getState();
    assert(Math.abs(hBounds.maxR - st.metrics.ra) < 0.05, `斜齿 STL 齿顶半径偏差: ${hBounds.maxR} vs ${st.metrics.ra}`);
    helicalStlInfo = { file: path.basename(hStlPath), bytes: hBuf.byteLength, triangles: hMan.triCount, sizeZ: Number(hBounds.sizeZ.toFixed(4)), maxR: Number(hBounds.maxR.toFixed(3)) };
    console.log('   斜齿 STL 核验通过:', JSON.stringify(helicalStlInfo));

    await s.realClick('[data-preset="classic"]');
    await s.sleep(120);
    await s.evaluate('document.activeElement && document.activeElement.blur()');
    const spinBeforeKey = (await getState()).autoSpin;
    await s.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: ' ', code: 'Space' });
    await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
    await s.sleep(80);
    assert.notEqual((await getState()).autoSpin, spinBeforeKey, '空格键应切换旋转状态');
    await s.evaluate('window.__GEAR_LAB__.setParams({ autoSpin: false }, "reset")');

    console.log('7/8 真实点击导出 STL，核验下载文件流形与毫米尺寸…');
    for (const f of fs.readdirSync(downloadDir)) fs.rmSync(path.join(downloadDir, f), { force: true });
    await s.realClick('#exportStl');
    let stlPath = null;
    for (let i = 0; i < 100; i++) {
      const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.stl'));
      if (files.length) {
        const candidate = path.join(downloadDir, files[0]);
        const s1 = fs.statSync(candidate).size;
        await s.sleep(200);
        const s2 = fs.statSync(candidate).size;
        if (s1 > 10000 && s1 === s2) {
          stlPath = candidate;
          break;
        }
      }
      await s.sleep(100);
    }
    assert(stlPath && fs.existsSync(stlPath), '点击导出 STL 后未在下载目录找到完整文件');
    assert.equal(path.basename(stlPath), 'gear-z24-m4-b18.stl');
    const stlBuf = fs.readFileSync(stlPath);
    const stlManifold = analyzeBinarySTL(stlBuf);
    assert(stlManifold.ok && stlManifold.degenerate === 0, `下载的 STL 非封闭流形: ${JSON.stringify(stlManifold)}`);
    const bounds = stlBounds(stlBuf);
    assert(Math.abs(bounds.sizeZ - 18) < 1e-3, `STL 厚度应为 18mm，实测 ${bounds.sizeZ}`);
    assert(Math.abs(bounds.maxR - 52) < 0.05, `STL 齿顶半径应为 52mm（m4 z24），实测 ${bounds.maxR}`);
    assert(Math.abs((await getState()).teeth - 24) < 1e-6);
    assert.match(await s.evaluate(`document.getElementById('toast').textContent`), /毫米/);
    console.log('   下载 STL 核验通过:', JSON.stringify({ file: path.basename(stlPath), bytes: stlBuf.byteLength, ...bounds }));

    console.log('7b 导出 DXF：真实下载、弹窗提示、移动端外不越界与 ezdxf 独立审计…');
    const dxfAuditCases = [];
    for (const [kind, presetSel, raw, expectedName] of [
      ['spur', '[data-preset="classic"]', { teeth: 24, module: 4, helixAngle: 0, pressureAngle: 20, thickness: 18, bore: 20, spokes: 5, keyway: true }, 'gear-sketch-z24-m4-b18.dxf'],
      ['helical', '[data-preset="helical"]', { teeth: 28, module: 3, helixAngle: 20, pressureAngle: 20, thickness: 28, bore: 22, spokes: 5, keyway: true }, 'gear-sketch-beta20-z28-m3-b28.dxf']
    ]) {
      await s.realClick(presetSel);
      await s.sleep(120);
      await s.evaluate('window.__GEAR_LAB__.setParams({ autoSpin: false }, "reset")');
      const prevTarget = path.join(downloadDir, expectedName);
      if (fs.existsSync(prevTarget)) fs.rmSync(prevTarget, { force: true });
      const expectedText = await s.evaluate('window.__GEAR_LAB__.exportDXFText()');
      await s.realClick('#exportDxf');
      const targetDxf = path.join(downloadDir, expectedName);
      let okFile = false;
      for (let i = 0; i < 100; i++) {
        if (fs.existsSync(targetDxf)) {
          const s1 = fs.statSync(targetDxf).size;
          await s.sleep(180);
          if (s1 > 5000 && s1 === fs.statSync(targetDxf).size) {
            okFile = true;
            break;
          }
        }
        await s.sleep(100);
      }
      assert(okFile && fs.existsSync(targetDxf), `${kind} 点击导出 DXF 未生成完整下载文件`);
      const downloadedText = fs.readFileSync(targetDxf, 'utf8');
      assert.equal(downloadedText, expectedText, `${kind} 下载的 DXF 内容与页面生成内容不一致`);

      const modalState = await s.evaluate(`(() => {
        const m = document.getElementById('swGuideModal');
        const card = m.querySelector('.modal-card').getBoundingClientRect();
        const btn = document.getElementById('closeSwModal');
        const br = btn.getBoundingClientRect();
        return {
          open: !m.hidden,
          thickness: document.querySelector('.swThicknessInline').textContent,
          bossText: document.getElementById('swBossStep').textContent,
          fileName: document.getElementById('swFileName').textContent,
          helixNoteShown: !document.getElementById('swHelixNote').hidden,
          helixNoteText: document.getElementById('swHelixNote').textContent,
          modalText: m.textContent,
          rect: { left: card.left, right: card.right, top: card.top, bottom: card.bottom },
          closeHit: (() => { const h = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2); return h === btn || btn.contains(h); })()
        };
      })()`);
      assert(modalState.open, `${kind} 导出后未弹出 SolidWorks 引导窗口`);
      assert.equal(modalState.fileName, expectedName);
      assert.equal(modalState.thickness, String(raw.thickness));
      assert.equal(modalState.helixNoteShown, kind === 'helical');
      assert.match(modalState.modalText, /导入为参考/);
      assert.match(modalState.modalText, /毫米/);
      assert(modalState.closeHit, `${kind} 弹窗关闭按钮被遮挡`);
      assert(modalState.rect.left >= 0 && modalState.rect.right <= 1440 && modalState.rect.top >= 0 && modalState.rect.bottom <= 900, `${kind} 弹窗超出视口`);
      if (kind === 'spur') {
        await s.screenshot(path.join(artifacts, '09-dxf-modal-spur.png'));
      } else {
        assert.match(modalState.bossText, /毛坯/);
        assert.match(modalState.bossText, /拉伸切除/);
        assert.match(modalState.helixNoteText, /导程/);
        assert.match(modalState.helixNoteText, /不能直接直线拉伸/);
        await s.screenshot(path.join(artifacts, '10-dxf-modal-helical.png'));
      }
      await s.realClick('#closeSwModal');
      assert.equal(await s.evaluate(`document.getElementById('swGuideModal').hidden`), true, `${kind} 点击「知道了」后弹窗未关闭`);

      const auditCase = makeDxfAuditCase(`browser-download-${kind}`, raw);
      auditCase.dxfPath = targetDxf;
      dxfAuditCases.push(auditCase);
    }
    const dlManifestPath = path.join(downloadDir, 'downloaded-dxf-audit.json');
    fs.writeFileSync(dlManifestPath, JSON.stringify(dxfAuditCases), 'utf-8');
    const dlPyOut = execFileSync('D:\\Python\\python.exe', ['-I', path.join(root, 'test', 'dxf-audit.py'), dlManifestPath], {
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 8 * 1024 * 1024
    }).trim();
    const dlAuditResults = JSON.parse(dlPyOut);
    assert.equal(dlAuditResults.length, 2);
    const dxfDownloadSummary = dxfAuditCases.map((c) => ({ file: path.basename(c.dxfPath), bytes: fs.statSync(c.dxfPath).size }));
    console.log('   浏览器下载的两份 DXF 均通过 ezdxf 审计:', JSON.stringify(dxfDownloadSummary));

    console.log('8/8 手机视口（390×844）重载与面板开合、按钮惯性…');
    await s.setViewport(390, 844, 1);
    await s.send('Page.reload', { ignoreCache: true });
    for (let i = 0; i < 200; i++) {
      if (await s.evaluate('Boolean(window.__GEAR_LAB__ && window.__GEAR_LAB__.ready)').catch(() => false)) break;
      await s.sleep(100);
    }
    await s.sleep(400);
    st = await getState();
    assert.equal(st.panelCollapsed, true, '手机端首次加载应默认收起参数面板');
    assert.equal(await s.evaluate(`document.getElementById('panelToggle').getAttribute('aria-expanded')`), 'false');
    const mobileGearPt = await s.evaluate('window.__GEAR_LAB__.findGearScreenPoint("main")');
    assert(mobileGearPt, '手机收起面板时应能直接点到齿轮');
    await s.evaluate('window.__GEAR_LAB__.setParams({ autoSpin: false }, "reset"); window.__GEAR_LAB__.setAngle(0.45);');
    await s.sleep(120);
    await s.screenshot(path.join(artifacts, '07-mobile-collapsed.png'));

    await s.realClick('#panelToggle');
    await s.sleep(300);
    st = await getState();
    assert.equal(st.panelCollapsed, false);
    assert.equal(await s.evaluate(`document.getElementById('panelToggle').getAttribute('aria-expanded')`), 'true');
    const mPanelRect = await s.evaluate(`(() => { const r = document.getElementById('controlPanel').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; })()`);
    assert(mPanelRect.top >= 0 && mPanelRect.bottom <= 845 && mPanelRect.left >= 0 && mPanelRect.right <= 390, `手机底部面板越界: ${JSON.stringify(mPanelRect)}`);
    await s.evaluate('window.__GEAR_LAB__.setParams({ autoSpin: false }, "reset"); window.__GEAR_LAB__.setAngle(0.45);');
    await s.sleep(150);
    const openFit = await s.evaluate(`(() => {
      const api = window.__GEAR_LAB__;
      const st = api.getState();
      const teleB = document.getElementById('telemetryPanel').getBoundingClientRect().bottom;
      const panelT = document.getElementById('controlPanel').getBoundingClientRect().top;
      let minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < 48; i++) {
        const a = i / 48 * Math.PI * 2;
        const p = api.projectPoint(st.metrics.ra * Math.cos(a), st.metrics.ra * Math.sin(a), st.metrics.thickness / 2);
        minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      }
      return { minY, maxY, teleB, panelT };
    })()`);
    assert(openFit.maxY < openFit.panelT - 4, `手机展开面板时齿轮伸进底部面板: ${JSON.stringify(openFit)}`);
    assert(openFit.minY > openFit.teleB, `手机展开面板时齿轮顶到状态卡: ${JSON.stringify(openFit)}`);
    await s.screenshot(path.join(artifacts, '08-mobile-panel-open.png'));

    await s.realClick('#nudgeBtn');
    await s.sleep(120);
    assert(Math.abs((await getState()).coastOmega) > 0.2, '手机面板“轻拨一下”按钮未产生惯性转动');

    await s.realClick('#panelToggle');
    await s.sleep(300);
    assert.equal((await getState()).panelCollapsed, true);

    const relevantLogErrors = logErrors.filter((t) => !/favicon\.ico/i.test(t));
    assert.deepEqual(exceptions, [], `运行期异常: ${exceptions.join('\n')}`);
    assert.deepEqual(consoleErrors, [], `console.error: ${consoleErrors.join('\n')}`);
    assert.deepEqual(relevantLogErrors, [], `浏览器日志错误: ${relevantLogErrors.join('\n')}`);

    const summary = {
      ok: true,
      math: mathSummary,
      watertightDefaultTriangles: watertight0.triangles,
      handDragDeltaRad: Number(dDrag.toFixed(3)),
      coastOmegaAfterFlick: Number(stAfterDrag.coastOmega.toFixed(3)),
      pairSpeedRatio: Number((-dP / dM).toFixed(4)),
      helicalStl: helicalStlInfo,
      dxfDownloads: dxfDownloadSummary,
      stlBytes: stlBuf.byteLength,
      stlTriangles: stlManifold.triCount,
      screenshots: fs.readdirSync(artifacts).filter((f) => f.endsWith('.png')).sort(),
      externalRequests: nonLocal.length,
      pageErrors: exceptions.length + consoleErrors.length + relevantLogErrors.length
    };
    fs.writeFileSync(path.join(artifacts, 'qa-report.json'), JSON.stringify(summary, null, 2), 'utf8');
    console.log('\n全部 QA 通过:\n' + JSON.stringify(summary, null, 2));
  } finally {
    await s.close();
  }
}

main().catch((err) => {
  console.error('QA FAILED:', err);
  process.exitCode = 1;
});
