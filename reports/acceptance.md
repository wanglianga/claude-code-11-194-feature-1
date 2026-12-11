# 校样台两轮验收报告

生成时间：2026-12-11T17:35:23.361Z

## 验收条件（与题目一致）

| 项 | 值 |
| --- | --- |
| 视口 | 800×680（deviceScaleFactor=1） |
| 缓存 | 空缓存：每轮全新 BrowserContext，并执行 Network.clearBrowserCache |
| CPU 降速 | 4×（Emulation.setCPUThrottlingRate） |
| 下载限速 | 4 MiB/s = 4194304 B/s（Network.emulateNetworkConditions） |
| 往返延迟 | 100 ms |
| 浏览器 | /home/node/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell |

## 题目要求记录的三项处理量

| 指标 | 实测值 |
| --- | --- |
| 首次可点前准备的纹样格数 | **307200**（整张 640×480 = 307 200 格，首帧一次性 prepare） |
| 翻面时重新处理的格数 | **307200 格/次**（每次翻面重建整帧 ImageData；本轮 12 次翻面共 3,686,400 格） |
| 浏览器同时保留的已绘像素数 | **307200**（单块 640×480 图案画布；标记为 DOM 层） |

## 第一轮：A 批第 1 张 · 只看正面

- 首次正确画面可点用时（Node 墙钟，含导航）：**692 ms**（限值 2000 ms）；页面时钟 301 ms。
- 实际收到织样资料：**307200 B = 300.00 KiB**（限值 340 KiB = 348160 B）；请求：/weave/A-1.bin。
- 逐像素核对 A-1 正面 vs bin 复算：不一致像素 **0**。
- 正面物理选点：点击网格 (123,234) → `#cursor` = 经纱 123 · 纬纱 234（front）。

## 第二轮：A-1 冷开 · 六次往返 · 签认 · 切 B

- 冷开首帧可点：632 ms。

| 翻面 # | 方向 | 端到端观测 ms | 绘制 ms（页面） | 重处理格数 | 校验和 |
| --- | --- | --- | --- | --- | --- |
| 1 | front→back | 201 | 8.3 | 307200 | OK |
| 2 | back→front | 77 | 3.7 | 307200 | OK |
| 3 | front→back | 75 | 6.3 | 307200 | OK |
| 4 | back→front | 75 | 3.2 | 307200 | OK |
| 5 | front→back | 64 | 4.6 | 307200 | OK |
| 6 | back→front | 67 | 3.7 | 307200 | OK |
| 7 | front→back | 63 | 4.6 | 307200 | OK |
| 8 | back→front | 73 | 5.2 | 307200 | OK |
| 9 | front→back | 81 | 4.4 | 307200 | OK |
| 10 | back→front | 74 | 4 | 307200 | OK |
| 11 | front→back | 78 | 4.2 | 307200 | OK |
| 12 | back→front | 64 | 3.9 | 307200 | OK |

- 最大翻面端到端用时 **201 ms**（限值 400 ms）；最大页面绘制耗时 8.3 ms。
- 反面镜像选点：在反面点击屏幕列 539（物理 warp=100）、行 200 → 还原为 经纱 100 · 纬纱 200（face=back）。
- 签认记录（localStorage `weave-marks` 末条）：A 批 1 号 front · warp=320 weft=240。
- 刷新恢复：batch=A sample=1 cursor=320/240 face=front；历史 1 条。
- 关页重开（新页面）恢复：batch=A sample=1 cursorWarp=320 history=1。
- 冷缓存竞态：切 B-1 后 95 ms 即在画布中心点击（请求在途），即时光标=`请点补织格`，B 就绪后光标=`请点补织格`，签认数=0，被身份闸/遮罩拦截计数=0；B 切换用时 383 ms。
- 页面错误：无。

## 全部检查结果

