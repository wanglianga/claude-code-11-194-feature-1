import { CELL_COUNT, GRID_HEIGHT, GRID_WIDTH } from './types';
import type { BatchId, Face, Pick, SignedMark } from './types';

/**
 * 校样台运行指标（同时挂到 window.__WEAVE_PROOF__，供自动化验收读取）。
 *
 * 题目要求记录的三个容量/处理量指标在这里有唯一权威来源：
 * - cellsPreparedBeforeFirstClickable：首次“正确且可点”画面前实际准备的纹样格数；
 * - PaintMetric.cells / FlipMetric.cells：每次绘制（含每次翻面）重新处理的格数；
 * - retainedPaintedPixels：浏览器同时保留的已绘像素数。
 *   本实现只使用一块 640×480 的图案画布（标记全部是 DOM 覆盖层），
 *   因此同时保留的已绘像素 = 640 × 480 = 307 200。
 */

export interface LoadMetric {
  id: number;
  batch: BatchId;
  sample: number;
  at: number;
  outcome: 'pending' | 'commit' | 'stale' | 'abort' | 'error';
  bytes?: number;
  ms?: number;
}

export interface PaintMetric {
  id: number;
  reason: 'initial' | 'switch' | 'flip';
  batch: BatchId;
  sample: number;
  face: Face;
  cells: number;
  paintMs: number;
  at: number;
}

export interface FlipMetric {
  seq: number;
  from: Face;
  to: Face;
  cells: number;
  paintMs: number;
  at: number;
}

export interface ClickMetric {
  at: number;
  accepted: boolean;
  reason?: string;
  batch?: BatchId;
  sample?: number;
  face?: Face;
  screenX?: number;
  screenY?: number;
  warp?: number;
  weft?: number;
}

export interface SignMetric {
  at: number;
  id: string;
  batch: BatchId;
  sample: number;
  face: Face;
  warp: number;
  weft: number;
  totalMarks: number;
}

export interface LiveSnapshot {
  batch: BatchId;
  sample: number;
  face: Face;
  selectionKey: string;
  paintKey: string | null;
  clickable: boolean;
  loading: boolean;
  cursor: Pick | null;
  marksCount: number;
  message: string;
}

export interface ProofStateSnapshot extends LiveSnapshot {
  firstClickableMs: number | null;
  cellsPreparedBeforeFirstClickable: number;
  retainedPaintedPixels: number;
  flips: FlipMetric[];
  paints: PaintMetric[];
  loads: LoadMetric[];
  signs: SignMetric[];
  blockedClicks: number;
}

export interface ProofMetrics {
  readonly app: 'weave-proof-desk';
  readonly version: string;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly cellsPerFrame: number;
  readonly retainedPaintedPixels: number;
  readonly startedAt: number;
  firstClickableAt: number | null;
  firstClickableMs: number | null;
  cellsPreparedBeforeFirstClickable: number;
  loads: LoadMetric[];
  paints: PaintMetric[];
  flips: FlipMetric[];
  clicks: ClickMetric[];
  signs: SignMetric[];
  blockedClicks: number;
  live: LiveSnapshot | null;
  readonly versionCounter: number;
  subscribe(listener: () => void): () => void;
  getVersion(): number;
  updateLive(patch: LiveSnapshot): void;
  loadStart(batch: BatchId, sample: number): LoadMetric;
  loadFinish(id: number, outcome: LoadMetric['outcome'], extra?: { bytes?: number; ms?: number }): void;
  recordPaint(paint: Omit<PaintMetric, 'id' | 'at'>): PaintMetric;
  recordFlip(flip: Omit<FlipMetric, 'seq' | 'at'>): FlipMetric;
  recordClick(click: Omit<ClickMetric, 'at'>): ClickMetric;
  recordBlockedClick(reason: string): void;
  recordSign(mark: SignedMark, totalMarks: number): SignMetric;
  markFirstClickable(cells: number): void;
  getState(): ProofStateSnapshot;
  reset(): void;
}

const EMPTY_LIVE: LiveSnapshot = {
  batch: 'A',
  sample: 1,
  face: 'front',
  selectionKey: 'A:1:正',
  paintKey: null,
  clickable: false,
  loading: true,
  cursor: null,
  marksCount: 0,
  message: '',
};

class ProofMetricsImpl implements ProofMetrics {
  readonly app = 'weave-proof-desk' as const;
  readonly version = '1.0.0';
  readonly gridWidth = GRID_WIDTH;
  readonly gridHeight = GRID_HEIGHT;
  readonly cellsPerFrame = CELL_COUNT;
  /** 单块 640×480 图案画布同时保留的已绘像素数（标记为 DOM 层，不另占画布像素）。 */
  readonly retainedPaintedPixels = GRID_WIDTH * GRID_HEIGHT;
  readonly startedAt = performance.now();

