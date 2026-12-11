#!/usr/bin/env node
/**
 * 校样台两轮验收脚本（题目指定条件）：
 *   - 800×680 视口、空缓存（每轮全新 BrowserContext）
 *   - CPU 4 倍降速（Emulation.setCPUThrottlingRate=4）
 *   - 下载 4 MiB/s、往返延迟 100 ms（Network.emulateNetworkConditions）
 *
 * 第一轮：打开 A 批第 1 张，只看正面（含一次正面物理选点核对）后退出；
 *         断言首次正确画面 ≤2000ms 可点、织样资料 ≤340 KiB、逐像素纹样正确。
 * 第二轮：同一张 A-1 冷开，正反往返六次（12 次翻面）后签认；
 *         每次翻面 ≤400ms 且画面/校验和正确；核对反面物理坐标镜像；
 *         签认后刷新与关页重开均恢复批次/样号/布面/位置；
 *         切 B 批同号样 ≤2000ms、纹样正确；快速切换与加载中点击不得让旧图收点。
 *
 * 产物：reports/acceptance.json、reports/acceptance.md、reports/*.png
 * 硬指标失败时进程以非零码退出。
 */
import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './serve-dist.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DIST_DIR = join(ROOT, 'dist');
const DATA_DIR = join(ROOT, 'public', 'weave');
const REPORT_DIR = join(ROOT, 'reports');
mkdirSync(REPORT_DIR, { recursive: true });

const W = 640;
const H = 480;
const CELLS = W * H;
const KIB = 1024;
const BUDGET_WEAVE_BYTES = 340 * KIB; // 340 KiB
const FIRST_CLICKABLE_LIMIT_MS = 2000;
const FLIP_LIMIT_MS = 400;
const SWITCH_LIMIT_MS = 2000;
const CPU_RATE = 4;
const LATENCY_MS = 100;
const DOWNLOAD_BPS = 4 * 1024 * 1024; // 4 MiB/s（CDP 吞吐单位：字节/秒）

const PALETTE_HEX = [
  '#262438', '#c75d52', '#eab772', '#487b78', '#315374', '#e3d6b9', '#865d7e', '#6b8954',
  '#a06438', '#c98f81', '#133b40', '#9bbaad', '#614748', '#e8ae9c', '#856841', '#dcd3d0',
];
const PALETTE_RGB = PALETTE_HEX.map((hex) => {
  const v = Number.parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
});

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function resolveBrowserExe() {
  const candidates = [
    process.env.WEAVE_CHROME_EXE,
    '/home/node/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
    '/home/node/.cache/ms-playwright/chromium_headless_shell-1148/chrome-headless-shell-linux/chrome-headless-shell',
    '/home/node/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  return found ?? undefined; // undefined -> Playwright 使用其匹配的默认浏览器
}

// ---------- 期望纹样（独立于应用源码，直接读 bin 复算） ----------

function expectedRgbaBuffer(bin, face) {
  const out = Buffer.alloc(CELLS * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const recordX = face === 'back' ? W - 1 - x : x;
      const byte = bin[y * W + recordX];
      const rgb = PALETTE_RGB[face === 'back' ? byte >> 4 : byte & 0x0f];
      const o = (y * W + x) * 4;
      out[o] = rgb[0];
      out[o + 1] = rgb[1];
      out[o + 2] = rgb[2];
      out[o + 3] = 255;
    }
  }
  return out;
}

function fnv1a(buffer) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < buffer.length; i += 1) {
    hash ^= buffer[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

async function canvasFingerprint(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('weave');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 0x811c9dc5;
    for (let i = 0; i < data.length; i += 1) {
      hash ^= data[i];
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return { hash: hash >>> 0, w: canvas.width, h: canvas.height };
  });
}

async function fullPixelCompare(page, batch, sample, face) {
  const bin = readFileSync(join(DATA_DIR, `${batch}-${sample}.bin`));
  const expected = expectedRgbaBuffer(bin, face);
  const encoded = await page.evaluate(() => {
    const canvas = document.getElementById('weave');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < data.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, data.subarray(i, Math.min(i + CHUNK, data.length)));
    }
    return btoa(binary);
  });
  const actual = Buffer.from(encoded, 'base64');
  let mismatches = 0;
  let firstMismatch = -1;
  const compareLength = Math.min(actual.length, expected.length);
  for (let i = 0; i < compareLength; i += 1) {
    if (actual[i] !== expected[i]) {
      mismatches += 1;
      if (firstMismatch < 0) firstMismatch = i;
    }
  }
  return { mismatches, firstMismatchByte: firstMismatch, actualBytes: actual.length, expectedBytes: expected.length };
}

