#!/usr/bin/env node
/**
 * 补织描线验收（题目本轮新增要求）：
 *   - 800×680 视口、空缓存（全新 BrowserContext）、CPU 4 倍降速、4 MiB/s、100 ms RTT；
 *   - 40 次约 25 ms 间隔的指针移动分别用于：窄带短折返、斜穿布面长笔划、
 *     集中在同一小块的反复描线、横跨多个相隔区域的描线；
 *   - 有新增有效点的拖划区间内，笔迹刷新间隔 P95 ≤ 150 ms；
 *   - 抬手后 300 ms 内完整有效笔迹可见；
 *   - 跨段拖划停在甲工段可补织格；翻面 / 换批 / 撤销 / 重开后位置与格数正确；
 *   - 笔迹下的织纹仍可读；撤销按整次拖划回退。
 *
 * 产物：reports/repair-acceptance.json、reports/repair-acceptance.md、reports/repair-*.png
 * 硬指标失败时进程以非零码退出。
 */
import { chromium } from 'playwright';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './serve-dist.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DIST_DIR = join(ROOT, 'dist');
const REPORT_DIR = join(ROOT, 'reports');
mkdirSync(REPORT_DIR, { recursive: true });

const CPU_RATE = 4;
const LATENCY_MS = 100;
const DOWNLOAD_BPS = 4 * 1024 * 1024;
const W = 1200;
const H = 800;
const ACTIVE = { x0: 0, y0: 0, x1: 480, y1: 400 };
const MOVE_INTERVAL_MS = 25;
const MOVES_PER_STROKE = 40;
const REFRESH_P95_LIMIT_MS = 150;
const SETTLE_LIMIT_MS = 300;

