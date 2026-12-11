import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RepairPainter } from '../repair/render';
import { repairMetrics, strokeUnion } from '../repair/metrics';
import { pixelsToBase64, setRepairDebug } from '../repair/debug';
import {
  createRepairId,
  loadDrafts,
  loadRepairSession,
  loadSigned,
  persistDrafts,
  persistRepairSession,
  persistSigned,
} from '../repair/storage';
import { textureCount } from '../repair/texture';
import {
  CLOTH_HEIGHT,
  CLOTH_WIDTH,
  REPAIR_BATCHES,
  cellIndex,
  clothFaceLabel,
  inActiveRegion,
  isRepairBatch,
} from '../repair/types';
import type { ClothFace, RepairBatch, RepairSession, SignedRepair, Stroke } from '../repair/types';
import {
  pointerToScreen,
  screenToPhysical,
  segmentCells,
  type GridPoint,
} from '../repair/geometry';

interface ActiveStroke {
  id: string;
  batch: RepairBatch;
  face: ClothFace;
  cells: Set<number>;
  newCellList: number[];
  last: GridPoint;
  startedAt: number;
  newCells: number;
  paintEvents: number;
  refreshIntervalsMs: number[];
  paintLatenciesMs: number[];
  lastPaintAt: number;
}

type View = 'draft' | 'review';

function initialSession(): RepairSession | null {
  return loadRepairSession();
}

function unionOf(strokes: readonly Stroke[]): number[] {
  return strokeUnion(strokes);
}