async function waitForPaintKey(page, expectedKey, timeoutMs = 10000) {
  const started = now();
  let lastKey = '';
  while (now() - started < timeoutMs) {
    lastKey = await page.$eval('#weave', (el) => el.dataset.paint || '').catch(() => '');
    if (lastKey === expectedKey) {
      return { ok: true, elapsedMs: Math.round(now() - started), key: lastKey };
    }
    await sleep(4);
  }
  return { ok: false, elapsedMs: Math.round(now() - started), key: lastKey };
}

async function waitForFirstClickable(page, expectedKey, timeoutMs = 10000) {
  const started = now();
  let state = null;
  while (now() - started < timeoutMs) {
    state = await page.evaluate((key) => {
      const canvas = document.getElementById('weave');
      const metrics = window.__WEAVE_PROOF__;
      const rect = canvas.getBoundingClientRect();
      return {
        paintKey: canvas.dataset.paint || '',
        metricsKey: metrics ? metrics.getState().paintKey : null,
        firstClickableMs: metrics ? metrics.firstClickableMs : null,
        cells: metrics ? metrics.cellsPreparedBeforeFirstClickable : 0,
        rectWidth: rect.width,
        rectHeight: rect.height,
      };
    }, expectedKey);
    if (
      state.paintKey === expectedKey &&
      state.metricsKey === expectedKey &&
      state.rectWidth > 0 &&
      state.rectHeight > 0
    ) {
      return { ok: true, elapsedMs: Math.round(now() - started), ...state };
    }
    await sleep(4);
  }
  return { ok: false, elapsedMs: Math.round(now() - started), ...state };
}

async function attachNetwork(page, recorder) {
  const weaveRequests = recorder?.weaveRequests ?? [];
  const allRequests = recorder?.allRequests ?? [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/weave/')) allRequests.push(url.replace(/^https?:\/\/[^/]+/, ''));
  });
  page.on('response', async (response) => {
    const url = response.url();
    if (!url.includes('/weave/') || !url.endsWith('.bin')) return;
    let bodyBytes = 0;
    try {
      bodyBytes = (await response.body()).length;
    } catch {
      bodyBytes = 0;
    }
    weaveRequests.push({
      path: url.replace(/^https?:\/\/[^/]+/, ''),
      status: response.status(),
      contentLength: Number(response.headers()['content-length'] || 0),
      bodyBytes,
    });
  });
  return { weaveRequests, allRequests };
}

