# 织造工坊试织校样台（React + TypeScript + Vite 修订版）

织工在平板上核对试织布样中需要补织的格位：按**批次（A / B，同款号的两次试织）**与**样号（每批 12 张）**开样，**翻面**核对正/反两面（同一片布，从右边翻过时左右换位、表面纱色切换），**点选实际补织格**并**签认**。签认位置带批次、样号、布面与物理坐标，关页重开后可恢复到当时那片布的布面位置。

本仓库是对题目附件中初版校样台的修订交付：源码可维护、`npm ci && npm run build` 可复现构建、`dist/` 为可直接静态托管的发布版，并附带一键 Docker / Compose 配置与按题目条件执行的两轮自动验收脚本及报告。

在顶部“补织描线”页签另有一个 1200×800 的补织工作台（对应附件 `repair/`）：用指针在布面上拖划圈出需补织的连串格，**左侧 480×400 甲工段**本轮可补织，**甲乙两组分管的其余区域**不开放；跨过交界的拖划会停在可补织格。可**翻面**（左右换位、经纬位置不变）、**切换批次**（A/B 各批草稿独立保留）、**撤销整笔**（按整次拖划回退，只恢复该笔独有的格）、**按批次签认**，签认后可从“已签记录”重开查看当时的补织格。

## 功能与修订要点

| 初版问题 | 本版修订 |
| --- | --- |
| 首开拉取 `A-whole.bin`（3.5 MiB / 3,686,400 B，12 张 concatenate），限速下等待很久 | 只按 `批次-样号` 拉单张 `{A\|B}-{n}.bin`，每张恰好 640×480 = **307,200 B = 300 KiB**，满足第一轮织样资料 ≤ 340 KiB |
| 每格一次 `fillRect` + 切换 `fillStyle`，307,200 次状态调用，4× CPU 降速下翻面慢 | 预计算 256 项 Uint32 颜色查找表，整帧写入 `ImageData` 后单次 `putImageData`；每次翻面仍完整重处理 307,200 格，实测绘制 ≤ 9 ms（4× 降速） |
| 快速换批次时旧请求晚返回会覆盖新画面（“还显示上一片布”），旧画布继续按新状态收点 | 加载代次令牌 + `AbortController` + 提交前校验；切换瞬间令当前帧身份失效；点击只接受 `data-paint` 与当前选择一致的已绘帧；加载遮罩拦截在途点击 |
| 反面点击未做左右还原，物理坐标错误 | 严格按题目规则换算：反面屏幕列 `sx` ↔ 记录经纱 `warp = 639 - sx`；纬纱行不变。标记也按同一映射定位 |
| 签认只存列表、重开回到默认正面 | `localStorage` 持久化签认记录（沿用原键 `weave-marks` 并增量扩展 `face/id/signedAt`，兼容旧数据）与最近会话 `weave-proof:session:v1`（批次/样号/布面/待选点）；刷新与关页重开均恢复 |
| 画面未完整显示也可签认 | 签认按钮仅在“整帧 `putImageData` 完成且画面键等于当前选择且已选格”时可用；处理函数内还有身份二次校验 |
| 无验收度量 | 内置 `window.__WEAVE_PROOF__` 指标单例与页面“校样性能记录”面板；`scripts/acceptance.mjs` 产出 JSON/Markdown 报告与截图 |

界面保留了初版的自动化契约元素 id：`#batch`、`#sample`、`#flip`、`#weave`（canvas，`data-paint="{批次}:{样号}:{正|反}"`）、`#label`、`#cursor`、`#sign`、`#message`、`#history`。

### 补织描线工作台