  firstClickableAt: number | null = null;
  firstClickableMs: number | null = null;
  cellsPreparedBeforeFirstClickable = 0;

  loads: LoadMetric[] = [];
  paints: PaintMetric[] = [];
  flips: FlipMetric[] = [];
  clicks: ClickMetric[] = [];
  signs: SignMetric[] = [];
  blockedClicks = 0;
  live: LiveSnapshot | null = null;

  versionCounter = 0;
  private listeners = new Set<() => void>();
  private loadSeq = 0;
  private paintSeq = 0;
  private flipSeq = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.versionCounter;

  private emit(): void {
    this.versionCounter += 1;
    this.listeners.forEach((listener) => listener());
  }

  updateLive(patch: LiveSnapshot): void {
    this.live = patch;
    this.emit();
  }

  loadStart(batch: BatchId, sample: number): LoadMetric {
    const metric: LoadMetric = {
      id: (this.loadSeq += 1),
      batch,
      sample,
      at: performance.now(),
      outcome: 'pending',
    };
    this.loads.push(metric);
    this.emit();
    return metric;
  }

  loadFinish(
    id: number,
    outcome: LoadMetric['outcome'],
    extra?: { bytes?: number; ms?: number },
  ): void {
    const metric = this.loads.find((item) => item.id === id);
    if (!metric) return;
    metric.outcome = outcome;
    if (extra?.bytes !== undefined) metric.bytes = extra.bytes;
    if (extra?.ms !== undefined) metric.ms = extra.ms;
    this.emit();
  }

  recordPaint(paint: Omit<PaintMetric, 'id' | 'at'>): PaintMetric {
    const metric: PaintMetric = {
      ...paint,
      id: (this.paintSeq += 1),
      at: performance.now(),
    };
    this.paints.push(metric);
    this.emit();
    return metric;
  }

  recordFlip(flip: Omit<FlipMetric, 'seq' | 'at'>): FlipMetric {
    const metric: FlipMetric = { ...flip, seq: (this.flipSeq += 1), at: performance.now() };
    this.flips.push(metric);
    this.emit();
    return metric;
  }

  recordClick(click: Omit<ClickMetric, 'at'>): ClickMetric {
    const metric: ClickMetric = { ...click, at: performance.now() };
    this.clicks.push(metric);
    this.emit();
    return metric;
  }

  recordBlockedClick(reason: string): void {
    this.blockedClicks += 1;
    this.clicks.push({ at: performance.now(), accepted: false, reason });
    this.emit();
  }

  recordSign(mark: SignedMark, totalMarks: number): SignMetric {
    const metric: SignMetric = {
      at: performance.now(),
      id: mark.id,
      batch: mark.batch,
      sample: mark.sample,
      face: mark.face,
      warp: mark.warp,
      weft: mark.weft,
      totalMarks,
    };
    this.signs.push(metric);
    this.emit();
    return metric;
  }

  markFirstClickable(cells: number): void {
    if (this.firstClickableAt !== null) return;
    this.firstClickableAt = performance.now();
    this.firstClickableMs = this.firstClickableAt - this.startedAt;
    this.cellsPreparedBeforeFirstClickable = cells;
    this.emit();
  }

  getState(): ProofStateSnapshot {
    return {
      ...(this.live ?? EMPTY_LIVE),
      firstClickableMs: this.firstClickableMs,
      cellsPreparedBeforeFirstClickable: this.cellsPreparedBeforeFirstClickable,
      retainedPaintedPixels: this.retainedPaintedPixels,
      flips: this.flips,
      paints: this.paints,
      loads: this.loads,
      signs: this.signs,
      blockedClicks: this.blockedClicks,
    };
  }

  reset(): void {
    this.firstClickableAt = null;
    this.firstClickableMs = null;
    this.cellsPreparedBeforeFirstClickable = 0;
    this.loads = [];
    this.paints = [];
    this.flips = [];
    this.clicks = [];
    this.signs = [];
    this.blockedClicks = 0;
    this.live = null;
    this.emit();
  }
}

export const proofMetrics: ProofMetrics = new ProofMetricsImpl();

declare global {
  interface Window {
    __WEAVE_PROOF__?: ProofMetrics;
  }
}

if (typeof window !== 'undefined') {
  window.__WEAVE_PROOF__ = proofMetrics;
}