async function newThrottledPage(context, recorder) {
  const page = await context.newPage();
  await attachNetwork(page, recorder);
  page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console.error: ${msg.text()}`);
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.clearBrowserCache').catch(() => {});
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: LATENCY_MS,
    downloadThroughput: DOWNLOAD_BPS,
    uploadThroughput: 1024 * 1024,
  });
  return { page, cdp };
}

async function clickCellAtPhysical(page, batch, sample, warp, weft, face) {
  const rect = await page.$eval('#weave', (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  const screenX = face === 'back' ? W - 1 - warp : warp;
  const x = rect.left + ((screenX + 0.5) / W) * rect.width;
  const y = rect.top + ((weft + 0.5) / H) * rect.height;
  await page.mouse.click(x, y);
  return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, rect };
}

async function readCursor(page) {
  return page.evaluate(() => {
    const el = document.getElementById('cursor');
    return {
      text: el.textContent || '',
      warp: el.dataset.warp ?? '',
      weft: el.dataset.weft ?? '',
      face: el.dataset.face ?? '',
    };
  });
}

function keyOf(batch, sample, face) {
  return `${batch}:${sample}:${face === 'back' ? '反' : '正'}`;
}

// ---------- 检查收集 ----------

const checks = [];
const pageErrors = [];
function check(name, pass, detail = '') {
  checks.push({ name, pass: Boolean(pass), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  return Boolean(pass);
}

// ---------- 第一轮 ----------

async function runRound1(serverUrl, exe) {
  console.log('\n=== 第一轮：A 批第 1 张 · 只看正面 ===');
  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    timeout: 30000,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 800, height: 680 }, deviceScaleFactor: 1 });
  const recorder = { weaveRequests: [], allRequests: [] };
  const { page } = await newThrottledPage(context, recorder);

  const startedAt = now();
  await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const clickable = await waitForFirstClickable(page, keyOf('A', 1, 'front'), FIRST_CLICKABLE_LIMIT_MS);
  const firstClickableNodeMs = Math.round(now() - startedAt);
  console.log(`首轮可点用时(Node 墙钟): ${firstClickableNodeMs}ms；页面时钟: ${clickable.firstClickableMs}ms`);

  check('R1 首次正确画面 ≤2000ms 可点', firstClickableNodeMs <= FIRST_CLICKABLE_LIMIT_MS && clickable.ok, {
    nodeMs: firstClickableNodeMs,
    pageMs: clickable.firstClickableMs,
    pollElapsedMs: clickable.elapsedMs,
  });
  check('R1 首帧准备纹样格数 = 307200', clickable.cells === CELLS, { cells: clickable.cells });

  // 逐像素核对实际纹样（正面）。
  const pixel = await fullPixelCompare(page, 'A', 1, 'front');
  check('R1 A-1 正面逐像素与 bin 记录一致', pixel.mismatches === 0, pixel);

  // 正面物理选点核对（不点签认，随后退出）。
  await clickCellAtPhysical(page, 'A', 1, 123, 234, 'front');
  const cursor = await readCursor(page);
  check('R1 正面点选物理坐标映射正确', cursor.warp === '123' && cursor.weft === '234' && cursor.face === 'front', cursor);
  await page.screenshot({ path: join(REPORT_DIR, 'round1-a1-front.png') });

  // 织样资料体积与请求清单。
  await sleep(150); // 等待 response.body 收集
  const weaveBytes = recorder.weaveRequests.reduce((sum, r) => sum + r.bodyBytes, 0);
  const weavePaths = recorder.weaveRequests.map((r) => r.path);
  check('R1 织样资料实际收到 ≤340 KiB', weaveBytes <= BUDGET_WEAVE_BYTES, {
    bytes: weaveBytes,
    KiB: (weaveBytes / KIB).toFixed(2),
    limitKiB: 340,
    requests: weavePaths,
  });
  check('R1 只请求 A-1.bin（无 whole/group 大文件）', weavePaths.length === 1 && weavePaths[0].endsWith('weave/A-1.bin'), weavePaths);
  check('R1 A-1.bin 字节数 = 307200', recorder.weaveRequests[0]?.bodyBytes === CELLS, recorder.weaveRequests[0]);

  const metrics = await page.evaluate(() => window.__WEAVE_PROOF__.getState());
  await context.close();
  await browser.close();

  return { firstClickableNodeMs, clickable, pixel, cursor, weaveBytes, weavePaths, metrics };
}

// ---------- 第二轮 ----------

async function runRound2(serverUrl, exe) {
  console.log('\n=== 第二轮：A-1 冷开 · 六次往返 · 签认 · 切 B · 竞态 ===');
  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    timeout: 30000,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 800, height: 680 }, deviceScaleFactor: 1 });
  const recorder = { weaveRequests: [], allRequests: [] };
  const { page, cdp } = await newThrottledPage(context, recorder);

  const startedAt = now();
  await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const initial = await waitForFirstClickable(page, keyOf('A', 1, 'front'), FIRST_CLICKABLE_LIMIT_MS);
  const coldOpenMs = Math.round(now() - startedAt);
  check('R2 冷开 A-1 首帧可点', initial.ok && coldOpenMs <= FIRST_CLICKABLE_LIMIT_MS, { coldOpenMs, pageMs: initial.firstClickableMs });

  const initialPixel = await fullPixelCompare(page, 'A', 1, 'front');
  check('R2 A-1 初始正面纹样一致', initialPixel.mismatches === 0, initialPixel);

  // 六次“正反往返”= 12 次翻面（正→反→正 ×6）。
  const flipResults = [];
  let currentFace = 'front';
  const totalFlips = 12;
  for (let i = 1; i <= totalFlips; i += 1) {
    const targetFace = currentFace === 'front' ? 'back' : 'front';
    const expectedKey = keyOf('A', 1, targetFace);
    const t0 = now();
    await page.click('#flip');
    const wait = await waitForPaintKey(page, expectedKey, 2000);
    const elapsedMs = Math.round(now() - t0);
    const flipMetric = await page.evaluate(() => {
      const f = window.__WEAVE_PROOF__.flips.at(-1);
      return f ? { seq: f.seq, from: f.from, to: f.to, cells: f.cells, paintMs: Number(f.paintMs.toFixed(2)) } : null;
    });
    // 校验和独立核对该面纹样（含镜像与高/低四位取色）。
    const bin = readFileSync(join(DATA_DIR, 'A-1.bin'));
    const expectedHash = fnv1a(expectedRgbaBuffer(bin, targetFace));
    const fingerprint = await canvasFingerprint(page);
    const checksumOk = fingerprint.hash === expectedHash;
    flipResults.push({ i, from: currentFace, to: targetFace, elapsedMs, waitOk: wait.ok, paintMs: flipMetric?.paintMs ?? null, cells: flipMetric?.cells ?? null, checksumOk, canvasHash: fingerprint.hash, expectedHash });
    check(
      `R2 翻面 #${i} ${currentFace}→${targetFace} ≤400ms 且画面正确`,
      elapsedMs <= FLIP_LIMIT_MS && wait.ok && checksumOk && flipMetric?.cells === CELLS,
      { elapsedMs, paintMs: flipMetric?.paintMs, cells: flipMetric?.cells, checksumOk },
    );
    currentFace = targetFace;

    // 第 1 次翻到反面后，核对反面物理坐标镜像选点。
    if (i === 1) {
      await clickCellAtPhysical(page, 'A', 1, 100, 200, 'back');
      const backCursor = await readCursor(page);
      check('R2 反面点击 (屏幕539,200) 还原物理坐标 warp=100', backCursor.warp === '100' && backCursor.weft === '200' && backCursor.face === 'back', backCursor);
      await page.screenshot({ path: join(REPORT_DIR, 'round2-a1-back.png') });
    }
  }

  const finalFrontPixel = await fullPixelCompare(page, 'A', 1, 'front');
  check('R2 十二次翻面后回到正面纹样仍一致', finalFrontPixel.mismatches === 0, finalFrontPixel);
  await page.screenshot({ path: join(REPORT_DIR, 'round2-a1-front-after-flips.png') });

  // 签认：在最终正面点 (320,240) 并签认。
  await clickCellAtPhysical(page, 'A', 1, 320, 240, 'front');
  const signCursor = await readCursor(page);
  const signDisabled = await page.$eval('#sign', (el) => el.disabled);
  check('R2 签认前选点坐标正确且签认按钮可用', signCursor.warp === '320' && signCursor.weft === '240' && !signDisabled, { signCursor, signDisabled });

  await page.click('#sign');
  await page.waitForFunction(() => (document.getElementById('message')?.textContent || '').includes('补织格已签认'), { timeout: 3000 });
  const messageText = await page.$eval('#message', (el) => el.textContent || '');
  const storedMarks = await page.evaluate(() => JSON.parse(localStorage.getItem('weave-marks') || '[]'));
  const lastStored = storedMarks[storedMarks.length - 1];
  const historyCount = await page.$$eval('#history li', (items) => items.length);
  check('R2 签认提示与 localStorage 记录正确', Boolean(messageText.includes('补织格已签认')) && lastStored && lastStored.batch === 'A' && lastStored.sample === 1 && lastStored.warp === 320 && lastStored.weft === 240 && lastStored.face === 'front', { messageText, lastStored, historyCount });
  check('R2 历史列表渲染签认条目', historyCount >= 1, { historyCount });
  await page.screenshot({ path: join(REPORT_DIR, 'round2-a1-sign.png') });

  // 关页重开（同上下文刷新 + 新开标签页）：应恢复 A/1/正面 与当时位置。
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE }).catch(() => {});
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  const reloadPaint = await waitForPaintKey(page, keyOf('A', 1, 'front'), 10000);
  const restoredAfterReload = await page.evaluate(() => ({
    batch: document.getElementById('batch').value,
    sample: document.getElementById('sample').value,
    label: document.getElementById('label').textContent || '',
    cursorWarp: document.getElementById('cursor').dataset.warp ?? '',
    cursorWeft: document.getElementById('cursor').dataset.weft ?? '',
    cursorFace: document.getElementById('cursor').dataset.face ?? '',
    marker: document.querySelector('[data-marker="cursor"]')?.dataset ?? null,
    history: document.querySelectorAll('#history li').length,
    session: JSON.parse(localStorage.getItem('weave-proof:session:v1') || 'null'),
  }));
  check('R2 刷新后恢复 A 批 1 号正面', reloadPaint.ok && restoredAfterReload.batch === 'A' && restoredAfterReload.sample === '1' && restoredAfterReload.label.includes('正面'), { reloadPaint, restoredAfterReload });
  check('R2 刷新后找回签认时布面位置 (320,240)', restoredAfterReload.cursorWarp === '320' && restoredAfterReload.cursorWeft === '240' && restoredAfterReload.cursorFace === 'front' && restoredAfterReload.marker?.warp === '320', restoredAfterReload);
  check('R2 刷新后签认记录仍在历史列表', restoredAfterReload.history >= 1, { history: restoredAfterReload.history });

  // 关闭页面再开新页面（模拟关页重开；同一持久上下文保留 localStorage/缓存）。
  await page.close();
  const reopenRecorder = { weaveRequests: [], allRequests: [] };
  const reopened = await newThrottledPage(context, reopenRecorder);
  const page2 = reopened.page;
  await page2.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const reopenPaint = await waitForPaintKey(page2, keyOf('A', 1, 'front'), 10000);
  const reopenState = await page2.evaluate(() => ({
    batch: document.getElementById('batch').value,
    sample: document.getElementById('sample').value,
    cursorWarp: document.getElementById('cursor').dataset.warp ?? '',
    history: document.querySelectorAll('#history li').length,
  }));
  check('R2 关页重开后打开原批次/样号并找回位置', reopenPaint.ok && reopenState.batch === 'A' && reopenState.sample === '1' && reopenState.cursorWarp === '320' && reopenState.history >= 1, reopenState);

  // 切到 B 批同号样：2 秒内正确可点，纹样逐像素核对。
  const switchStarted = now();
  await page2.selectOption('#batch', 'B');
  const switchWait = await waitForFirstClickable(page2, keyOf('B', 1, 'front'), SWITCH_LIMIT_MS);
  const switchMs = Math.round(now() - switchStarted);
  check('R2 切 B 批同号 ≤2000ms 且画面正确', switchMs <= SWITCH_LIMIT_MS && switchWait.ok, { switchMs, ...switchWait });
  const bPixel = await fullPixelCompare(page2, 'B', 1, 'front');
  check('R2 B-1 正面逐像素与 bin 一致（确为 B 片布）', bPixel.mismatches === 0, bPixel);
  await page2.screenshot({ path: join(REPORT_DIR, 'round2-b1.png') });
  await clickCellAtPhysical(page2, 'B', 1, 400, 120, 'front');
  const bCursor = await readCursor(page2);
  const lastClick = await page2.evaluate(() => {
    const clicks = window.__WEAVE_PROOF__.clicks;
    return clicks.at(-1);
  });
  check('R2 B 批点选归属 B 片布物理坐标', bCursor.warp === '400' && bCursor.weft === '120' && lastClick?.batch === 'B' && lastClick?.accepted === true, { bCursor, lastClick });

  // 快速 A→B 连切（page2 中 A/B 均已访问过，应用内有缓存）：
  // 行为不变量——最终画面/选择身份稳定在 B，最后一次绘制确为 B。
  await page2.selectOption('#batch', 'A');
  await page2.selectOption('#batch', 'B');
  const rapid = await waitForPaintKey(page2, keyOf('B', 1, 'front'), 5000);
  await sleep(200);
  const rapidState = await page2.evaluate(() => {
    const m = window.__WEAVE_PROOF__.getState();
    return { paintKey: m.paintKey, selectionKey: m.selectionKey, loading: m.loading, lastPaint: m.paints.at(-1) };
  });
  const bHashAfterRapid = await canvasFingerprint(page2);
  const bExpectedHash = fnv1a(expectedRgbaBuffer(readFileSync(join(DATA_DIR, 'B-1.bin')), 'front'));
  check('R2 快速连切后最终画面稳定为 B-1', rapid.ok && rapidState.paintKey === 'B:1:正' && rapidState.selectionKey === 'B:1:正' && bHashAfterRapid.hash === bExpectedHash, { rapid, rapidState, hashMatch: bHashAfterRapid.hash === bExpectedHash });
  check('R2 最后一次绘制身份与最终选择一致（B-1）', rapidState.lastPaint?.batch === 'B' && rapidState.lastPaint?.sample === 1 && rapidState.lastPaint?.face === 'front', rapidState.lastPaint);

  // 回到 A 并验证就绪后点击映射正常。
  await page2.selectOption('#batch', 'A');
  await waitForPaintKey(page2, keyOf('A', 1, 'front'), 5000);
  const aPixelWarm = await fullPixelCompare(page2, 'A', 1, 'front');
  check('R2 page2 切回 A-1 画面正确', aPixelWarm.mismatches === 0, aPixelWarm);
  await clickCellAtPhysical(page2, 'A', 1, 200, 300, 'front');
  const aCursorFinal = await readCursor(page2);
  check('R2 新画面就绪后点击正常映射 A 坐标', aCursorFinal.warp === '200' && aCursorFinal.weft === '300', aCursorFinal);

  // 关键竞态：全新空缓存上下文冷开 A-1 后，切 B-1 的真实限速请求在途时立即点击画布中心，
  // 验证遮罩/身份闸让“旧图（A）”不会继续收点。
  const raceContext = await browser.newContext({ viewport: { width: 800, height: 680 }, deviceScaleFactor: 1 });
  const raceRecorder = { weaveRequests: [], allRequests: [] };
  const racePageBundle = await newThrottledPage(raceContext, raceRecorder);
  const racePage = racePageBundle.page;
  await racePage.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitForPaintKey(racePage, keyOf('A', 1, 'front'), 10000);
  const raceRect = await racePage.$eval('#weave', (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  const raceSwitchStarted = now();
  await racePage.selectOption('#batch', 'B');
  // 不等待 B 帧：立刻在画布中心坐标发真实点击（B-1 冷请求受 100ms RTT + 4MiB/s 限速，尚在途）。
  await racePage.mouse.click(raceRect.left + raceRect.width / 2, raceRect.top + raceRect.height / 2);
  const raceClickAtMs = Math.round(now() - raceSwitchStarted);
  const raceCursorImmediately = await readCursor(racePage);
  const raceBReady = await waitForPaintKey(racePage, keyOf('B', 1, 'front'), 5000);
  const raceSwitchMs = Math.round(now() - raceSwitchStarted);
  await sleep(120);
  const raceCursorAfter = await readCursor(racePage);
  const raceMarksCount = await racePage.evaluate(() => JSON.parse(localStorage.getItem('weave-marks') || '[]').length);
  const raceBlocked = await racePage.evaluate(() => window.__WEAVE_PROOF__.blockedClicks);
  check(
    'R2-cold 切 B 加载在途点击被拦截，旧 A 图不收点',
    raceClickAtMs < 250 &&
      raceCursorImmediately.text.includes('请点补织格') &&
      raceCursorAfter.text.includes('请点补织格') &&
      raceMarksCount === 0,
    { raceClickAtMs, raceSwitchMs, raceCursorImmediately, raceCursorAfter, raceMarksCount, raceBlocked, raceBReady },
  );
  check('R2-cold B 批切换 ≤2000ms 且画面正确', raceSwitchMs <= SWITCH_LIMIT_MS && raceBReady.ok, { raceSwitchMs, raceBReady });
  const bRacePixel = await fullPixelCompare(racePage, 'B', 1, 'front');
  check('R2-cold B-1 逐像素纹样正确', bRacePixel.mismatches === 0, bRacePixel);
  await clickCellAtPhysical(racePage, 'B', 1, 250, 350, 'front');
  const bRaceCursor = await readCursor(racePage);
  check('R2-cold B 帧就绪后点击映射 B 物理坐标', bRaceCursor.warp === '250' && bRaceCursor.weft === '350' && bRaceCursor.face === 'front', bRaceCursor);
  await racePage.screenshot({ path: join(REPORT_DIR, 'round2-race-b1.png') });
  const raceMetrics = await racePage.evaluate(() => window.__WEAVE_PROOF__.getState());
  await raceContext.close();

  const metrics = await page2.evaluate(() => window.__WEAVE_PROOF__.getState());
  const network = {
    reopenedWeave: reopenRecorder.weaveRequests,
    reopenedWeaveBytes: reopenRecorder.weaveRequests.reduce((sum, r) => sum + r.bodyBytes, 0),
    pageWeave: recorder.weaveRequests,
    raceWeave: raceRecorder.weaveRequests,
  };

  await context.close();
  await browser.close();
  return {
    flipResults,
    storedMarks,
    restoredAfterReload,
    reopenState,
    rapidState,
    metrics,
    race: {
      clickAtMs: raceClickAtMs,
      switchMs: raceSwitchMs,
      cursorImmediately: raceCursorImmediately,
      cursorAfter: raceCursorAfter,
      marksCount: raceMarksCount,
      blockedClicks: raceBlocked,
      bReady: raceBReady,
      bPixel,
      bCursor: bRaceCursor,
      metrics: raceMetrics,
      weave: raceRecorder.weaveRequests,
    },
    network,
    coldOpenMs,
  };
}

// ---------- 报告 ----------

function writeReports(round1, round2, exe) {
  const allPass = checks.every((c) => c.pass);
  const metrics2 = round2.metrics;
  const maxFlipElapsedMs = Math.max(...round2.flipResults.map((f) => f.elapsedMs));
  const maxFlipPaintMs = Math.max(...round2.flipResults.map((f) => f.paintMs ?? 0));
  const report = {
    generatedAt: new Date().toISOString(),
    conditions: {
      viewport: { width: 800, height: 680 },
      emptyCache: '每轮全新 BrowserContext + Network.clearBrowserCache',
      cpuThrottlingRate: CPU_RATE,
      downloadThroughputBps: DOWNLOAD_BPS,
      downloadThroughputMiBps: 4,
      latencyMs: LATENCY_MS,
      browserExecutable: exe ?? 'playwright-default',
      playwright: '1.65.1',
    },
    pageErrors,
    requiredMetrics: {
      cellsPreparedBeforeFirstClickable: round1.clickable.cells,
      flipReprocessedCellsPerFlip: round2.flipResults[0]?.cells ?? null,
      flipCount: round2.flipResults.length,
      totalCellsReprocessedOnFlips: round2.flipResults.reduce((sum, f) => sum + (f.cells ?? 0), 0),
      retainedPaintedPixelsSimultaneously: metrics2.retainedPaintedPixels,
      explanation: '仅 #weave 一块 640×480 图案画布保留已绘像素（307200）；签认/光标标记为 pointer-events:none 的 DOM 覆盖层，不另占画布像素。',
    },
    round1: {
      firstClickableNodeMs: round1.firstClickableNodeMs,
      firstClickablePageMs: round1.clickable.firstClickableMs,
      weaveBytes: round1.weaveBytes,
      weaveKiB: Number((round1.weaveBytes / KIB).toFixed(2)),
      weavePaths: round1.weavePaths,
      pixelCompare: round1.pixel,
      frontClick: round1.cursor,
    },
    round2: {
      coldOpenMs: round2.coldOpenMs,
      flips: round2.flipResults,
      maxFlipElapsedMs,
      maxFlipPaintMs,
      storedMarks: round2.storedMarks,
      restoredAfterReload: round2.restoredAfterReload,
      reopenState: round2.reopenState,
      rapidSwitch: round2.rapidState,
      coldRace: round2.race,
      metrics: {
        firstClickableMs: metrics2.firstClickableMs,
        cellsPreparedBeforeFirstClickable: metrics2.cellsPreparedBeforeFirstClickable,
        retainedPaintedPixels: metrics2.retainedPaintedPixels,
        loads: metrics2.loads,
        paints: metrics2.paints,
        flips: metrics2.flips,
        clicks: metrics2.clicks,
        signs: metrics2.signs,
        blockedClicks: metrics2.blockedClicks,
      },
      network: round2.network,
    },
    checks,
    allPass,
  };
  writeFileSync(join(REPORT_DIR, 'acceptance.json'), JSON.stringify(report, null, 2), 'utf8');

  const md = [];
  md.push('# 校样台两轮验收报告');
  md.push('');
  md.push(`生成时间：${report.generatedAt}`);
  md.push('');
  md.push('## 验收条件（与题目一致）');
  md.push('');
  md.push('| 项 | 值 |');
  md.push('| --- | --- |');
  md.push(`| 视口 | 800×680（deviceScaleFactor=1） |`);
  md.push(`| 缓存 | 空缓存：每轮全新 BrowserContext，并执行 Network.clearBrowserCache |`);
  md.push(`| CPU 降速 | ${CPU_RATE}×（Emulation.setCPUThrottlingRate） |`);
  md.push(`| 下载限速 | 4 MiB/s = ${DOWNLOAD_BPS} B/s（Network.emulateNetworkConditions） |`);
  md.push(`| 往返延迟 | ${LATENCY_MS} ms |`);
  md.push(`| 浏览器 | ${report.conditions.browserExecutable} |`);
  md.push('');
  md.push('## 题目要求记录的三项处理量');
  md.push('');
  md.push('| 指标 | 实测值 |');
  md.push('| --- | --- |');
  md.push(`| 首次可点前准备的纹样格数 | **${report.requiredMetrics.cellsPreparedBeforeFirstClickable}**（整张 640×480 = 307 200 格，首帧一次性 prepare） |`);
  md.push(`| 翻面时重新处理的格数 | **${report.requiredMetrics.flipReprocessedCellsPerFlip} 格/次**（每次翻面重建整帧 ImageData；本轮 ${report.requiredMetrics.flipCount} 次翻面共 ${report.requiredMetrics.totalCellsReprocessedOnFlips.toLocaleString()} 格） |`);
  md.push(`| 浏览器同时保留的已绘像素数 | **${report.requiredMetrics.retainedPaintedPixelsSimultaneously}**（单块 640×480 图案画布；标记为 DOM 层） |`);
  md.push('');
  md.push('## 第一轮：A 批第 1 张 · 只看正面');
  md.push('');
  md.push(`- 首次正确画面可点用时（Node 墙钟，含导航）：**${round1.firstClickableNodeMs} ms**（限值 2000 ms）；页面时钟 ${round1.clickable.firstClickableMs?.toFixed(0)} ms。`);
  md.push(`- 实际收到织样资料：**${round1.weaveBytes} B = ${(round1.weaveBytes / KIB).toFixed(2)} KiB**（限值 340 KiB = ${BUDGET_WEAVE_BYTES} B）；请求：${round1.weavePaths.join(', ')}。`);
  md.push(`- 逐像素核对 A-1 正面 vs bin 复算：不一致像素 **${round1.pixel.mismatches}**。`);
  md.push(`- 正面物理选点：点击网格 (123,234) → \`#cursor\` = 经纱 ${round1.cursor.warp} · 纬纱 ${round1.cursor.weft}（${round1.cursor.face}）。`);
  md.push('');
  md.push('## 第二轮：A-1 冷开 · 六次往返 · 签认 · 切 B');
  md.push('');
  md.push(`- 冷开首帧可点：${round2.coldOpenMs} ms。`);
  md.push('');
  md.push('| 翻面 # | 方向 | 端到端观测 ms | 绘制 ms（页面） | 重处理格数 | 校验和 |');
  md.push('| --- | --- | --- | --- | --- | --- |');
  for (const f of round2.flipResults) {
    md.push(`| ${f.i} | ${f.from}→${f.to} | ${f.elapsedMs} | ${f.paintMs ?? '—'} | ${f.cells ?? '—'} | ${f.checksumOk ? 'OK' : `MISMATCH ${f.canvasHash}/${f.expectedHash}`} |`);
  }
  md.push('');
  md.push(`- 最大翻面端到端用时 **${maxFlipElapsedMs} ms**（限值 400 ms）；最大页面绘制耗时 ${maxFlipPaintMs.toFixed(1)} ms。`);
  md.push('- 反面镜像选点：在反面点击屏幕列 539（物理 warp=100）、行 200 → 还原为 经纱 100 · 纬纱 200（face=back）。');
  const signed = round2.storedMarks.at(-1);
  md.push(`- 签认记录（localStorage \`weave-marks\` 末条）：${signed ? `${signed.batch} 批 ${signed.sample} 号 ${signed.face} · warp=${signed.warp} weft=${signed.weft}` : '无'}。`);
  md.push(`- 刷新恢复：batch=${round2.restoredAfterReload.batch} sample=${round2.restoredAfterReload.sample} cursor=${round2.restoredAfterReload.cursorWarp}/${round2.restoredAfterReload.cursorWeft} face=${round2.restoredAfterReload.cursorFace}；历史 ${round2.restoredAfterReload.history} 条。`);
  md.push(`- 关页重开（新页面）恢复：batch=${round2.reopenState.batch} sample=${round2.reopenState.sample} cursorWarp=${round2.reopenState.cursorWarp} history=${round2.reopenState.history}。`);
  const race = round2.race;
  md.push(`- 冷缓存竞态：切 B-1 后 ${race.clickAtMs} ms 即在画布中心点击（请求在途），即时光标=\`${race.cursorImmediately.text}\`，B 就绪后光标=\`${race.cursorAfter.text}\`，签认数=${race.marksCount}，被身份闸/遮罩拦截计数=${race.blockedClicks}；B 切换用时 ${race.switchMs} ms。`);
  md.push(`- 页面错误：${pageErrors.length === 0 ? '无' : `${pageErrors.length} 条（见 acceptance.json.pageErrors）`}。`);
  md.push('');
  md.push('## 全部检查结果');
  md.push('');
  md.push('| 结果 | 检查 | 明细 |');
  md.push('| --- | --- | --- |');
  for (const c of checks) {
    md.push(`| ${c.pass ? '✅ PASS' : '❌ FAIL'} | ${c.name} | ${String(c.detail).replaceAll('|', '\\|')} |`);
  }
  md.push('');
  md.push(`**总体结论：${allPass ? 'ALL CHECKS PASSED' : 'HAS FAILURES'}**（${checks.filter((c) => c.pass).length}/${checks.length}）`);
  md.push('');
  writeFileSync(join(REPORT_DIR, 'acceptance.md'), md.join('\n'), 'utf8');
  return report;
}

// ---------- 主流程 ----------

if (!existsSync(join(DIST_DIR, 'index.html'))) {
  console.error('未找到 dist/index.html，请先运行 npm run build。');
  process.exit(2);
}

const exe = resolveBrowserExe();
const server = await startStaticServer({ port: Number(process.env.PORT ?? 8765), host: '127.0.0.1', root: DIST_DIR, quiet: false });
console.log(`静态服务器已启动：${server.url}（浏览器：${exe ?? 'Playwright 默认'}）`);

let exitCode = 0;
try {
  const round1 = await runRound1(server.url, exe);
  const round2 = await runRound2(server.url, exe);
  check('全程无未捕获页面错误或 console.error', pageErrors.length === 0, pageErrors.slice(0, 10));
  const report = writeReports(round1, round2, exe);
  console.log(`\n报告已写入：reports/acceptance.json / reports/acceptance.md`);
  console.log(`总体：${report.allPass ? 'ALL CHECKS PASSED' : 'HAS FAILURES'}（${report.checks.filter((c) => c.pass).length}/${report.checks.length}）`);
  if (!report.allPass) exitCode = 1;
} catch (error) {
  console.error('验收脚本异常：', error);
  exitCode = 2;
} finally {
  await new Promise((resolvePromise) => server.server.close(resolvePromise));
}
process.exit(exitCode);