| 需求 | 实现 |
| --- | --- |
| 甲/乙两组分管的物理格，本轮只开放甲工段 | 布面按 **1200×800 物理格**记录；甲工段为左上 480×400 矩形。落笔与拖划逐格过滤，跨过交界时笔迹**停在最后的可补织格**，乙工段不落点 |
| 翻布后沿原笔迹找到相同经纬位置 | 笔迹以物理格（`weft*1200+warp`）存放；翻面只把屏幕列 `x` 换成 `1199-warp`，高亮随布面左右换位而物理位置不变 |
| 切换到另一批同款要保留各批草稿 | 草稿按 `{A,B}` 分别保存到 `localStorage` 的 `weave-repair-drafts:v1`，切批再切回、刷新、关页重开均不丢 |
| 撤销按整次拖划回退 | 每笔记录自己的物理格；撤销只回退最后一整笔，且仅恢复**该笔独有**的格（仍被更早笔迹覆盖的格保持高亮） |
| 按批次签认的入口，签认后可重开查看 | “按 A/B 批签认”把该批当前全部补织格与整笔快照写入 `weave-repair-signed:v1`；切到“查看已签”视图，列表点任意记录可按其批次/布面重开当时的格 |
| 笔迹刷新与抬手时限 | 拖划期间只用**脏矩形增量**提交新增格（不整幅重绘）；抬手后笔迹已完整落屏 |
| 笔迹下织纹可读 | 高亮为 `rgba(255,196,48,0.55)` 叠加在织纹上，仍可分辨纱线色；织纹按批次与正反面用整数取模 + 调色板 LUT 合成 |

补织布面与校样台互不影响：从顶部页签切换，首个页签加载时不会创建 1200×800 布面，避免拖慢校样台首帧。

## 数据与坐标规则

- 每个 `public/weave/{A,B}-{1..12}.bin` 是一张 640×480 织样的逐格记录，每格 1 字节：**低四位为正面色号、高四位为反面色号**，16 色板与附件一致。
- 记录坐标从左上角 `(0,0)` 起：`warp` 为正面从左到右的经纱编号 0..639，`weft` 为纬纱行 0..479。
- 正面视图：屏幕坐标 = 记录坐标。从右边翻布后，正面第 0 根经纱移到视图最右侧：反面屏幕 `x = 639 - warp`，颜色取高四位。两面使用同一份物理格记录。
- 附件中的 `*-whole.bin`（12 张拼接）与 `*-group*.bin`（无映射清单的 200 字节行块重组文件）本应用不使用，故未随发布版携带。

## 环境要求

- Node.js 22（题目容器预装 `/opt/node-22/bin/node`，npm 10）；或任意带 Docker / Docker Compose 的环境。
- 纯静态前端，**无后端、无数据库、无登录**；浏览器需支持 Canvas 2D 与 ES2022（验收使用 Chromium 1255 / Chrome for Testing 159 内核的 headless shell）。

## 本地启动（开发）

```bash
# 已配置 npmmirror  registry（题目容器内默认即是）；如在别处可先：
# npm config set registry https://registry.npmmirror.com
npm ci
npm run dev
# 打开 http://127.0.0.1:5173
```

## 可复现构建与静态托管发布版

```bash
npm ci
npm run build        # tsc --noEmit 类型检查 + vite build，产物在 dist/
```

`vite.config.ts` 使用 `base: './'`，`dist/` 可托管在根路径或任意子目录。三种本地托管方式任选：

```bash
# 方式一：仓库自带零依赖静态服务器（127.0.0.1:8765）
npm run serve:dist

# 方式二：Python 内置静态服务器
python3 -m http.server 8765 --bind 127.0.0.1 --directory dist

# 方式三：Vite 预览
npm run preview      # http://127.0.0.1:4173
```

打开 **http://127.0.0.1:8765/** 即可使用。`dist/` 为构建产物（已在 `.gitignore` 中忽略），请先执行 `npm ci && npm run build` 生成；本仓库交付时已在本容器内实际构建，本地托管与验收脚本都基于该产物。

## Docker 一键启动

```bash
docker compose up --build        # 构建并前台启动；或加 -d 后台
# 访问 http://127.0.0.1:8765
docker compose down              # 停止并移除容器
```

- `Dockerfile` 为多阶段构建：`node:22-alpine` 中 `npm ci && npm run build`，运行阶段仅 `nginx:1.27-alpine` 托管 `dist/`（配置见 `docker/nginx.conf`，含哈希资源长缓存、`/weave/` 二进制不压缩、HTML 不缓存）。
- Compose 默认把端口绑定到 `127.0.0.1:8765`；如需平板等局域网设备访问，把 `docker-compose.yml` 端口改为 `"8765:80"`。
- 构建默认使用 npmmirror，可用 `docker compose build --build-arg NPM_REGISTRY=https://registry.npmjs.org` 覆盖。
- 本仓库交付环境未提供 Docker 守护进程，因此镜像未在本容器内实际构建；容器内执行的构建步骤（`npm ci` 与 `npm run build`）已在本机用相同 Node 版本验证通过。