| 结果 | 检查 | 明细 |
| --- | --- | --- |
| ✅ PASS | R1 首次正确画面 ≤2000ms 可点 | {"nodeMs":692,"pageMs":301.3999999994412,"pollElapsedMs":328} |
| ✅ PASS | R1 首帧准备纹样格数 = 307200 | {"cells":307200} |
| ✅ PASS | R1 A-1 正面逐像素与 bin 记录一致 | {"mismatches":0,"firstMismatchByte":-1,"actualBytes":1228800,"expectedBytes":1228800} |
| ✅ PASS | R1 正面点选物理坐标映射正确 | {"text":"经纱 123 · 纬纱 234","warp":"123","weft":"234","face":"front"} |
| ✅ PASS | R1 织样资料实际收到 ≤340 KiB | {"bytes":307200,"KiB":"300.00","limitKiB":340,"requests":["/weave/A-1.bin"]} |
| ✅ PASS | R1 只请求 A-1.bin（无 whole/group 大文件） | ["/weave/A-1.bin"] |
| ✅ PASS | R1 A-1.bin 字节数 = 307200 | {"path":"/weave/A-1.bin","status":200,"contentLength":0,"bodyBytes":307200} |
| ✅ PASS | R2 冷开 A-1 首帧可点 | {"coldOpenMs":632,"pageMs":274.09999999962747} |
| ✅ PASS | R2 A-1 初始正面纹样一致 | {"mismatches":0,"firstMismatchByte":-1,"actualBytes":1228800,"expectedBytes":1228800} |
| ✅ PASS | R2 翻面 #1 front→back ≤400ms 且画面正确 | {"elapsedMs":201,"paintMs":8.3,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 反面点击 (屏幕539,200) 还原物理坐标 warp=100 | {"text":"经纱 100 · 纬纱 200","warp":"100","weft":"200","face":"back"} |
| ✅ PASS | R2 翻面 #2 back→front ≤400ms 且画面正确 | {"elapsedMs":77,"paintMs":3.7,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #3 front→back ≤400ms 且画面正确 | {"elapsedMs":75,"paintMs":6.3,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #4 back→front ≤400ms 且画面正确 | {"elapsedMs":75,"paintMs":3.2,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #5 front→back ≤400ms 且画面正确 | {"elapsedMs":64,"paintMs":4.6,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #6 back→front ≤400ms 且画面正确 | {"elapsedMs":67,"paintMs":3.7,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #7 front→back ≤400ms 且画面正确 | {"elapsedMs":63,"paintMs":4.6,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #8 back→front ≤400ms 且画面正确 | {"elapsedMs":73,"paintMs":5.2,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #9 front→back ≤400ms 且画面正确 | {"elapsedMs":81,"paintMs":4.4,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #10 back→front ≤400ms 且画面正确 | {"elapsedMs":74,"paintMs":4,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #11 front→back ≤400ms 且画面正确 | {"elapsedMs":78,"paintMs":4.2,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 翻面 #12 back→front ≤400ms 且画面正确 | {"elapsedMs":64,"paintMs":3.9,"cells":307200,"checksumOk":true} |
| ✅ PASS | R2 十二次翻面后回到正面纹样仍一致 | {"mismatches":0,"firstMismatchByte":-1,"actualBytes":1228800,"expectedBytes":1228800} |
| ✅ PASS | R2 签认前选点坐标正确且签认按钮可用 | {"signCursor":{"text":"经纱 320 · 纬纱 240","warp":"320","weft":"240","face":"front"},"signDisabled":false} |
| ✅ PASS | R2 签认提示与 localStorage 记录正确 | {"messageText":"补织格已签认（A 批 1 号 · 正面 · 经纱 320 · 纬纱 240）","lastStored":{"batch":"A","sample":1,"warp":320,"weft":240,"face":"front","at":1797010518648,"id":"d2236c9c-c302-4ef1-9d99-c835a7f44b2e","signedAt":1797010518716},"historyCount":1} |
| ✅ PASS | R2 历史列表渲染签认条目 | {"historyCount":1} |
| ✅ PASS | R2 刷新后恢复 A 批 1 号正面 | {"reloadPaint":{"ok":true,"elapsedMs":200,"key":"A:1:正"},"restoredAfterReload":{"batch":"A","sample":"1","label":"A 批 · 1 号 · 正面","cursorWarp":"320","cursorWeft":"240","cursorFace":"front","marker":{"marker":"cursor","batch":"A","sample":"1","face":"front","warp":"320","weft":"240"},"history":1,"session":{"batch":"A","sample":1,"face":"front","cursor":{"batch":"A","sample":1,"warp":320,"weft":240,"face":"front","at":1797010518648},"savedAt":1797010519251}}} |
| ✅ PASS | R2 刷新后找回签认时布面位置 (320,240) | {"batch":"A","sample":"1","label":"A 批 · 1 号 · 正面","cursorWarp":"320","cursorWeft":"240","cursorFace":"front","marker":{"marker":"cursor","batch":"A","sample":"1","face":"front","warp":"320","weft":"240"},"history":1,"session":{"batch":"A","sample":1,"face":"front","cursor":{"batch":"A","sample":1,"warp":320,"weft":240,"face":"front","at":1797010518648},"savedAt":1797010519251}} |
| ✅ PASS | R2 刷新后签认记录仍在历史列表 | {"history":1} |
| ✅ PASS | R2 关页重开后打开原批次/样号并找回位置 | {"batch":"A","sample":"1","cursorWarp":"320","history":1} |
| ✅ PASS | R2 切 B 批同号 ≤2000ms 且画面正确 | {"switchMs":264,"ok":true,"elapsedMs":199,"paintKey":"B:1:正","metricsKey":"B:1:正","firstClickableMs":462.90000000037253,"cells":307200,"rectWidth":640,"rectHeight":480} |
| ✅ PASS | R2 B-1 正面逐像素与 bin 一致（确为 B 片布） | {"mismatches":0,"firstMismatchByte":-1,"actualBytes":1228800,"expectedBytes":1228800} |
| ✅ PASS | R2 B 批点选归属 B 片布物理坐标 | {"bCursor":{"text":"经纱 400 · 纬纱 120","warp":"400","weft":"120","face":"front"},"lastClick":{"accepted":true,"batch":"B","sample":1,"face":"front","screenX":400,"screenY":120,"warp":400,"weft":120,"at":1391}} |
| ✅ PASS | R2 快速连切后最终画面稳定为 B-1 | {"rapid":{"ok":true,"elapsedMs":12,"key":"B:1:正"},"rapidState":{"paintKey":"B:1:正","selectionKey":"B:1:正","loading":false,"lastPaint":{"reason":"switch","batch":"B","sample":1,"face":"front","cells":307200,"paintMs":4.599999999627471,"id":4,"at":1468.7000000001863}},"hashMatch":true} |
| ✅ PASS | R2 最后一次绘制身份与最终选择一致（B-1） | {"reason":"switch","batch":"B","sample":1,"face":"front","cells":307200,"paintMs":4.599999999627471,"id":4,"at":1468.7000000001863} |
| ✅ PASS | R2 page2 切回 A-1 画面正确 | {"mismatches":0,"firstMismatchByte":-1,"actualBytes":1228800,"expectedBytes":1228800} |
| ✅ PASS | R2 新画面就绪后点击正常映射 A 坐标 | {"text":"经纱 200 · 纬纱 300","warp":"200","weft":"300","face":"front"} |
| ✅ PASS | R2-cold 切 B 加载在途点击被拦截，旧 A 图不收点 | {"raceClickAtMs":95,"raceSwitchMs":383,"raceCursorImmediately":{"text":"请点补织格","warp":"","weft":"","face":""},"raceCursorAfter":{"text":"请点补织格","warp":"","weft":"","face":""},"raceMarksCount":0,"raceBlocked":0,"raceBReady":{"ok":true,"elapsedMs":240,"key":"B:1:正"}} |
| ✅ PASS | R2-cold B 批切换 ≤2000ms 且画面正确 | {"raceSwitchMs":383,"raceBReady":{"ok":true,"elapsedMs":240,"key":"B:1:正"}} |
| ✅ PASS | R2-cold B-1 逐像素纹样正确 | {"mismatches":0,"firstMismatchByte":-1,"actualBytes":1228800,"expectedBytes":1228800} |
| ✅ PASS | R2-cold B 帧就绪后点击映射 B 物理坐标 | {"text":"经纱 250 · 纬纱 350","warp":"250","weft":"350","face":"front"} |
| ✅ PASS | 全程无未捕获页面错误或 console.error | [] |

**总体结论：ALL CHECKS PASSED**（42/42）