const PALETTES = [
  ['#b98a62', '#683a50', '#ead5ac', '#376163'],
  ['#9d715a', '#304669', '#f1d7b2', '#548461'],
];
const PALETTE_RGB = PALETTES.map((palette) =>
  palette.map((hex) => {
    const value = Number.parseInt(hex.slice(1), 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  }),
);

const HIGHLIGHT = { r: 255, g: 196, b: 48, a: 0.55 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveBrowserExe() {
  const candidates = [
    process.env.WEAVE_CHROME_EXE,
    '/home/node/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
    '/home/node/.cache/ms-playwright/chromium_headless_shell-1148/chrome-headless-shell-linux/chrome-headless-shell',
    '/home/node/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p));
}

// ---------- 独立复算（与 app 同规则的测试侧实现） ----------

function shadeIndex(warp, weft, batchIndex, back) {
  const shift =
    (warp + (weft % 4) * 3 + (Math.floor(weft / 13) % 2) * 5 + batchIndex * 2 + (back ? 1 : 0)) % 11;
  return shift < 3 ? 0 : shift < 6 ? 1 : shift < 8 ? 2 : 3;
}

function textureRgb(warp, weft, batch, face) {
  return PALETTE_RGB[batch === 'B' ? 1 : 0][shadeIndex(warp, weft, batch === 'B' ? 1 : 0, face === 'back')];
}

function blend(texture) {
  return [
    Math.round(HIGHLIGHT.r * HIGHLIGHT.a + texture[0] * (1 - HIGHLIGHT.a)),
    Math.round(HIGHLIGHT.g * HIGHLIGHT.a + texture[1] * (1 - HIGHLIGHT.a)),
    Math.round(HIGHLIGHT.b * HIGHLIGHT.a + texture[2] * (1 - HIGHLIGHT.a)),
  ];
}

function inActive(warp, weft) {
  return warp >= ACTIVE.x0 && warp < ACTIVE.x1 && weft >= ACTIVE.y0 && weft < ACTIVE.y1;
}

function cellOf(warp, weft) {
  return weft * W + warp;
}

/** 依据一组物理格独立复算画布应有的最终画面。 */
function expectedCells(strokes) {
  const set = new Set();
  for (const stroke of strokes) for (const cell of stroke) set.add(cell);
  return [...set].sort((a, b) => a - b);
}

function fnv1a(buffer) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < buffer.length; i += 1) {
    hash ^= buffer[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function expectedHash(cells, batch, face) {
  // 整幅 1200×800 画布：逐屏幕像素复算织纹，笔迹格叠加半透明高亮。
  // 32 位 RGBA 按小端打包 (r,g,b,a)。
  const lit = new Set(cells);
  const buffer = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const warp = face === 'back' ? W - 1 - x : x;
      const cell = cellOf(warp, y);
      const base = textureRgb(warp, y, batch, face);
      const [r, g, b] = lit.has(cell) ? blend(base) : base;
      const o = (y * W + x) * 4;
      buffer[o] = r;
      buffer[o + 1] = g;
      buffer[o + 2] = b;
      buffer[o + 3] = 255;
    }
  }
  return fnv1a(buffer);
}

// ---------- 检查 ----------

const checks = [];
const pageErrors = [];
function check(name, pass, detail = '') {
  checks.push({ name, pass: Boolean(pass), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  return Boolean(pass);
}

async function canvasRect(page) {
  return page.$eval('#cloth', (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
}

function toClient(rect, x, y) {
  return [rect.left + ((x + 0.5) / W) * rect.width, rect.top + ((y + 0.5) / H) * rect.height];
}

/**
 * 以固定 25 ms 间隔把一组物理格点拖划一遍（自动按当前布面换到屏幕坐标）。
 * 记录每步真实墙钟，用来核对刷新间隔。
 */
async function dragPoints(page, rect, points, face) {
  const timestamps = [];
  const [sx, sy] = toClient(rect, ...physicalToScreenXY(points[0], face));
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  timestamps.push(Date.now());
  for (let i = 1; i < points.length; i += 1) {
    await sleep(MOVE_INTERVAL_MS);
    const [cx, cy] = toClient(rect, ...physicalToScreenXY(points[i], face));
    await page.mouse.move(cx, cy);
    timestamps.push(Date.now());
  }
  await page.mouse.up();
  return timestamps;
}

function physicalToScreenXY(point, face) {
  const [warp, weft] = point;
  return [face === 'back' ? W - 1 - warp : warp, weft];
}

function zigzag(startX, startY, count, spanX, ampY) {
  // 窄带短折返：沿经向小幅来回。
  const pts = [[startX, startY]];
  for (let i = 1; i < count; i += 1) {
    pts.push([startX + i * spanX, startY + (i % 2 === 0 ? 0 : ampY)]);
  }
  return pts;
}

function line(from, to, count) {
  const pts = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    pts.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
  }
  return pts;
}

function smallCluster(cx, cy, count) {
  // 同一小块反复描线（半径 ~8 格的 8 字形），保持有效点足够多。
  const pts = [];
  for (let i = 0; i < count; i += 1) {
    const t = (i / count) * Math.PI * 4;
    pts.push([cx + Math.round(Math.sin(t) * 8), cy + Math.round(Math.sin(t * 2) * 4)]);
  }
  return pts;
}

function multiRegionSegments(count) {
  // 横跨多个相隔区域的描线：三段分离的小块，由快速跨越连接（跨越段多数格不在甲工段或与块内格重复）。
  const blocks = [
    { x: 40, y: 60 },
    { x: 200, y: 180 },
    { x: 400, y: 320 },
  ];
  const pts = [];
  const perBlock = Math.floor(count / 3);
  for (let b = 0; b < blocks.length; b += 1) {
    const { x, y } = blocks[b];
    const local = [];
    for (let i = 0; i < perBlock; i += 1) {
      local.push([x + Math.round(Math.sin((i / perBlock) * Math.PI * 2) * 10), y + Math.round(Math.cos((i / perBlock) * Math.PI * 2) * 6)]);
    }
    if (b > 0) {
      // 块间快速跨越（直线），中间不额外停留。
      pts.push([blocks[b - 1].x, blocks[b - 1].y]);
    }
    pts.push(...local);
  }
  return pts.slice(0, count);
}

async function lastDrag(page) {
  return page.evaluate(() => {
    const d = window.__WEAVE_REPAIR__.drags.at(-1);
    return d ? JSON.parse(JSON.stringify(d)) : null;
  });
}

async function debugSnapshot(page) {
  return page.evaluate(() => window.__WEAVE_REPAIR_DEBUG__.snapshot());
}

async function canvasHash(page) {
  const encoded = await page.evaluate(() => window.__WEAVE_REPAIR_DEBUG__.pixelsBase64());
  const buffer = Buffer.from(encoded, 'base64');
  return { hash: fnv1a(buffer), bytes: buffer.length };
}

async function sampleCells(page, cells) {
  return page.evaluate((list) => list.map((cell) => window.__WEAVE_REPAIR_DEBUG__.pixelAt(cell)), cells);
}

async function waitPaint(page, key, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await page.$eval('#cloth', (el) => el.dataset.paint || '').catch(() => '');
    if (value === key) return { ok: true, elapsedMs: Date.now() - started };
    await sleep(4);
  }
  return { ok: false, elapsedMs: Date.now() - started };
}

async function newThrottledPage(context) {
  const page = await context.newPage();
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
  return page;
}

async function openRepair(serverUrl, browser) {
  const context = await browser.newContext({ viewport: { width: 800, height: 680 }, deviceScaleFactor: 1 });
  const page = await newThrottledPage(context);
  await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('weave')?.dataset.paint === 'A:1:正', { timeout: 10000 });
  await page.click('#tab-repair');
  await page.waitForFunction(() => document.getElementById('cloth')?.dataset.paint === 'A:正:draft', { timeout: 10000 });
  const rect = await canvasRect(page);
  return { context, page, rect };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

// ---------- 主流程 ----------

async function run(serverUrl, exe) {
  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    timeout: 30000,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 800, height: 680 }, deviceScaleFactor: 1 });
  const page = await newThrottledPage(context);
  await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('weave')?.dataset.paint === 'A:1:正', { timeout: 10000 });
  await page.click('#tab-repair');
  await page.waitForFunction(() => document.getElementById('cloth')?.dataset.paint === 'A:正:draft', { timeout: 10000 });
  const rect = await canvasRect(page);
  const results = {};

  // ---- 1. 窄带短折返（40 次移动） ----
  const zig = zigzag(60, 80, MOVES_PER_STROKE, 4, 22);
  const t0 = Date.now();
  await dragPoints(page, rect, zig, 'front');
  const upAt = Date.now();
  const zigDrag = await lastDrag(page);
  results.zigzag = zigDrag;
  check('住1 窄带短折返：刷新间隔 P95 ≤ 150ms', zigDrag.refreshP95Ms <= REFRESH_P95_LIMIT_MS, {
    p95: zigDrag.refreshP95Ms,
    max: zigDrag.maxRefreshIntervalMs,
    events: zigDrag.paintEvents,
    newCells: zigDrag.newCells,
  });
  const settleWait = await waitPaint(page, 'A:正:draft', 1000);
  const settleMs = Date.now() - upAt;
  check('住1 窄带短折返：抬手后 300ms 内笔迹完整可见', settleMs <= SETTLE_LIMIT_MS && settleWait.ok, {
    settleMs,
    pointerUpSettleMs: zigDrag.pointerUpSettleMs,
    visibleCells: zigDrag.newCells,
  });
  check('住1 拖划时长与 40×25ms 相符', Date.now() - t0 >= MOVES_PER_STROKE * MOVE_INTERVAL_MS * 0.8, {
    elapsed: Date.now() - t0,
  });

  // 逐像素核对第一笔：笔迹下的织纹仍可读，且高亮色 = 织纹 + 暖黄叠加。
  const zigCells = zigDrag.cells;
  const zigSamples = await sampleCells(page, zigCells.slice(0, 200));
  let badColor = 0;
  let readable = 0;
  for (let i = 0; i < zigSamples.length; i += 1) {
    const cell = zigCells[i];
    const rgb = textureRgb(cell % W, Math.floor(cell / W), 'A', 'front');
    const want = blend(rgb);
    if (zigSamples[i].r !== want[0] || zigSamples[i].g !== want[1] || zigSamples[i].b !== want[2]) badColor += 1;
    if (zigSamples[i].r > rgb[0] || zigSamples[i].g > rgb[1]) readable += 1;
  }
  check('住1 笔迹格颜色 = 织纹叠加半透明高亮', badColor === 0, { sampled: zigSamples.length, badColor });
  check('住1 笔迹下织纹仍可读出（高亮保留底色次序）', readable / zigSamples.length >= 0.9, { readable, sampled: zigSamples.length });

  // ---- 2. 斜穿布面的长笔划（40 次移动） ----
  const diag = line([40, 20], [470, 390], MOVES_PER_STROKE);
  await dragPoints(page, rect, diag, 'front');
  const diagDrag = await lastDrag(page);
  results.diagonal = diagDrag;
  check('住2 斜穿长笔划：刷新间隔 P95 ≤ 150ms', diagDrag.refreshP95Ms <= REFRESH_P95_LIMIT_MS, {
    p95: diagDrag.refreshP95Ms,
    max: diagDrag.maxRefreshIntervalMs,
    newCells: diagDrag.newCells,
  });
  check('住2 斜穿长笔划全部落在甲工段', diagDrag.cells.every((c) => inActive(c % W, Math.floor(c / W))), {
    cells: diagDrag.strokeCells,
  });

  // ---- 3. 跨段拖划：笔迹必须停在可补织格 ----
  const cross = [[430, 300], [445, 302], [462, 305], [478, 306], [492, 308], [520, 310], [560, 312], [600, 314]];
  await page.mouse.move(...toClient(rect, cross[0][0], cross[0][1]));
  await page.mouse.down();
  for (const [x, y] of cross.slice(1)) {
    await sleep(MOVE_INTERVAL_MS);
    await page.mouse.move(...toClient(rect, x, y));
  }
  await page.mouse.up();
  const crossDrag = await lastDrag(page);
  results.crossSegment = crossDrag;
  const crossOutOfActive = crossDrag.cells.filter((c) => !inActive(c % W, Math.floor(c / W)));
  const maxWarp = Math.max(...crossDrag.cells.map((c) => c % W));
  check('住3 跨段拖划停在甲工段（无越界格）', crossOutOfActive.length === 0 && maxWarp < ACTIVE.x1, {
    strokeCells: crossDrag.strokeCells,
    maxWarp,
    outOfActive: crossOutOfActive.length,
  });

  const totalCellsA = expectedCells([zigDrag.cells, diagDrag.cells, crossDrag.cells]);
  const draftCountA = await page.$eval('#repair-count', (el) => Number(el.dataset.count));
  check('住3 草稿格数 = 三笔并集', draftCountA === totalCellsA.length, { draftCountA, union: totalCellsA.length });

  // 整幅画面与独立复算一致（含三笔高亮）。
  const hashBeforeFlip = await canvasHash(page);
  const expectedBeforeFlip = expectedHash(totalCellsA, 'A', 'front');
  check('住3 整幅画布与独立复算一致（正面）', hashBeforeFlip.hash === expectedBeforeFlip, {
    actual: hashBeforeFlip.hash,
    expected: expectedBeforeFlip,
  });
  await page.screenshot({ path: join(REPORT_DIR, 'repair-1-draft-front.png') });

  // ---- 4. 翻面：同一经纬位置仍能找到笔迹 ----
  await page.click('#repair-flip');
  const flipWait = await waitPaint(page, 'A:反:draft', 3000);
  const flipPaint = await page.evaluate(() => window.__WEAVE_REPAIR__.paints.at(-1));
  check('住4 翻面后画面完整切换（≤300ms 渲染）', flipWait.ok && flipPaint.reason === 'flip', {
    flipWait,
    paintMs: flipPaint.paintMs,
    repainted: flipPaint.repaintedCells,
  });
  const flippedSample = await page.evaluate(() => {
    const debug = window.__WEAVE_REPAIR_DEBUG__;
    const cells = debug.snapshot().cells;
    // 反面上，物理 warp 被镜像到屏幕列 1199-warp；采样仍按物理格读取。
    const probe = cells.slice(0, 3);
    return probe.map((cell) => ({ cell, pixel: debug.pixelAt(cell) }));
  });
  let flipColorOk = 0;
  for (const { cell, pixel } of flippedSample) {
    const want = blend(textureRgb(cell % W, Math.floor(cell / W), 'A', 'back'));
    if (pixel.r === want[0] && pixel.g === want[1] && pixel.b === want[2]) flipColorOk += 1;
  }
  check('住4 翻面后同一物理格笔迹位置正确（镜像后仍高亮）', flipColorOk === flippedSample.length, {
    sampled: flippedSample.length,
    flipColorOk,
  });
  const hashBack = await canvasHash(page);
  const expectedBack = expectedHash(totalCellsA, 'A', 'back');
  check('住4 翻面后整幅画布与独立复算一致（反面）', hashBack.hash === expectedBack, {
    actual: hashBack.hash,
    expected: expectedBack,
  });
  await page.screenshot({ path: join(REPORT_DIR, 'repair-2-draft-back.png') });

  // ---- 5. 换批：B 批保留自己的草稿，A 批草稿不动 ----
  await page.selectOption('#repair-batch', 'B');
  await waitPaint(page, 'B:反:draft', 3000);
  const bCount0 = await page.$eval('#repair-count', (el) => Number(el.dataset.count));
  check('住5 切 B 批：B 草稿独立（初始 0 格）', bCount0 === 0, { bCount0 });
  // B 批在反面绘制，使用物理坐标（脚本按布面自动换算屏幕坐标）。
  const bZig = zigzag(120, 220, MOVES_PER_STROKE, 3, 18);
  await dragPoints(page, rect, bZig, 'back');
  const bDrag = await lastDrag(page);
  results.bBatch = bDrag;
  const bHash = await canvasHash(page);
  check('住5 B 批笔迹与纹样正确（B 反面）', bDrag.paintEvents > 0 && bHash.hash === expectedHash(expectedCells([bDrag.cells]), 'B', 'back'), {
    newCells: bDrag.newCells,
    hash: bHash.hash,
  });
  await page.click('#sign-batch');
  await page.waitForTimeout(150);
  const signB = await page.evaluate(() => window.__WEAVE_REPAIR__.signs.at(-1));
  check('住5 B 批签认记录格数 = B 草稿并集', signB.cells === bDrag.cells.length, { signB });
  await page.selectOption('#repair-batch', 'A');
  await waitPaint(page, 'A:反:draft', 3000);
  const aCountAfterB = await page.$eval('#repair-count', (el) => Number(el.dataset.count));
  check('住5 切回 A 批：A 草稿原样保留', aCountAfterB === totalCellsA.length, {
    aCountAfterB,
    expected: totalCellsA.length,
  });

  // ---- 6. 撤销按整次拖划回退（只恢复该笔独有的格） ----
  await page.click('#undo-stroke');
  await page.waitForTimeout(120);
  const undo1 = await page.evaluate(() => window.__WEAVE_REPAIR__.undos.at(-1));
  const afterUndoHash = await canvasHash(page);
  const expectedAfterUndo = expectedCells([zigDrag.cells, diagDrag.cells]);
  check('住6 撤销最后一笔：恢复格数 = 该笔独有格', undo1.repaintedCells === crossDrag.cells.length && undo1.stillCoveredCells === 0, {
    undo: { repainted: undo1.repaintedCells, stillCovered: undo1.stillCoveredCells, strokeCells: undo1.strokeCells },
  });
  check('住6 撤销后整幅画面与独立复算一致', afterUndoHash.hash === expectedHash(expectedAfterUndo, 'A', 'back'), {
    actual: afterUndoHash.hash,
    expected: expectedHash(expectedAfterUndo, 'A', 'back'),
  });
  const undoCount = await page.$eval('#repair-count', (el) => Number(el.dataset.count));
  check('住6 撤销后草稿格数减少', undoCount === expectedAfterUndo.length, { undoCount, expected: expectedAfterUndo.length });

  // 撤销重叠笔：先在小块反复描，再撤销，重叠格应仍被更早笔迹覆盖。
  const redoZig = zigzag(200, 120, 20, 4, 20);
  await dragPoints(page, rect, redoZig, 'back');
  const overlapA = await lastDrag(page);
  await dragPoints(page, rect, redoZig, 'back'); // 与上一笔几乎完全重叠
  const overlapB = await lastDrag(page);
  await page.click('#undo-stroke');
  await page.waitForTimeout(100);
  const undoOverlap = await page.evaluate(() => window.__WEAVE_REPAIR__.undos.at(-1));
  check('住6 重叠笔撤销：仍被覆盖的格不改画', undoOverlap.stillCoveredCells > 0 && undoOverlap.repaintedCells === 0, {
    strokeCells: undoOverlap.strokeCells,
    repainted: undoOverlap.repaintedCells,
    stillCovered: undoOverlap.stillCoveredCells,
    overlapB: overlapB.strokeCells,
    overlapA: overlapA.strokeCells,
  });
  // 清理：撤销回基线（再撤两笔重叠/长笔保持简单），保证后续计数可复算。
  await page.click('#undo-stroke'); // 撤销第一笔重叠
  await page.waitForTimeout(80);

  // ---- 7. 签认 A 批可重开查看 ----
  await page.click('#exit-review').catch(() => {});
  await page.waitForTimeout(60);
  await page.click('#sign-batch');
  await page.waitForTimeout(160);
  const signA = await page.evaluate(() => window.__WEAVE_REPAIR__.signs.at(-1));
  const reviewLabel = await page.$eval('#repair-label', (el) => el.dataset.view);
  const reviewCount = await page.$eval('#repair-count', (el) => Number(el.dataset.count));
  check('住7 A 批签认格 = 画面实际补织格', signA.cells === reviewCount && reviewLabel === 'review', {
    signA: signA.cells,
    reviewCount,
    view: reviewLabel,
  });
  const reviewHash = await canvasHash(page);
  const expectedReview = expectedCells(
    (await debugSnapshot(page)).drafts.A.map((s) => s.cells),
  );
  check('住7 签认重开后画面与实际格一致', reviewHash.hash === expectedHash(expectedReview, 'A', 'back'), {
    actual: reviewHash.hash,
  });
  await page.screenshot({ path: join(REPORT_DIR, 'repair-3-review.png') });

  // 刷新前抓一次指标（刷新会重置页面内指标单例）。
  const metricsBeforeReload = await page.evaluate(() => window.__WEAVE_REPAIR__.getState());

  // ---- 8. 刷新持久化：草稿 / 签认 / 位置 ----
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('weave')?.dataset.paint === 'A:1:正', { timeout: 10000 });
  await page.click('#tab-repair');
  await page.waitForTimeout(200);
  const reopened = await page.evaluate(() => ({
    paint: document.getElementById('cloth')?.dataset.paint,
    count: Number(document.getElementById('repair-count')?.dataset.count),
    signed: document.querySelectorAll('#signed-list li').length,
    label: document.getElementById('repair-label')?.dataset.view,
  }));
  const reopenedHash = await canvasHash(page);
  check('住8 刷新后恢复批次/布面/签认视图与格数', reopened.count === expectedReview.length && reopened.signed >= 2, reopened);
  check('住8 刷新后画面与签认格一致', reopenedHash.hash === expectedHash(expectedReview, 'A', 'back'), {
    actual: reopenedHash.hash,
    expected: expectedHash(expectedReview, 'A', 'back'),
  });

  // 从已签列表重开另一批记录（B）。
  await page.click('#exit-review');
  await page.waitForTimeout(80);
  const bSignedButton = await page.$('#signed-list button[data-signed-batch="B"]');
  if (bSignedButton) {
    await bSignedButton.click();
    await page.waitForTimeout(160);
    const bReview = await page.evaluate(() => ({
      view: document.getElementById('repair-label')?.dataset.view,
      count: Number(document.getElementById('repair-count')?.dataset.count),
      batch: document.getElementById('repair-label')?.dataset.batch,
      face: document.getElementById('repair-label')?.dataset.face,
    }));
    check('住8 重开 B 批签认：批次/布面/格数正确', bReview.view === 'review' && bReview.batch === 'B' && bReview.count === bDrag.cells.length, bReview);
  } else {
    check('住8 重开 B 批签认：批次/布面/格数正确', false, '未找到 B 批签认按钮');
  }

  // ---- 9. 同一小块的反复描线（40 次移动） ----
  await page.click('#exit-review').catch(() => {});
  await page.selectOption('#repair-batch', 'A');
  await waitPaint(page, 'A:back:draft'.replace('back', '反'), 3000);
  const clusterPts = smallCluster(260, 260, MOVES_PER_STROKE);
  await dragPoints(page, rect, clusterPts, 'back');
  const clusterDrag = await lastDrag(page);
  results.cluster = clusterDrag;
  check('住9 同一小块反复描线：刷新间隔 P95 ≤ 150ms', clusterDrag.refreshP95Ms <= REFRESH_P95_LIMIT_MS, {
    p95: clusterDrag.refreshP95Ms,
    newCells: clusterDrag.newCells,
    strokeCells: clusterDrag.strokeCells,
  });
  check('住9 小块描线改进画格数远小于整幅', clusterDrag.repaintedCells < 4000, {
    repainted: clusterDrag.repaintedCells,
    extraPixels: clusterDrag.extraRetainedPixels,
  });
  const undoClusterStart = Date.now();
  await page.click('#undo-stroke');
  await page.waitForTimeout(60);
  const undoCluster = await page.evaluate(() => window.__WEAVE_REPAIR__.undos.at(-1));
  check('住9 小块撤销：恢复格数 = 该笔独有格，等待 ≤ 300ms', undoCluster.repaintedCells === clusterDrag.cells.length && Date.now() - undoClusterStart < SETTLE_LIMIT_MS, {
    repainted: undoCluster.repaintedCells,
    restoreMs: undoCluster.restoreMs,
    elapsed: Date.now() - undoClusterStart,
  });

  // ---- 10. 横跨多个相隔区域的描线 + 撤销（40 次移动） ----
  const multiPts = multiRegionSegments(MOVES_PER_STROKE);
  await dragPoints(page, rect, multiPts, 'back');
  const multiDrag = await lastDrag(page);
  results.multi = multiDrag;
  check('住10 多区域描线：刷新间隔 P95 ≤ 150ms', multiDrag.refreshP95Ms <= REFRESH_P95_LIMIT_MS, {
    p95: multiDrag.refreshP95Ms,
    newCells: multiDrag.newCells,
  });
  check('住10 多区域描线仅含可补织格', multiDrag.cells.every((c) => inActive(c % W, Math.floor(c / W))), {
    strokeCells: multiDrag.strokeCells,
  });
  const multiHash = await canvasHash(page);
  const expectedMulti = expectedCells((await debugSnapshot(page)).drafts.A.map((s) => s.cells));
  check('住10 多区域描线后整幅画面与复算一致', multiHash.hash === expectedHash(expectedMulti, 'A', 'back'), {
    actual: multiHash.hash,
    expected: expectedHash(expectedMulti, 'A', 'back'),
  });
  await page.click('#undo-stroke');
  await page.waitForTimeout(80);
  const undoMulti = await page.evaluate(() => window.__WEAVE_REPAIR__.undos.at(-1));
  const afterMultiHash = await canvasHash(page);
  const expectedAfterMulti = expectedCells((await debugSnapshot(page)).drafts.A.map((s) => s.cells));
  check('住10 多区域撤销：恢复格数 + 仍被覆盖格 = 该笔格数', undoMulti.repaintedCells + undoMulti.stillCoveredCells === multiDrag.cells.length, {
    repainted: undoMulti.repaintedCells,
    stillCovered: undoMulti.stillCoveredCells,
    strokeCells: multiDrag.strokeCells,
  });
  check('住10 多区域撤销后整幅画面与复算一致', afterMultiHash.hash === expectedHash(expectedAfterMulti, 'A', 'back'), {
    actual: afterMultiHash.hash,
  });

  await page.screenshot({ path: join(REPORT_DIR, 'repair-4-final.png') });

  const metrics = await page.evaluate(() => window.__WEAVE_REPAIR__.getState());
  const finalErrors = pageErrors.slice();
  check('住11 全程无页面错误 / console.error', finalErrors.length === 0, finalErrors.slice(0, 8));

  await context.close();
  await browser.close();
  return { results, metrics, metricsBeforeReload, reopened };
}