## 测试账号

本项目为**纯静态前端，不设登录与测试账号**，打开页面即为校样台。内置全部合成试织数据：批次 `A`、`B`，样号 `1..12`；默认进入 **A 批 · 1 号 · 正面**。补织描线页签的布面为按批次与正反面合成的织纹，无需额外数据。签认 / 草稿数据保存在浏览器本地，可在开发者工具中清除 `weave-marks`、`weave-proof:session:v1`、`weave-repair-drafts:v1`、`weave-repair-signed:v1`、`weave-repair:session:v1` 后回到初始状态。

## 本题验证方式

### 一、两轮校样验收

仓库自带 Playwright 验收脚本，按题目规定的条件自动执行两轮：800×680 视口、空缓存（每轮全新 BrowserContext + `Network.clearBrowserCache`）、CPU 4 倍降速、下载 4 MiB/s、往返延迟 100 ms。

```bash
npm ci                      # 已包含 playwright@1.65.1（浏览器使用本机已缓存的 Chromium 1255）
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci   # 若浏览器已预装缓存，可跳过浏览器下载
npm run acceptance
# 产物：
#   reports/acceptance.json   完整结构化结果（时序/字节/像素/指标/全部检查明细）
#   reports/acceptance.md     可读报告
#   reports/round1-*.png、reports/round2-*.png、reports/round2-race-b1.png 截图
```

脚本自动发现 `/home/node/.cache/ms-playwright/chromium_headless_shell-1255/...` 的 headless shell，也可用环境变量 `WEAVE_CHROME_EXE=/path/to/chrome` 指定浏览器；可用 `PORT=xxxx npm run acceptance` 改端口。硬指标失败时脚本以非零码退出。

### 二、补织描线验收

同一套限速条件（800×680、空缓存、4× CPU、4 MiB/s、100 ms RTT）下自动执行：

```bash
npm run acceptance:repair     # 或 npm run acceptance:all 依次跑两套
# 产物：
#   reports/repair-acceptance.json / reports/repair-acceptance.md
#   reports/repair-1-draft-front.png、repair-2-draft-back.png、repair-3-review.png、repair-4-final.png
```

脚本在补织页签内用 **40 次、每次约 25 ms 间隔**的指针移动分别执行 4 类拖划（窄带短折返、斜穿布面长笔划、同一小块反复描线、横跨多个相隔区域），并逐项核对：

- 有新增有效点的拖划区间内，笔迹刷新间隔 **第 95 百分位 ≤ 150 ms**；抬手后 **≤ 300 ms** 内完整有效笔迹可见；
- 跨段拖划的最后落点 `warp < 480`（停在甲工段可补织格）；
- 翻面后同一物理格仍高亮、整幅画布与独立复算逐像素一致；切 B 批草稿独立、切回 A 批草稿原样保留；
- 撤销按整次拖划回退（恢复格数 = 该笔独有格，重叠格保持覆盖）；签认格数 = 画面实际补织格；刷新重开与“已签记录”重开均可找回；
- 笔迹下织纹可读（高亮 = 织纹叠加半透明暖黄，逐像素核对）。

人工核对补织工作台：打开 `补织描线` 页签 → 在左侧甲工段拖动描线 → 向右拖过竖线确认笔迹停在 480 格内 → 点“翻面”看笔迹换到右侧同一经纬格 → 切 B 批描一笔再切回 A 批确认各自草稿保留 → “撤销整笔”回退最后一笔 → “按 A 批签认”后在“已签记录”点该条重开查看。刷新页面确认批次、布面、草稿与签认记录均恢复。

也可以按以下人工步骤核对校样台：

