import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { DeskTabs } from './components/DeskTabs';
import { HistoryList } from './components/HistoryList';
import { PerfPanel } from './components/PerfPanel';
import { Toolbar } from './components/Toolbar';
import { WeaveStage } from './components/WeaveStage';
import { fetchSample } from './weave/data';
import { pickFromScreen } from './weave/geometry';
import { proofMetrics } from './weave/metrics';
import { paintWeave } from './weave/render';
import {
  createMarkId,
  loadMarks,
  loadSession,
  persistMarks,
  persistSession,
} from './weave/storage';
import { faceLabel, paintKey } from './weave/types';
import type { BatchId, Face, Pick, SignedMark } from './weave/types';

interface PaintedFrame {
  key: string;
  batch: BatchId;
  sample: number;
  face: Face;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; bytes: Uint8Array }
  | { status: 'error'; error: string };

export default function App() {
  // 关页重开：恢复上次的批次 / 样号 / 布面 / 待选点。
  const [session] = useState(() => loadSession());
  const [batch, setBatch] = useState<BatchId>(session?.batch ?? 'A');
  const [sample, setSample] = useState<number>(session?.sample ?? 1);
  const [face, setFace] = useState<Face>(session?.face ?? 'front');
  const [cursor, setCursor] = useState<Pick | null>(session?.cursor ?? null);
  const [marks, setMarks] = useState<SignedMark[]>(() => loadMarks());
  const [message, setMessage] = useState<string>(
    session ? '已恢复上次校样位置（批次 / 样号 / 布面）' : '',
  );

  const [loadState, setLoadState] = useState<LoadState>({ status: 'loading' });
  const [paintedKey, setPaintedKey] = useState<string | null>(null);
  const [lastSignedId, setLastSignedId] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** 加载代次：只有最新一次 batch/sample 请求允许提交结果。 */
  const generationRef = useRef(0);
  /** 当前画布上真正绘制完成的画面身份；收点只认它。 */
  const frameRef = useRef<PaintedFrame | null>(null);
  const selectionRef = useRef({ batch, sample, face });
  selectionRef.current = { batch, sample, face };
  const paintedBytesRef = useRef<Uint8Array | null>(null);
  const paintCountRef = useRef(0);
  const previousPaintFaceRef = useRef<Face>(face);

  const selectionKey = paintKey(batch, sample, face);
  const frameComplete = paintedKey === selectionKey && loadState.status === 'ready';
  const canSign = frameComplete && cursor !== null;

  // 持久化会话与签认记录。
  useEffect(() => {
    persistSession({ batch, sample, face, cursor, savedAt: Date.now() });
  }, [batch, sample, face, cursor]);

  useEffect(() => {
    persistMarks(marks);
  }, [marks]);

  // 加载当前批次+样号的单张织样（每文件 300 KiB）。
  useEffect(() => {
    const generation = (generationRef.current += 1);
    const controller = new AbortController();
    const loadMetric = proofMetrics.loadStart(batch, sample);

    // 切换目标后，旧画布身份立即失效，签认与收点都会被拦住，直到新帧完整绘制。
    frameRef.current = null;
    setPaintedKey(null);
    setLoadState({ status: 'loading' });

    const startedAt = performance.now();
    fetchSample(batch, sample, controller.signal)
      .then((bytes) => {
        if (generation !== generationRef.current) {
          proofMetrics.loadFinish(loadMetric.id, 'stale');
          return;
        }
        proofMetrics.loadFinish(loadMetric.id, 'commit', {
          bytes: bytes.byteLength,
          ms: performance.now() - startedAt,
        });
        setLoadState({ status: 'ready', bytes });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') {
          proofMetrics.loadFinish(loadMetric.id, 'abort');
          return;
        }
        if (generation !== generationRef.current) {
          proofMetrics.loadFinish(loadMetric.id, 'stale');
          return;
        }
        const text = error instanceof Error ? error.message : '织样资料未齐';
        proofMetrics.loadFinish(loadMetric.id, 'error');
        setLoadState({ status: 'error', error: text });
        setMessage('织样资料未齐，请重试');
      });

    return () => {
      controller.abort();
    };
  }, [batch, sample, retryToken]);

  // 绘制布局阶段同步完成整帧，保证 data-paint 在浏览器呈现前已指向正确画面。
  useLayoutEffect(() => {
    if (loadState.status !== 'ready') return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const key = paintKey(batch, sample, face);
    const isNewRecord = paintedBytesRef.current !== loadState.bytes;
    const reason: 'initial' | 'switch' | 'flip' =
      paintCountRef.current === 0 ? 'initial' : isNewRecord ? 'switch' : 'flip';

    const result = paintWeave(canvas, loadState.bytes, face);
    canvas.dataset.paint = key;
    canvas.dataset.face = face;

    paintedBytesRef.current = loadState.bytes;
    paintCountRef.current += 1;
    frameRef.current = { key, batch, sample, face };
    setPaintedKey(key);

    proofMetrics.recordPaint({
      reason,
      batch,
      sample,
      face,
      cells: result.cells,
      paintMs: result.paintMs,
    });
    if (reason === 'flip') {
      proofMetrics.recordFlip({
        from: previousPaintFaceRef.current,
        to: face,
        cells: result.cells,
        paintMs: result.paintMs,
      });
    }
    previousPaintFaceRef.current = face;

    if (reason === 'initial') {
      proofMetrics.markFirstClickable(result.cells);
    }
  }, [loadState, batch, sample, face]);

  // 把最新界面快照推给验收指标单例（每次提交后同步）。
  useLayoutEffect(() => {
    proofMetrics.updateLive({
      batch,
      sample,
      face,
      selectionKey,
      paintKey: paintedKey,
      clickable: canSign || (frameComplete && cursor === null),
      loading: loadState.status === 'loading',
      cursor,
      marksCount: marks.length,
      message,
    });
  });

  function invalidateCurrentFrame() {
    // 事件处理阶段立即令旧画面身份失效：在被动加载 effect 与遮罩提交之前，
    // 任何点击都会被 frameRef 身份闸拒绝，绝不把旧布的点记到新批次上。
    frameRef.current = null;
    setPaintedKey(null);
    setLoadState({ status: 'loading' });
  }

  function handleBatchChange(next: BatchId) {
    if (next === batch) return;
    invalidateCurrentFrame();
    setBatch(next);
    setCursor(null);
    setMessage('');
  }

  function handleSampleChange(next: number) {
    if (next === sample) return;
    invalidateCurrentFrame();
    setSample(next);
    setCursor(null);
    setMessage('');
  }

  function handleFlip() {
    setFace((current) => (current === 'front' ? 'back' : 'front'));
  }

  function handleCanvasClick(event: React.MouseEvent<HTMLCanvasElement>) {
    const frame = frameRef.current;
    const selection = selectionRef.current;

    // 只接受“当前实际已绘画面”的点击；切换中 / 旧帧一律不收点。
    if (!frame || frame.key !== paintKey(selection.batch, selection.sample, selection.face)) {
      proofMetrics.recordBlockedClick('frame-not-ready');
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      proofMetrics.recordBlockedClick('zero-rect');
      return;
    }

    // 事件坐标 -> 640×480 网格屏幕坐标（CSS 缩放也按比例换算）。
    const screenX = Math.min(
      639,
      Math.max(0, Math.floor(((event.clientX - rect.left) * 640) / rect.width)),
    );
    const screenY = Math.min(
      479,
      Math.max(0, Math.floor(((event.clientY - rect.top) * 480) / rect.height)),
    );

    // 按当前布面把屏幕坐标还原为织样记录物理坐标（反面左右换位）。
    const pick = pickFromScreen(frame.batch, frame.sample, screenX, screenY, frame.face);
    setCursor(pick);
    proofMetrics.recordClick({
      accepted: true,
      batch: pick.batch,
      sample: pick.sample,
      face: pick.face,
      screenX,
      screenY,
      warp: pick.warp,
      weft: pick.weft,
    });
  }

  function handleSign() {
    if (!cursor) return;
    const frame = frameRef.current;
    if (!frame || frame.key !== selectionKey) {
      setMessage('画面未完整显示，不能签认');
      proofMetrics.recordBlockedClick('sign-while-frame-incomplete');
      return;
    }
    const mark: SignedMark = { ...cursor, id: createMarkId(), signedAt: Date.now() };
    const next = [...marks, mark];
    setMarks(next);
    setLastSignedId(mark.id);
    setMessage(
      `补织格已签认（${mark.batch} 批 ${mark.sample} 号 · ${faceLabel(mark.face)} · 经纱 ${mark.warp} · 纬纱 ${mark.weft}）`,
    );
    proofMetrics.recordSign(mark, next.length);
  }

  function handleOpenMark(mark: SignedMark) {
    // 回到当时那片布：批次 + 样号 + 签认时的布面，并把该物理格放回待选点。
    if (mark.batch !== batch || mark.sample !== sample) {
      invalidateCurrentFrame();
    }
    setBatch(mark.batch);
    setSample(mark.sample);
    setFace(mark.face);
    setCursor({
      batch: mark.batch,
      sample: mark.sample,
      warp: mark.warp,
      weft: mark.weft,
      face: mark.face,
      at: mark.signedAt || Date.now(),
    });
    setMessage(
      `已回到 ${mark.batch} 批 ${mark.sample} 号 · ${faceLabel(mark.face)} 的签认位置（经纱 ${mark.warp} · 纬纱 ${mark.weft}）`,
    );
  }

  const visibleMarks = marks.filter((mark) => mark.batch === batch && mark.sample === sample);
  const messageText =
    message ||
    (loadState.status === 'loading'
      ? '正在载入织样…'
      : loadState.status === 'error'
        ? '织样资料未齐'
        : '');

  return (
    <div className="app">
      <header className="app-header">
        <h1>织造工坊试织校样台</h1>
        <p className="subtitle">
          A、B 为同款号的两次试织，每批 12 张 640×480 格织样；坐标以织样记录左上角 (0,0) 为准，反面已按右翻规则左右还原。
        </p>
      </header>

      <DeskTabs
        proofDesk={
          <div className="proof-desk">
            <Toolbar
              batch={batch}
              sample={sample}
              face={face}
              loading={loadState.status === 'loading'}
              canSign={canSign}
              cursor={cursor}
              onBatchChange={handleBatchChange}
              onSampleChange={handleSampleChange}
              onFlip={handleFlip}
              onSign={handleSign}
            />

            <div className="statusline">
              <p id="label" data-batch={batch} data-sample={sample} data-face={face}>
                {batch} 批 · {sample} 号 · {faceLabel(face)}
              </p>
              <p
                id="cursor"
                data-warp={cursor ? cursor.warp : ''}
                data-weft={cursor ? cursor.weft : ''}
                data-face={cursor ? cursor.face : ''}
                aria-live="polite"
              >
                {cursor ? `经纱 ${cursor.warp} · 纬纱 ${cursor.weft}` : '请点补织格'}
              </p>
              <output id="message" role="status">
                {messageText}
              </output>
            </div>

            <WeaveStage
              canvasRef={canvasRef}
              face={face}
              loading={loadState.status === 'loading'}
              error={loadState.status === 'error' ? loadState.error : null}
              cursor={cursor}
              visibleMarks={visibleMarks}
              onCanvasClick={handleCanvasClick}
              onRetry={() => setRetryToken((token) => token + 1)}
            />

            <HistoryList marks={marks} lastSignedId={lastSignedId} onOpenMark={handleOpenMark} />

            <PerfPanel />
          </div>
        }
      />

      <footer className="app-footer">
        全部样布为合成织机试织记录；签认与上次位置仅保存在本机浏览器（localStorage），刷新或重开页面后可恢复。
      </footer>
    </div>
  );
}
