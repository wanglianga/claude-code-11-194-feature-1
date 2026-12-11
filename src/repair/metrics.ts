import { CLOTH_CELLS, CLOTH_HEIGHT, CLOTH_WIDTH } from './types';
import type { ClothFace, RepairBatch, SignedRepair, Stroke } from './types';

/** 补织描线的运行指标（window.__WEAVE_REPAIR__），供页面面板与验收脚本读取。 */

export interface DragRecord {
  id: string;
  batch: RepairBatch;
  face: ClothFace;
  committed: boolean;
  /** 整笔覆盖的有效物理格（去重升序），用于核对实际改画位置。 */
  cells: number[];
  /** 整笔覆盖的有效物理格数（含与既有笔迹重叠的格）。 */
  strokeCells: number;
  /** 本次拖划新点亮（0→1）的有效格数；只有这些格发生实际改画。 */
  newCells: number;
  /** 本次新点亮的有效物理格。 */
  newCellList: number[];
  /** 带新增有效点的指针事件数。 */
  paintEvents: number;
  /** 相邻两次笔迹刷新的间隔（ms），仅统计有新增有效点的事件。 */
  refreshIntervalsMs: number[];
  /** 第 95 百分位刷新间隔（ms）。 */
  refreshP95Ms: number;
  maxRefreshIntervalMs: number;
  /** 单次事件从指针事件时间戳到笔迹落屏的耗时（ms）。 */
  paintLatenciesMs: number[];
  startedAt: number;
  completedAt: number;
  /** 抬手到整笔完整可见的等待（ms）。 */
  pointerUpSettleMs: number;
  /** 拖划期间实际重绘的格数（= newCells）。 */
  repaintedCells: number;
  /** 为支持撤销额外保留的已绘像素（本实现为 0）。 */
  extraRetainedPixels: number;
}

export interface UndoRecord {
  id: string;
  batch: RepairBatch;
  face: ClothFace;
  /** 被撤销整笔覆盖的物理格。 */
  cells: number[];
  strokeCells: number;
  /** 因该笔撤销而实际恢复织纹的格数与其物理格。 */
  repaintedCells: number;
  restoredCellList: number[];
  /** 仍被其他笔迹覆盖、未改画的格数。 */
  stillCoveredCells: number;
  restoreMs: number;
  extraRetainedPixels: number;
  at: number;
}

export interface RepairPaintRecord {
  reason: 'initial' | 'batch' | 'flip' | 'review' | 'exit-review';
  batch: RepairBatch;
  face: ClothFace;
  textureCells: number;
  highlightCells: number;
  /** 整幅重绘时实际写入画布的格数（纹样 + 高亮）。 */
  repaintedCells: number;
  paintMs: number;
  at: number;
}

export interface SignRecord {
  id: string;
  batch: RepairBatch;
  face: ClothFace;
  cells: number;
  at: number;
}

export interface RepairLiveSnapshot {
  batch: RepairBatch;
  face: ClothFace;
  view: 'draft' | 'review';
  reviewId: string | null;
  draftCount: Record<RepairBatch, number>;
  currentCells: number[];
  reviewCells: number[];
  signed: SignedRepair[];
  message: string;
}

export interface RepairStateSnapshot extends RepairLiveSnapshot {
  activeRegion: { x0: number; y0: number; x1: number; y1: number };
  cloth: { width: number; height: number; cells: number };
  retainedPaintedPixels: number;
  extraRetainedPixels: number;
  drags: DragRecord[];
  undos: UndoRecord[];
  paints: RepairPaintRecord[];
  signs: SignRecord[];
  version: string;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

const EMPTY_LIVE: RepairLiveSnapshot = {
  batch: 'A',
  face: 'front',
  view: 'draft',
  reviewId: null,
  draftCount: { A: 0, B: 0 },
  currentCells: [],
  reviewCells: [],
  signed: [],
  message: '',
};

class RepairMetricsImpl {
  readonly version = '1.0.0';
  readonly activeRegion = { x0: 0, y0: 0, x1: 480, y1: 400 };
  readonly cloth = { width: CLOTH_WIDTH, height: CLOTH_HEIGHT, cells: CLOTH_CELLS };
  /** 单块 1200×800 画布：纹样与笔迹画在同一块画布，无额外覆盖层。 */
  readonly retainedPaintedPixels = CLOTH_CELLS;
  readonly extraRetainedPixels = 0;

  drags: DragRecord[] = [];
  undos: UndoRecord[] = [];
  paints: RepairPaintRecord[] = [];
  signs: SignRecord[] = [];
  live: RepairLiveSnapshot = EMPTY_LIVE;

  private listeners = new Set<() => void>();
  private versionCounter = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.versionCounter;

  private emit(): void {
    this.versionCounter += 1;
    this.listeners.forEach((listener) => listener());
  }

  updateLive(patch: RepairLiveSnapshot): void {
    this.live = patch;
    this.emit();
  }

  computeDragTiming(record: Omit<DragRecord, 'refreshP95Ms' | 'maxRefreshIntervalMs'>): DragRecord {
    return {
      ...record,
      refreshP95Ms: Number(percentile(record.refreshIntervalsMs, 95).toFixed(2)),
      maxRefreshIntervalMs: record.refreshIntervalsMs.length
        ? Math.max(...record.refreshIntervalsMs)
        : 0,
    };
  }

  recordDrag(record: Omit<DragRecord, 'refreshP95Ms' | 'maxRefreshIntervalMs'>): DragRecord {
    const full = this.computeDragTiming(record);
    this.drags.push(full);
    this.emit();
    return full;
  }

  recordUndo(record: UndoRecord): UndoRecord {
    this.undos.push(record);
    this.emit();
    return record;
  }

  recordPaint(record: RepairPaintRecord): RepairPaintRecord {
    this.paints.push(record);
    this.emit();
    return record;
  }

  recordSign(record: SignRecord): SignRecord {
    this.signs.push(record);
    this.emit();
    return record;
  }

  getState(): RepairStateSnapshot {
    return {
      ...this.live,
      activeRegion: this.activeRegion,
      cloth: this.cloth,
      retainedPaintedPixels: this.retainedPaintedPixels,
      extraRetainedPixels: this.extraRetainedPixels,
      drags: this.drags,
      undos: this.undos,
      paints: this.paints,
      signs: this.signs,
      version: this.version,
    };
  }
}

export const repairMetrics = new RepairMetricsImpl();

declare global {
  interface Window {
    __WEAVE_REPAIR__?: RepairMetricsImpl;
  }
}

if (typeof window !== 'undefined') {
  window.__WEAVE_REPAIR__ = repairMetrics;
}

export function strokeUnion(strokes: readonly Stroke[]): number[] {
  const set = new Set<number>();
  for (const stroke of strokes) for (const cell of stroke.cells) set.add(cell);
  return [...set].sort((a, b) => a - b);
}