1. **第一轮**：打开页面（默认 A-1 正面），确认 2 秒内画面可点；DevTools Network 中织样资料只有 `weave/A-1.bin`（300 KiB，≤ 340 KiB）；点一个格位，`#cursor` 显示记录坐标；不翻面、不签认，关闭页面。
2. **第二轮**：重新打开（冷）A-1，连续点 12 次“翻面”（六次正反往返），每次画面即时切换且坐标规则正确；在反面点选并确认坐标已按左右镜像还原；点“签认补织”；刷新/重开页面确认恢复 A 批 1 号、正面与签认位置；切到 B 批 1 号确认画面为 B 的纹样且旧 A 图不收点；快速来回切批次确认最终稳定在所选批次。

### 最近一次实际执行结果（2026-12-11，本容器内 headless Chromium 1255 + 上述限速，经 `npm run acceptance` 复跑）

结果 **42/42 项检查全部通过（退出码 0）**，完整明细以仓库内 `reports/acceptance.md` / `reports/acceptance.json` 为准（每次运行都会重新生成）。该次关键实测：

- 第一轮 A-1 正面：首次正确画面可点 **692 ms**（Node 墙钟含导航；页面时钟 301 ms，限值 2000 ms）；织样资料 **307,200 B = 300.00 KiB**（限值 340 KiB），仅请求 `A-1.bin`；与 bin 复算逐像素比对 **0 不一致**；正面点 (123,234) 坐标映射正确。
- 第二轮 A-1 冷开首帧 **632 ms**；12 次翻面端到端观测 **63–201 ms**（最大 201 ms，限值 400 ms；首轮翻面包含 Playwright 点击开销，为最大值），页面内整帧绘制 **3.2–8.3 ms**（4× CPU 降速下），每次重处理 **307,200 格**，12 次校验和全部与独立复算一致；反面点击屏幕列 539/行 200 正确还原物理坐标 `warp=100, weft=200`。
- 签认 `A/1/front (320,240)` 写入 `weave-marks`；刷新后与关页新开页面后均恢复 A-1 正面、`(320,240)` 光标与历史条目。
- 切 B-1：**383 ms** 可点（限值 2000 ms），B-1 逐像素 0 不一致，点 (400,120) 归属 B；快速 A→B 连切最终稳定 B-1。
- 冷缓存竞态：切 B 后 **95 ms**（B 请求受 100 ms RTT + 4 MiB/s 限速在途）立即点击画布中心，点击被遮罩/帧身份闸拦截，光标保持“请点补织格”、无新增签认；B 帧随后正确呈现，之后点击映射正确。
- 全程无未捕获页面错误或 `console.error`。

> 时序随机器负载波动（同条件多次复跑首轮 690–842 ms、翻面最大 200–334 ms），但所有硬性阈值均有充足余量。

题目要求记录的三项容量/处理量（同时由页面 `window.__WEAVE_PROOF__` 与报告给出）：

| 指标 | 数值 |
| --- | --- |
| 首次可点前准备的纹样格数 | **307,200**（640×480 整帧一次准备） |
| 翻面时重新处理的格数 | **307,200 格/次**（本轮 12 次翻面合计 3,686,400 格） |
| 浏览器同时保留的已绘像素数 | **307,200**（仅 `#weave` 一块 640×480 图案画布；格位标记为 DOM 覆盖层，不另占画布像素） |

> 时序数字随机器负载与浏览器版本会有波动；以 `reports/acceptance.md` / `reports/acceptance.json` 中最近一次运行为准，脚本可随时重跑复现。

### 最近一次补织描线验收结果（2026-12-11，同一限速条件，经 `npm run acceptance:repair` 执行）

结果 **35/35 项检查全部通过（退出码 0）**，完整明细见 `reports/repair-acceptance.md` / `reports/repair-acceptance.json`。关键实测：

| 笔划 | 有效格 | 改画（新增）格 | 刷新间隔 P95 / 最大 (ms) | 抬手等待 (ms) |
| --- | --- | --- | --- | --- |
| 窄带短折返（40 次移动） | 783 | 783 | 51.3 / 59.3 | 0.4 |
| 斜穿布面长笔划（40 次移动） | 431 | 426 | 51.3 / 52.1 | 0 |
| 跨段拖划（甲→乙） | 50 | 50 | 51.9 / 51.9 | 0 |
| B 批窄带描线（反面） | 627 | 627 | 51.1 / 52.1 | 0.1 |
| 同一小块反复描线（40 次移动） | 39 | 39 | 51.9 / 53.0 | 0.8 |
| 横跨多个相隔区域（40 次移动） | 482 | 465 | 51.9 / 52.0 | 0 |

