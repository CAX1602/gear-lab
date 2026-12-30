import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser } from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = path.join(root, 'index.html');
const artifacts = path.join(root, 'test', 'artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runTouchSuite(browser, label) {
  const s = browser;
  await s.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await s.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await s.send('Emulation.setUserAgentOverride', {
    userAgent: label.includes('鸿蒙')
      ? 'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 ArkWeb/6.0 Mobile Safari/537.36'
      : 'Mozilla/5.0 (Linux; Android 14; 23013RK75C) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
  });

  const errors = [];
  const onMsg = (m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error');
  };
  s.on(onMsg);

  const touch = (type, pts) => s.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: pts.map((p) => ({ x: p.x, y: p.y, id: p.id ?? 0, radiusX: 7, radiusY: 7, force: 1 }))
  });
  const getState = () => s.evaluate('window.__GEAR_LAB__.getState()');
  const tap = async (x, y) => {
    await touch('touchStart', [{ x, y, id: 0 }]);
    await sleep(45);
    await touch('touchEnd', []);
    await sleep(120);
  };
  const tapSelector = async (sel) => {
    await s.evaluate(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await sleep(100);
    const pt = await s.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, ok: Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el))) };
    })()`);
    assert(pt.ok, `${label} 触摸目标被遮挡: ${sel}`);
    await tap(pt.x, pt.y);
  };

  await s.send('Page.navigate', { url: pathToFileURL(htmlPath).href });
  for (let i = 0; i < 200; i++) {
    if (await s.evaluate('Boolean(window.__GEAR_LAB__ && window.__GEAR_LAB__.ready)').catch(() => false)) break;
    await sleep(100);
  }
  await sleep(400);

  let st = await getState();
  assert.equal(st.panelCollapsed, true, `${label} 手机默认应收起面板`);
  console.log(`[${label}] 粗指针媒体匹配:`, await s.evaluate(`matchMedia('(pointer: coarse)').matches`));

  // 1. 从实心轮缘触摸拨动
  await s.evaluate('window.__GEAR_LAB__.setParams({ autoSpin: false }, "reset"); window.__GEAR_LAB__.setAngle(0.45)');
  const gp = await s.evaluate('window.__GEAR_LAB__.findGearScreenPoint("main")');
  const gc = await s.evaluate('window.__GEAR_LAB__.getCenterScreen()');
  const r = Math.hypot(gp.x - gc.x, gp.y - gc.y);
  const a0 = Math.atan2(gp.y - gc.y, gp.x - gc.x);
  const stA = await getState();
  await touch('touchStart', [{ x: gp.x, y: gp.y, id: 0 }]);
  for (let i = 1; i <= 10; i++) {
    const a = a0 - i * 0.08;
    await touch('touchMove', [{ x: gc.x + r * Math.cos(a), y: gc.y + r * Math.sin(a), id: 0 }]);
    await sleep(20);
  }
  await touch('touchEnd', []);
  await sleep(120);
  const stB = await getState();
  assert(stB.masterAngleRad - stA.masterAngleRad > 0.2, `${label} 手指拨轮缘未转动`);
  assert(Math.hypot(...stB.cameraPosition.map((v, i) => v - stA.cameraPosition[i])) < 1e-3, `${label} 拨齿轮不应转相机`);

  // 2. 按在中心孔正中央横向拨动（原 bug：穿过孔洞导致转相机）
  await s.evaluate('window.__GEAR_LAB__.setParams({ autoSpin: false }, "reset"); window.__GEAR_LAB__.setAngle(0.45)');
  const c0 = await getState();
  const center = await s.evaluate('window.__GEAR_LAB__.getCenterScreen()');
  await touch('touchStart', [{ x: center.x, y: center.y, id: 0 }]);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', [{ x: center.x + i * 10, y: center.y + i * 0.5, id: 0 }]);
    await sleep(20);
  }
  await touch('touchEnd', []);
  await sleep(120);
  const c1 = await getState();
  assert(Math.abs(c1.masterAngleRad - c0.masterAngleRad) > 0.25, `${label} 按住中心孔拨动未转动齿轮`);
  assert(Math.hypot(...c1.cameraPosition.map((v, i) => v - c0.cameraPosition[i])) < 1e-3, `${label} 按住中心孔不应误转相机`);

  // 3. 按在轮辐镂空窗洞里拨动
  await s.evaluate('window.__GEAR_LAB__.setAngle(0.45)');
  const spokeHole = await s.evaluate(`(() => {
    const api = window.__GEAR_LAB__;
    const st = api.getState();
    const r = 26;
    const a = st.masterAngleRad + Math.PI / 5;
    return api.projectPoint(r * Math.cos(a), r * Math.sin(a), 9);
  })()`);
  const h0 = await getState();
  await touch('touchStart', [{ x: spokeHole.x, y: spokeHole.y, id: 0 }]);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', [{ x: spokeHole.x + i * 7, y: spokeHole.y + i * 5, id: 0 }]);
    await sleep(20);
  }
  await touch('touchEnd', []);
  await sleep(120);
  const h1 = await getState();
  assert(Math.abs(h1.masterAngleRad - h0.masterAngleRad) > 0.15, `${label} 按住镂空窗拨动未转动齿轮`);
  assert(Math.hypot(...h1.cameraPosition.map((v, i) => v - h0.cameraPosition[i])) < 1e-3, `${label} 按住镂空窗不应误转相机`);

  // 4. 双指捏合缩放 + 松开后单指仍可用
  await s.evaluate('window.__GEAR_LAB__.setAngle(0.45)');
  const gc2 = await s.evaluate('window.__GEAR_LAB__.getCenterScreen()');
  const camZ0 = await getState();
  const d0 = Math.hypot(...camZ0.cameraPosition.map((v, i) => v - camZ0.controlsTarget[i]));
  await touch('touchStart', [{ x: gc2.x - 30, y: gc2.y, id: 0 }, { x: gc2.x + 30, y: gc2.y, id: 1 }]);
  for (let i = 1; i <= 6; i++) {
    const spread = 30 + i * 12;
    await touch('touchMove', [{ x: gc2.x - spread, y: gc2.y, id: 0 }, { x: gc2.x + spread, y: gc2.y, id: 1 }]);
    await sleep(25);
  }
  await touch('touchEnd', []);
  await sleep(200);
  const camZ1 = await getState();
  const d1 = Math.hypot(...camZ1.cameraPosition.map((v, i) => v - camZ1.controlsTarget[i]));
  assert(d1 < d0 * 0.92, `${label} 双指张开缩放无效: ${d0} -> ${d1}`);
  assert.equal(camZ1.activeTouchCount, 0, `${label} 松手后触摸点未清空`);

  // 5. 触屏点开「参数」并上下滑动面板列表
  await tapSelector('#panelToggle');
  assert.equal((await getState()).panelCollapsed, false, `${label} 触摸点击「参数」未展开面板`);
  await sleep(250);

  // 手机面板顶部「导出 DXF 草图」按钮触摸导出与弹窗开合
  const mDlDir = path.join(artifacts, label.includes('鸿蒙') ? 'm-dl-harmony' : 'm-dl-android');
  fs.rmSync(mDlDir, { recursive: true, force: true });
  fs.mkdirSync(mDlDir, { recursive: true });
  await s.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: mDlDir });
  await s.evaluate(`document.querySelector('.panel-scroll').scrollTop = 0`);
  await sleep(100);
  await tapSelector('#exportDxfMobile');
  assert.equal(await s.evaluate(`!document.getElementById('swGuideModal').hidden`), true, `${label} 手机导出 DXF 后未弹引导窗`);
  const mCard = await s.evaluate(`(() => { const r = document.querySelector('.sw-modal').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })()`);
  assert(mCard.left >= 0 && mCard.right <= 390 && mCard.top >= 0 && mCard.bottom <= 844, `${label} 手机 DXF 弹窗超出屏幕: ${JSON.stringify(mCard)}`);
  await s.screenshot(path.join(artifacts, label.includes('鸿蒙') ? '12b-mobile-harmony-dxf-modal.png' : '12b-mobile-dxf-modal.png'));
  await tapSelector('#closeSwModal');
  assert.equal(await s.evaluate(`document.getElementById('swGuideModal').hidden`), true, `${label} 手机关闭 DXF 弹窗失败`);
  await sleep(250);
  assert(fs.readdirSync(mDlDir).some((f) => f.endsWith('.dxf')), `${label} 手机点击导出未下载到 DXF 文件`);
  fs.rmSync(mDlDir, { recursive: true, force: true });
  const metricsBeforeScroll = await s.evaluate(`(() => {
    const el = document.querySelector('.panel-scroll');
    return { sh: el.scrollHeight, ch: el.clientHeight, st: el.scrollTop };
  })()`);
  assert(metricsBeforeScroll.sh > metricsBeforeScroll.ch + 100, `${label} 面板滚动容器高度未受限: ${JSON.stringify(metricsBeforeScroll)}`);

  const ps = await s.evaluate(`document.querySelector('.panel-scroll').getBoundingClientRect().toJSON()`);
  const sx = ps.left + 26;
  const sy = ps.top + ps.height * 0.72;
  await touch('touchStart', [{ x: sx, y: sy, id: 0 }]);
  for (let i = 1; i <= 12; i++) {
    await touch('touchMove', [{ x: sx, y: sy - i * 20, id: 0 }]);
    await sleep(22);
  }
  await touch('touchEnd', []);
  await sleep(350);
  const scrollAfter = await s.evaluate(`document.querySelector('.panel-scroll').scrollTop`);
  assert(scrollAfter > 80, `${label} 触摸滑动参数面板后 scrollTop 仍为 ${scrollAfter}`);

  // 手指直接落在滑块上往下/上滑，也应滚动列表且不改变滑块数值
  await s.evaluate(`document.querySelector('.panel-scroll').scrollTop = 0`);
  await s.sleep(120);
  const slRect = await s.evaluate(`document.getElementById('slider-module').getBoundingClientRect().toJSON()`);
  const valBeforeVScroll = (await getState()).module;
  const vx = slRect.left + slRect.width * 0.65;
  const vy = slRect.top + slRect.height / 2;
  await touch('touchStart', [{ x: vx, y: vy, id: 0 }]);
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', [{ x: vx + 1, y: vy - i * 16, id: 0 }]);
    await sleep(22);
  }
  await touch('touchEnd', []);
  await sleep(300);
  const scrollFromSlider = await s.evaluate(`document.querySelector('.panel-scroll').scrollTop`);
  assert(scrollFromSlider > 50, `${label} 从滑块上起始的纵向滑动没有滚动面板: ${scrollFromSlider}`);
  assert.equal((await getState()).module, valBeforeVScroll, `${label} 纵向滚动面板时误改了模数滑块`);
  fs.mkdirSync(artifacts, { recursive: true });
  await s.screenshot(path.join(artifacts, label.includes('鸿蒙') ? '12-mobile-harmony-panel-scrolled.png' : '12-mobile-panel-scrolled.png'));

  // 6. 滑块斜着拖（带纵向抖动）不被滚动抢占
  await tapSelector('[data-preset="classic"]'); // 已滚动到下方也能摸到预设
  await sleep(120);
  await s.evaluate(`document.getElementById('slider-teeth').scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await sleep(120);
  const thumb = await s.evaluate(`(() => {
    const el = document.getElementById('slider-teeth');
    const r = el.getBoundingClientRect();
    const ratio = (Number(el.value) - Number(el.min)) / (Number(el.max) - Number(el.min));
    return { x: r.left + 10 + ratio * (r.width - 20), y: r.top + r.height / 2, v: Number(el.value) };
  })()`);
  await s.evaluate(`window.__cancelCount = 0; document.getElementById('slider-teeth').addEventListener('pointercancel', () => window.__cancelCount++); true`);
  await touch('touchStart', [{ x: thumb.x, y: thumb.y, id: 0 }]);
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', [{ x: thumb.x + i * 9, y: thumb.y + (i % 2 ? 4 : -4), id: 0 }]);
    await sleep(24);
  }
  await touch('touchEnd', []);
  await sleep(180);
  const teethAfterSlider = (await getState()).teeth;
  assert(teethAfterSlider > thumb.v, `${label} 带抖动的斜向滑块拖动未生效: ${thumb.v} -> ${teethAfterSlider}`);
  assert.equal(await s.evaluate('window.__cancelCount'), 0, `${label} 滑块拖动被 pointercancel 打断`);

  // 7. 开关配对啮合并触摸拨小齿轮，再点斜齿轮预设
  await tapSelector('#pairToggle');
  await sleep(200);
  assert.equal((await getState()).pairEnabled, true, `${label} 触摸开关未开启配对啮合`);
  await tapSelector('#panelToggle'); // 收起面板
  assert.equal((await getState()).panelCollapsed, true);
  await sleep(350);

  const pinPt = await s.evaluate('window.__GEAR_LAB__.findGearScreenPoint("pinion")');
  assert(pinPt, `${label} 找不到小齿轮触摸点`);
  const beforePin = await getState();
  await touch('touchStart', [{ x: pinPt.x, y: pinPt.y, id: 0 }]);
  for (let i = 1; i <= 6; i++) {
    await touch('touchMove', [{ x: pinPt.x + i * 8, y: pinPt.y - i * 4, id: 0 }]);
    await sleep(22);
  }
  await touch('touchEnd', []);
  await sleep(120);
  const afterPin = await getState();
  const dm = afterPin.masterAngleRad - beforePin.masterAngleRad;
  const dp = afterPin.pinionAngleRad - beforePin.pinionAngleRad;
  assert(Math.abs(dm) > 0.03 && dm * dp < 0, `${label} 触摸拨小齿轮未带动主齿轮反向转动: ${dm}, ${dp}`);

  await tapSelector('#panelToggle');
  await sleep(250);
  await tapSelector('[data-preset="helical"]');
  await sleep(200);
  await tapSelector('#panelToggle'); // 收起面板看斜齿啮合
  await sleep(350);
  st = await getState();
  assert(st.helixAngle === 20 && st.pinionHelixAngle === -20 && st.meshOverlap === false, `${label} 手机触摸载入斜齿轮预设异常`);
  await s.evaluate('window.__GEAR_LAB__.setParams({ autoSpin: false }, "reset"); window.__GEAR_LAB__.setAngle(0.4);');
  await sleep(120);
  await s.screenshot(path.join(artifacts, label.includes('鸿蒙') ? '13-mobile-harmony-helical.png' : '13-mobile-helical.png'));

  assert.deepEqual(errors, [], `${label} 页面报错: ${errors.join('; ')}`);
  console.log(`[${label}] 全部真触屏测试通过：面板滑动 scrollTop=${Math.round(scrollAfter)}，滑块 teeth→${teethAfterSlider}，双指缩放后仍正常单指交互`);
  return { label, scrollAfter, teethAfterSlider, errors: errors.length };
}

async function main() {
  const b1 = await launchBrowser({ width: 390, height: 844 });
  let r1, r2;
  try {
    r1 = await runTouchSuite(b1, 'Android Chrome');
  } finally {
    await b1.close();
  }
  const b2 = await launchBrowser({ width: 390, height: 844 });
  try {
    r2 = await runTouchSuite(b2, '鸿蒙 ArkWeb');
  } finally {
    await b2.close();
  }
  console.log('MOBILE TOUCH QA PASSED:', JSON.stringify([r1, r2]));
}

main().catch((err) => {
  console.error('MOBILE TOUCH QA FAILED:', err);
  process.exitCode = 1;
});