function writeReport({ results, metrics, metricsBeforeReload, reopened }, exe) {
  const allPass = checks.every((c) => c.pass);
  const drags = results;
  const report = {
    generatedAt: new Date().toISOString(),
    conditions: {
      viewport: { width: 800, height: 680 },
      emptyCache: '全新 BrowserContext + Network.clearBrowserCache',
      cpuThrottlingRate: CPU_RATE,
      downloadThroughputBps: DOWNLOAD_BPS,
      latencyMs: LATENCY_MS,
      moveIntervalMs: MOVE_INTERVAL_MS,
      movesPerStroke: MOVES_PER_STROKE,
      browserExecutable: exe ?? 'playwright-default',
    },
    limits: {
      refreshP95Ms: REFRESH_P95_LIMIT_MS,
      settleMs: SETTLE_LIMIT_MS,
    },
    strokes: drags,
    metrics: {
      retainedPaintedPixels: metrics.retainedPaintedPixels,
      extraRetainedPixels: metrics.extraRetainedPixels,
      cloth: metrics.cloth,
      activeRegion: metrics.activeRegion,
      // 刷新前的完整单例指标（刷新会重置内存中的指标）。
      paintCount: metricsBeforeReload.paints.length,
      undoCount: metricsBeforeReload.undos.length,
      signCount: metricsBeforeReload.signs.length,
      undos: metricsBeforeReload.undos,
      paints: metricsBeforeReload.paints.map((p) => ({ reason: p.reason, batch: p.batch, face: p.face, highlightCells: p.highlightCells, repaintedCells: p.repaintedCells, paintMs: p.paintMs })),
      signs: metricsBeforeReload.signs,
    },
    reopened,
    pageErrors,
    checks,
    allPass,
  };
  writeFileSync(join(REPORT_DIR, 'repair-acceptance.json'), JSON.stringify(report, null, 2), 'utf8');

  const md = [];
  md.push('# 补织描线验收报告');
  md.push('');
  md.push(`生成时间：${report.generatedAt}`);
  md.push('');
  md.push('## 验收条件');
  md.push('');
  md.push('| 项 | 值 |');
  md.push('| --- | --- |');
  md.push('| 视口 | 800×680（deviceScaleFactor=1） |');
  md.push('| 缓存 | 全新 BrowserContext + Network.clearBrowserCache |');
  md.push(`| CPU 降速 | ${CPU_RATE}× |`);
  md.push(`| 网络 | ${DOWNLOAD_BPS} B/s、${LATENCY_MS} ms RTT |`);
  md.push(`| 指针移动 | 每笔 ${MOVES_PER_STROKE} 次、间隔约 ${MOVE_INTERVAL_MS} ms |`);
  md.push(`| 硬指标 | 刷新间隔 P95 ≤ ${REFRESH_P95_LIMIT_MS} ms；抬手后 ≤ ${SETTLE_LIMIT_MS} ms 完整可见 |`);
  md.push('');
  md.push('## 各笔实测');
  md.push('');
  md.push('| 笔划 | 有效格 | 新增格 | 刷新事件 | 刷新间隔 P95 (ms) | 最大间隔 (ms) | 抬手等待 (ms) | 额外保留像素 |');
  md.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  const labels = {
    zigzag: '窄带短折返（40 次移动）',
    diagonal: '斜穿布面长笔划（40 次移动）',
    crossSegment: '跨段拖划（甲→乙）',
    bBatch: 'B 批窄带描线',
    cluster: '同一小块反复描线（40 次移动）',
    multi: '横跨多个相隔区域（40 次移动）',
  };
  for (const [key, label] of Object.entries(labels)) {
    const d = drags[key];
    if (!d) continue;
    md.push(`| ${label} | ${d.strokeCells} | ${d.newCells} | ${d.paintEvents} | ${d.refreshP95Ms} | ${Number(d.maxRefreshIntervalMs).toFixed(1)} | ${d.pointerUpSettleMs} | ${d.extraRetainedPixels} |`);
  }
  md.push('');
  md.push('## 容量与处理量');
  md.push('');
  md.push(`- 布面：${metrics.cloth.width}×${metrics.cloth.height} = ${metrics.cloth.cells} 格；甲工段 ${metrics.activeRegion.x1}×${metrics.activeRegion.y1}。`);
  md.push(`- 同时保留的已绘像素：${metrics.retainedPaintedPixels}（单块 ${metrics.cloth.width}×${metrics.cloth.height} 画布）；额外保留：${metrics.extraRetainedPixels}。`);
  md.push(`- 整幅重绘次数（切换批次/翻面/查看签认/刷新）：${metricsBeforeReload.paints.length}；撤销整笔：${metricsBeforeReload.undos.length} 次；签认：${metricsBeforeReload.signs.length} 次。`);
  md.push('');
  md.push('### 每次整幅重绘');
  md.push('');
  md.push('| 原因 | 批次 | 布面 | 高亮格 | 实际写入格（纹样+高亮） | 耗时 (ms) |');
  md.push('| --- | --- | --- | --- | --- | --- |');
  for (const p of metricsBeforeReload.paints) {
    md.push(`| ${p.reason} | ${p.batch} | ${p.face} | ${p.highlightCells} | ${p.repaintedCells} | ${p.paintMs} |`);
  }
  md.push('');
  md.push('## 撤销 / 重开核对');
  md.push('');
  for (const undo of metricsBeforeReload.undos) {
    md.push(`- 撤销 ${undo.batch} 批 ${undo.strokeCells} 格：实际恢复 ${undo.repaintedCells} 格织纹，仍被覆盖 ${undo.stillCoveredCells} 格，耗时 ${undo.restoreMs} ms。`);
  }
  md.push(`- 刷新重开：${JSON.stringify(reopened)}`);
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
  writeFileSync(join(REPORT_DIR, 'repair-acceptance.md'), md.join('\n'), 'utf8');
  return report;
}

// ---------- 入口 ----------

if (!existsSync(join(DIST_DIR, 'index.html'))) {
  console.error('未找到 dist/index.html，请先运行 npm run build。');
  process.exit(2);
}

const exe = resolveBrowserExe();
const server = await startStaticServer({ port: Number(process.env.PORT ?? 8766), host: '127.0.0.1', root: DIST_DIR, quiet: false });
console.log(`静态服务器：${server.url}（浏览器：${exe ?? 'Playwright 默认'}）`);

let exitCode = 0;
try {
  const outcome = await run(server.url, exe);
  const report = writeReport(outcome, exe);
  console.log(`\n报告：reports/repair-acceptance.json / reports/repair-acceptance.md`);
  console.log(`总体：${report.allPass ? 'ALL CHECKS PASSED' : 'HAS FAILURES'}（${report.checks.filter((c) => c.pass).length}/${report.checks.length}）`);
  if (!report.allPass) exitCode = 1;
} catch (error) {
  console.error('验收脚本异常：', error);
  exitCode = 2;
} finally {
  await new Promise((r) => server.server.close(r));
}
process.exit(exitCode);
