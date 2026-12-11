/** 补织描线的领域类型与固定常量。 */

/** 补织布面：物理格 1200×800（与附件 repair/ 说明一致）。 */
export const CLOTH_WIDTH = 1200;
export const CLOTH_HEIGHT = 800;
export const CLOTH_CELLS = CLOTH_WIDTH * CLOTH_HEIGHT;

/**
 * 甲工段：物理坐标左上角 480×400 的矩形（warp 0..479、weft 0..399）。
 * 本轮只有甲工段开放补织；拖划穿过交界后只能停在可补织格上。
 */
export const ACTIVE_REGION = { x0: 0, y0: 0, x1: 480, y1: 400 } as const;

export type RepairBatch = 'A' | 'B';
export const REPAIR_BATCHES: readonly RepairBatch[] = ['A', 'B'];

/** 与校样台一致：front 为原方向，back 为从右边翻过来的左右镜像视图。 */
export type ClothFace = 'front' | 'back';

/** 一次完整拖划（整笔）：坐标始终记录为物理格，与当前布面无关。 */
export interface Stroke {
  id: string;
  batch: RepairBatch;
  /** 物理格索引 weft * CLOTH_WIDTH + warp，按落笔顺序去重。 */
  cells: number[];
  createdAt: number;
  completedAt: number;
  /** 落笔时所在布面（仅作记录；物理坐标不随翻面变化）。 */
  face: ClothFace;
}

/** 按批次签认的一条记录：签认当时该批全部补织格与整笔快照。 */
export interface SignedRepair {
  id: string;
  batch: RepairBatch;
  face: ClothFace;
  /** 签认时的实际补织格（物理索引，去重升序）。 */
  cells: number[];
  strokes: Stroke[];
  signedAt: number;
}

export interface RepairSession {
  batch: RepairBatch;
  face: ClothFace;
  view: 'draft' | 'review';
  reviewId: string | null;
  savedAt: number;
}

export function cellIndex(warp: number, weft: number): number {
  return weft * CLOTH_WIDTH + warp;
}

export function cellWarp(index: number): number {
  return ((index % CLOTH_WIDTH) + CLOTH_WIDTH) % CLOTH_WIDTH;
}

export function cellWeft(index: number): number {
  return Math.floor(index / CLOTH_WIDTH);
}

/** 物理格是否属于本轮开放的甲工段。 */
export function inActiveRegion(warp: number, weft: number): boolean {
  return warp >= ACTIVE_REGION.x0 && warp < ACTIVE_REGION.x1 && weft >= ACTIVE_REGION.y0 && weft < ACTIVE_REGION.y1;
}

export function isRepairBatch(value: unknown): value is RepairBatch {
  return value === 'A' || value === 'B';
}

export function isClothFace(value: unknown): value is ClothFace {
  return value === 'front' || value === 'back';
}

export function clothFaceLabel(face: ClothFace): string {
  return face === 'back' ? '反面' : '正面';
}