- 全部笔划刷新间隔 P95 **≤ 51.9 ms**（限值 150 ms），抬手等待 **≤ 0.8 ms**（限值 300 ms）。
- 跨段拖划最后一格 `warp=479`，无越界格；翻面后整幅画布与独立复算逐像素一致（正/反两面均核对）。
- 撤销整笔：A 批 50 格笔恢复 50 格；重叠 345 格笔恢复 0 格、仍覆盖 345 格；482 格多区域笔恢复 465 格、仍覆盖 17 格——均与该笔独有格一致，耗时 ≤ 1.3 ms。
- 签认 A/B 两批后，刷新与“已签记录”重开均恢复批次/布面/格数（A 1209 格、B 627 格），画面与签认格一致。
- 布面 1200×800 = **960,000 格**；单块画布同时保留已绘像素 **960,000**，额外保留 **0**；拖划只按新增格脏矩形增量提交。

## 目录结构

```
.
├── Dockerfile                  # 多阶段构建 + nginx 托管
├── docker-compose.yml          # 一键启动（127.0.0.1:8765）
├── docker/nginx.conf           # 静态托管/缓存/压缩配置
├── index.html
├── package.json                # React 19 / Vite 6 / TS / Playwright(验收)
├── package-lock.json           # 可复现依赖锁定
├── tsconfig.json
├── vite.config.ts              # base: './'
├── public/weave/               # 24 张单样 bin：A-1..12、B-1..12（各 300 KiB）
├── src/
│   ├── main.tsx
│   ├── App.tsx                 # 状态机：加载代次/帧身份/签认/会话恢复
│   ├── styles.css
│   ├── components/             # Toolbar / WeaveStage / HistoryList / PerfPanel / DeskTabs
│   ├── weave/                 # types / palette(LUT) / geometry(镜像换算)
│   │                           # data(单样加载+缓存) / render(ImageData 快绘)
│   │                           # storage(localStorage) / metrics(验收指标)
│   └── repair/                # 补织描线工作台
│                               # types(1200×800/甲工段) / geometry(屏幕↔物理/Bresenham)
│                               # texture(织纹 LUT) / render(整幅+脏矩形增量) / storage
│                               # metrics(window.__WEAVE_REPAIR__) / debug / RepairDesk.tsx
├── scripts/
│   ├── serve-dist.mjs          # 零依赖静态服务器（npm run serve:dist）
│   ├── acceptance.mjs          # 两轮 Playwright 验收 + 报告生成（npm run acceptance）
│   └── repair-acceptance.mjs   # 补织描线验收（npm run acceptance:repair）
└── reports/                    # 验收报告 JSON/MD 与截图（实际执行产物）
```

## 浏览器内调试入口

页面加载后可在控制台使用：

```js
window.__WEAVE_PROOF__.getState()        // 当前批次/样号/布面/画面键/可点状态/计数
window.__WEAVE_PROOF__.flips             // 每次翻面的格数与绘制耗时
window.__WEAVE_PROOF__.paints           // 每帧绘制记录（initial/switch/flip）
window.__WEAVE_PROOF__.loads             // 加载请求与 commit/stale/abort 结果
window.__WEAVE_PROOF__.signs            // 签认记录

window.__WEAVE_REPAIR__.getState()       // 补织：每笔刷新 P95/抬手等待/改画格数、撤销、签认
window.__WEAVE_REPAIR_DEBUG__.snapshot() // 补织：当前批次/布面/视图与当前格
window.__WEAVE_REPAIR_DEBUG__.pixelAt(cell) // 画布某物理格当前像素
```

自动化脚本以 `#weave` 的 `dataset.paint`（补织为 `#cloth` 的 `dataset.paint`）作为“正确画面已完整上屏”的判据；该属性只在整帧 `putImageData` 之后写入。