function formatSignedTime(value: number): string {
  if (!value) return '';
  const date = new Date(value);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function RepairDesk() {
  const [session] = useState(initialSession);
  const [batch, setBatch] = useState<RepairBatch>(() =>
    session && isRepairBatch(session.batch) ? session.batch : 'A',
  );
  const [face, setFace] = useState<ClothFace>(session?.face ?? 'front');
  const [drafts, setDrafts] = useState<Record<RepairBatch, Stroke[]>>(loadDrafts);
  const [signed, setSigned] = useState<SignedRepair[]>(loadSigned);
  const [view, setView] = useState<View>(() =>
    session?.view === 'review' ? 'review' : 'draft',
  );
  const [reviewId, setReviewId] = useState<string | null>(() => {
    if (session?.view !== 'review' || !session.reviewId) return null;
    return loadSigned().some((entry) => entry.id === session.reviewId) ? session.reviewId : null;
  });
  const [message, setMessage] = useState(
    session ? '已恢复上次补织位置（批次 / 布面）' : '在甲工段（左侧 480×400）拖动指针即可描线',
  );
  const [ready, setReady] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const painterRef = useRef<RepairPainter | null>(null);
  const activeRef = useRef<ActiveStroke | null>(null);
  const cursorRef = useRef<HTMLOutputElement | null>(null);
  const lastIdentityRef = useRef<string | null>(null);
  /** 当前画面上实际点亮的补织格（所有已提交笔迹 + 进行中笔划的并集）。 */
  const litRef = useRef<Set<number>>(new Set());
  const highlightCountRef = useRef(0);

  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const signedRef = useRef(signed);
  signedRef.current = signed;
  const viewRef = useRef(view);
  viewRef.current = view;
  const reviewIdRef = useRef(reviewId);
  reviewIdRef.current = reviewId;

  const reviewRecord = signed.find((entry) => entry.id === reviewId) ?? null;
  const draftStrokes = drafts[batch];
  const draftCells = unionOf(draftStrokes);
  const reviewCells = reviewRecord ? reviewRecord.cells : [];

  // 建立绘制器（只创建一次，画布像素由它直接控制，不走 React 渲染）。
  useLayoutEffect(() => {
    if (!canvasRef.current) return;
    painterRef.current = new RepairPainter(canvasRef.current);
    setReady(true);
    return () => {
      painterRef.current = null;
    };
  }, []);

  // 批次 / 布面 / 视图切换：整幅重绘当前应有的纹样 + 笔迹。
  //
  // 只有“批次 / 布面 / 视图 / 查看对象”变化才整幅重绘；草稿或签认列表
  // 变化（拖划提交、撤销）已由指针/撤销处理直接增删了画布像素，绝不整幅
  // 重画，否则会把拖划的增量代价放大成一整幅的代价。
  useLayoutEffect(() => {
    if (!ready) return;
    const painter = painterRef.current;
    if (!painter) return;
    const review = view === 'review' ? signedRef.current.find((entry) => entry.id === reviewId) : null;
    const cells = review ? review.cells : unionOf(draftsRef.current[batch]);
    painter.setCloth(batch, face);

    const identity = `${batch}:${face}:${view}:${reviewId ?? ''}`;
    const previous = lastIdentityRef.current;
    let reason: 'initial' | 'batch' | 'flip' | 'review' | 'exit-review' = 'initial';
    if (previous !== null) {
      const previousParts = previous.split(':');
      const previousInReview = previousParts[2] === 'review';
      if (!previousInReview && view === 'review') reason = 'review';
      else if (previousInReview && view === 'draft') reason = 'exit-review';
      else if (previousParts[0] === batch && previousParts[1] !== face) reason = 'flip';
      else reason = 'batch';
    }
    lastIdentityRef.current = identity;

    const result = painter.paintFull(cells);
    highlightCountRef.current = result.highlightCells;
    litRef.current = new Set(cells);
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.dataset.paint = `${batch}:${face === 'back' ? '反' : '正'}:${view}`;
      canvas.dataset.face = face;
      canvas.dataset.batch = batch;
      canvas.dataset.highlight = String(result.highlightCells);
    }
    repairMetrics.recordPaint({
      reason,
      batch,
      face,
      textureCells: result.textureCells,
      highlightCells: result.highlightCells,
      repaintedCells: result.repaintedCells,
      paintMs: Number(result.paintMs.toFixed(2)),
      at: performance.now(),
    });
  }, [ready, batch, face, view, reviewId]);

  // 持久化：各批草稿、签认记录、最近会话。
  useEffect(() => {
    persistDrafts(drafts);
  }, [drafts]);

  useEffect(() => {
    persistSigned(signed);
  }, [signed]);

  useEffect(() => {
    const safeReviewId =
      view === 'review' && reviewId && signed.some((entry) => entry.id === reviewId)
        ? reviewId
        : null;
    persistRepairSession({ batch, face, view, reviewId: safeReviewId, savedAt: Date.now() });
  }, [batch, face, view, reviewId, signed]);

  // 指标单例的界面快照。
  useLayoutEffect(() => {
    repairMetrics.updateLive({
      batch,
      face,
      view,
      reviewId,
      draftCount: { A: drafts.A.length, B: drafts.B.length },
      currentCells: draftCells,
      reviewCells,
      signed,
      message,
    });
  });

  // 验收 / 调试接口：只读快照 + 画布像素。
  useEffect(() => {
    setRepairDebug({
      snapshot: () => {
        return {
          batch,
          face,
          view,
          reviewId,
          cells: view === 'review' ? reviewCells : draftCells,
          drafts: draftsRef.current,
          signed: signedRef.current,
          highlightCells: highlightCountRef.current,
        };
      },
      pixelAt: (cell) => {
        const painter = painterRef.current;
        if (!painter) return { r: 0, g: 0, b: 0 };
        return painter.sampleCell(cell);
      },
      pixelsBase64: () => {
        const painter = painterRef.current;
        if (!painter) return '';
        return pixelsToBase64(painter.pixelData);
      },
    });
    return () => setRepairDebug(null);
  });

  function cellFromEvent(event: { clientX: number; clientY: number }): GridPoint | null {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return pointerToScreen(event.clientX, event.clientY, rect);
  }

  function paintIncrement(active: ActiveStroke, touched: number[], eventTime: number): void {
    const painter = painterRef.current;
    if (!painter || touched.length === 0) return;
    const added: number[] = [];
    for (const cell of touched) {
      if (litRef.current.has(cell)) continue;
      litRef.current.add(cell);
      added.push(cell);
    }
    const paintedAtStart = performance.now();
    if (added.length > 0) painter.paintCells(added);
    const paintedAt = performance.now();
    if (added.length > 0) {
      // 刷新间隔只在“有新增有效点”的区间内统计。
      if (active.lastPaintAt > 0) {
        active.refreshIntervalsMs.push(paintedAtStart - active.lastPaintAt);
      }
      active.lastPaintAt = paintedAtStart;
      active.paintEvents += 1;
      active.newCells += added.length;
      active.newCellList.push(...added);
      active.paintLatenciesMs.push(Math.max(0, paintedAt - eventTime));
    }
    highlightCountRef.current = litRef.current.size;
    const canvas = canvasRef.current;
    if (canvas) canvas.dataset.highlight = String(litRef.current.size);
  }

  /** 从 active.last 到 (x,y) 补全连续笔迹，只收甲工段内的格。 */
  function extendStroke(active: ActiveStroke, x: number, y: number, eventTime: number): void {
    const segment = segmentCells(active.last.x, active.last.y, x, y);
    const touched: number[] = [];
    for (const point of segment) {
      const { warp, weft } = screenToPhysical(point.x, point.y, active.face);
      if (!inActiveRegion(warp, weft)) continue;
      const cell = cellIndex(warp, weft);
      if (!active.cells.has(cell)) active.cells.add(cell);
      touched.push(cell);
    }
    active.last = { x, y };
    paintIncrement(active, touched, eventTime);
  }

  function handlePointerDown(event: React.PointerEvent<HTMLCanvasElement>): void {
    if (viewRef.current === 'review') {
      setMessage('正在查看已签补织格，请先“返回草稿”再描线');
      return;
    }
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const point = cellFromEvent(event);
    if (!point) return;
    const { warp, weft } = screenToPhysical(point.x, point.y, face);
    if (!inActiveRegion(warp, weft)) {
      setMessage('本轮只开放甲工段（左侧 480×400）：请从可补织格落笔');
      return;
    }
    if (activeRef.current) return;

    const canvas = event.currentTarget;
    canvas.setPointerCapture(event.pointerId);
    const now = performance.now();
    const active: ActiveStroke = {
      id: createRepairId('stroke'),
      batch,
      face,
      cells: new Set<number>([cellIndex(warp, weft)]),
      newCellList: [],
      last: point,
      startedAt: now,
      newCells: 0,
      paintEvents: 0,
      refreshIntervalsMs: [],
      paintLatenciesMs: [],
      lastPaintAt: 0,
    };
    activeRef.current = active;
    // 落笔的那一格也计入“本次新点亮”。
    active.newCellList.push(cellIndex(warp, weft));
    paintIncrement(active, [...active.cells], event.timeStamp);
    event.preventDefault();
    setMessage('');
  }

  function handlePointerMove(event: React.PointerEvent<HTMLCanvasElement>): void {
    const active = activeRef.current;
    const point = cellFromEvent(event);
    if (point && cursorRef.current) {
      const { warp, weft } = screenToPhysical(point.x, point.y, face);
      cursorRef.current.textContent = `经纱 ${warp} · 纬纱 ${weft}`;
      cursorRef.current.dataset.warp = String(warp);
      cursorRef.current.dataset.weft = String(weft);
    }
    if (!active) return;

    const native = event.nativeEvent as PointerEvent;
    const samples =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [];
    const list = samples.length > 0 ? samples : [native];
    for (const sample of list) {
      const samplePoint = cellFromEvent(sample);
      if (!samplePoint) continue;
      extendStroke(active, samplePoint.x, samplePoint.y, sample.timeStamp);
    }
    event.preventDefault();
  }

  function finishStroke(event: React.PointerEvent<HTMLCanvasElement>): void {
    const active = activeRef.current;
    if (!active) return;
    const upAt = performance.now();
    const point = cellFromEvent(event);
    if (point) extendStroke(active, point.x, point.y, event.timeStamp);
    activeRef.current = null;

    // 抬手（事件到达）到本笔完整落屏：extendStroke 的最后一帧已提交。
    const settleMs = performance.now() - upAt;
    const canvas = canvasRef.current;
    if (canvas && canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }

    const stroke: Stroke = {
      id: active.id,
      batch: active.batch,
      cells: [...active.cells].sort((a, b) => a - b),
      createdAt: active.startedAt,
      completedAt: performance.now(),
      face: active.face,
    };

    repairMetrics.recordDrag({
      id: active.id,
      batch: active.batch,
      face: active.face,
      committed: stroke.cells.length > 0,
      cells: stroke.cells,
      strokeCells: stroke.cells.length,
      newCells: active.newCells,
      newCellList: [...active.newCellList],
      paintEvents: active.paintEvents,
      refreshIntervalsMs: active.refreshIntervalsMs,
      paintLatenciesMs: active.paintLatenciesMs,
      startedAt: active.startedAt,
      completedAt: stroke.completedAt,
      pointerUpSettleMs: Number(settleMs.toFixed(2)),
      repaintedCells: active.newCells,
      extraRetainedPixels: 0,
    });

    if (stroke.cells.length > 0) {
      setDrafts((previous) => ({
        ...previous,
        [stroke.batch]: [...previous[stroke.batch], stroke],
      }));
      setMessage(
        `整笔 ${stroke.cells.length} 格（新点亮 ${active.newCells} 格）· 抬手即完整显示，等待 ${settleMs.toFixed(0)} ms`,
      );
    }
  }

  function handleUndo(): void {
    if (view === 'review') {
      setMessage('查看已签记录时不能撤销，请先“返回草稿”');
      return;
    }
    const strokes = draftsRef.current[batch];
    if (strokes.length === 0) {
      setMessage('本批还没有可撤销的拖划');
      return;
    }
    const painter = painterRef.current;
    const removed = strokes[strokes.length - 1];
    const remaining = strokes.slice(0, -1);
    const remainingSet = new Set(unionOf(remaining));
    const startedAt = performance.now();
    const result = painter
      ? painter.restoreCells(removed.cells, (cell) => remainingSet.has(cell))
      : { restoredCellList: [...removed.cells], stillCoveredCells: 0, paintMs: 0 };
    const restoreMs = performance.now() - startedAt;
    for (const cell of result.restoredCellList) litRef.current.delete(cell);
    highlightCountRef.current = litRef.current.size;
    const canvas = canvasRef.current;
    if (canvas) canvas.dataset.highlight = String(highlightCountRef.current);

    setDrafts((previous) => ({ ...previous, [batch]: remaining }));
    setMessage(
      `已撤销整笔：恢复 ${result.restoredCellList.length} 格织纹` +
        (result.stillCoveredCells > 0 ? `，${result.stillCoveredCells} 格仍被更早笔迹覆盖` : ''),
    );
    repairMetrics.recordUndo({
      id: removed.id,
      batch,
      face,
      cells: [...removed.cells],
      strokeCells: removed.cells.length,
      repaintedCells: result.restoredCellList.length,
      restoredCellList: result.restoredCellList,
      stillCoveredCells: result.stillCoveredCells,
      restoreMs: Number(restoreMs.toFixed(2)),
      extraRetainedPixels: 0,
      at: performance.now(),
    });
  }

  function handleSignBatch(): void {
    if (view === 'review') {
      setMessage('查看已签记录时不能再签认，请先“返回草稿”');
      return;
    }
    if (activeRef.current) {
      setMessage('请先抬手结束当前拖划，再签认');
      return;
    }
    const strokes = draftsRef.current[batch];
    const cells = unionOf(strokes);
    if (cells.length === 0) {
      setMessage(`本批还没有补织描线，无法签认`);
      return;
    }
    const record: SignedRepair = {
      id: createRepairId('signed'),
      batch,
      face,
      cells,
      strokes: strokes.map((stroke) => ({ ...stroke, cells: [...stroke.cells] })),
      signedAt: Date.now(),
    };
    setSigned((previous) => [...previous, record]);
    setView('review');
    setReviewId(record.id);
    setMessage(
      `已按 ${batch} 批签认 ${cells.length} 格（${clothFaceLabel(face)}）：可随时重开查看当时的补织格`,
    );
    repairMetrics.recordSign({
      id: record.id,
      batch,
      face,
      cells: cells.length,
      at: performance.now(),
    });
  }

  function handleOpenSigned(record: SignedRepair): void {
    setView('review');
    setReviewId(record.id);
    setBatch(record.batch);
    setFace(record.face);
    setMessage(
      `查看 ${record.batch} 批签认记录：${record.cells.length} 格（${clothFaceLabel(record.face)}）`,
    );
  }

  function handleExitReview(): void {
    setView('draft');
    setReviewId(null);
    setMessage(`已返回 ${batch} 批草稿`);
  }

  function handleFlip(): void {
    setFace((current) => (current === 'front' ? 'back' : 'front'));
    setMessage(`已翻面：笔迹随布面左右换位，经纬位置不变`);
  }

  function handleBatchChange(next: RepairBatch): void {
    if (next === batch) return;
    if (view === 'review') {
      setView('draft');
      setReviewId(null);
    }
    setBatch(next);
    setMessage(`${next} 批草稿已载入（各批草稿分别保留）`);
  }

  const signedForBatch = signed.filter((entry) => entry.batch === batch);

  return (
    <div className="repair" id="repair-desk">
      <div className="repair-toolbar" role="group" aria-label="补织操作">
        <label className="field" htmlFor="repair-batch">
          <span className="field-label">批次</span>
          <select
            id="repair-batch"
            value={batch}
            onChange={(event) => handleBatchChange(event.target.value as RepairBatch)}
            aria-label="选择补织批次（各批草稿独立保存）"
          >
            {REPAIR_BATCHES.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <button id="repair-flip" type="button" className="btn btn-secondary" onClick={handleFlip}>
          翻面<span className="flip-hint">（{face === 'front' ? '现正面' : '现反面'}）</span>
        </button>
        <button
          id="undo-stroke"
          type="button"
          className="btn btn-secondary"
          onClick={handleUndo}
          disabled={view === 'review' || draftStrokes.length === 0}
          title="按整次拖划回退，只恢复该笔独有的格"
        >
          撤销整笔
        </button>
        <button
          id="sign-batch"
          type="button"
          className="btn btn-primary"
          onClick={handleSignBatch}
          disabled={view === 'review' || draftCells.length === 0}
          title="把本批当前全部补织格签认为一条记录"
        >
          按 {batch} 批签认
        </button>
        {view === 'review' && (
          <button id="exit-review" type="button" className="btn btn-secondary" onClick={handleExitReview}>
            返回草稿
          </button>
        )}
      </div>

      <div className="repair-status">
        <p id="repair-label" data-batch={batch} data-face={face} data-view={view}>
          {batch} 批 · {clothFaceLabel(face)} · {view === 'review' ? '查看已签' : '草稿'}
        </p>
        <output id="repair-cursor" ref={cursorRef} data-warp="" data-weft="">
          经纱 — · 纬纱 —
        </output>
        <output id="repair-count" data-count={view === 'review' ? reviewCells.length : draftCells.length}>
          {view === 'review' ? `签认格 ${reviewCells.length}` : `本批补织格 ${draftCells.length}`}
        </output>
        <output id="repair-message" role="status">
          {message}
        </output>
      </div>

      <div className="repair-layout">
        <div className="repair-stage" data-face={face} data-view={view}>
          <canvas
            id="cloth"
            ref={canvasRef}
            width={CLOTH_WIDTH}
            height={CLOTH_HEIGHT}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            role="img"
            aria-label={`1200×800 补织布面（${face === 'back' ? '反面，左右镜像' : '正面'}），仅左侧甲工段可补织`}
          />
          <span className="repair-region" data-region="active" aria-hidden="true">
            <span className="repair-region-tag">甲工段</span>
          </span>
        </div>

        <aside className="repair-panel">
          <h2>批次草稿</h2>
          <ul className="draft-list">
            {REPAIR_BATCHES.map((id) => (
              <li key={id} data-draft-batch={id}>
                <span>{id} 批</span>
                <span>
                  {drafts[id].length} 笔 / {unionOf(drafts[id]).length} 格
                </span>
              </li>
            ))}
          </ul>

          <h2>
            已签记录<span className="history-count">{signed.length}</span>
          </h2>
          {signed.length === 0 ? (
            <p className="history-empty">尚无签认：描线后点“按批次签认”。</p>
          ) : (
            <ol id="signed-list">
              {signed
                .slice()
                .reverse()
                .map((record) => (
                  <li
                    key={record.id}
                    className={record.id === reviewId ? 'signed-item-active' : undefined}
                  >
                    <button
                      type="button"
                      data-signed-id={record.id}
                      data-signed-batch={record.batch}
                      onClick={() => handleOpenSigned(record)}
                      title={`重开查看 ${record.batch} 批签认的 ${record.cells.length} 格`}
                    >
                      <span>
                        {record.batch} 批 · {record.cells.length} 格
                      </span>
                      <span className="face-badge">
                        {clothFaceLabel(record.face)} · {formatSignedTime(record.signedAt)}
                      </span>
                    </button>
                  </li>
                ))}
            </ol>
          )}
          {signedForBatch.length > 0 && (
            <p className="history-empty">当前批次已有 {signedForBatch.length} 条签认记录。</p>
          )}
        </aside>
      </div>

      <details className="perf-panel" id="repair-perf">
        <summary>补织描线性能记录</summary>
        <dl className="perf-grid">
          <div>
            <dt>最近拖划刷新间隔 P95（ms）</dt>
            <dd data-perf="drag-p95">
              {repairMetrics.drags.length
                ? repairMetrics.drags[repairMetrics.drags.length - 1].refreshP95Ms
                : '—'}
            </dd>
          </div>
          <div>
            <dt>最近拖划抬手等待（ms）</dt>
            <dd data-perf="drag-settle">
              {repairMetrics.drags.length
                ? repairMetrics.drags[repairMetrics.drags.length - 1].pointerUpSettleMs
                : '—'}
            </dd>
          </div>
          <div>
            <dt>最近拖划改画格数（新增）</dt>
            <dd data-perf="drag-cells">
              {repairMetrics.drags.length
                ? repairMetrics.drags[repairMetrics.drags.length - 1].repaintedCells
                : '—'}
            </dd>
          </div>
          <div>
            <dt>最近撤销恢复格数</dt>
            <dd data-perf="undo-cells">
              {repairMetrics.undos.length
                ? repairMetrics.undos[repairMetrics.undos.length - 1].repaintedCells
                : '—'}
            </dd>
          </div>
          <div>
            <dt>同时保留已绘像素数</dt>
            <dd data-perf="retained-pixels">{repairMetrics.retainedPaintedPixels}</dd>
          </div>
          <div>
            <dt>额外保留已绘像素数</dt>
            <dd data-perf="extra-pixels">{repairMetrics.extraRetainedPixels}</dd>
          </div>
        </dl>
      </details>

      <p className="repair-note">
        物理格按 1200×800 记录（左上角为原点、经纱向右）；左侧 480×400 甲工段本轮可补织，拖划越过交界会停在可补织格。
        翻面仅左右换位，撤销按整次拖划回退；各批草稿与签认记录保存在本机浏览器。
      </p>
      <p className="repair-note" data-texture-batches={textureCount()}>
        织纹按批次与正反面独立合成，笔迹为半透明暖黄叠加，仍可读出纱线色。
      </p>
    </div>
  );
}
