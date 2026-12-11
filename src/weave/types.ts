/** 织样校样台的领域类型与固定常量。 */

export const GRID_WIDTH = 640;
export const GRID_HEIGHT = 480;
/** 每张样布的格数（也是每个 {batch}-{sample}.bin 的字节数：每格 1 字节）。 */
export const CELL_COUNT = GRID_WIDTH * GRID_HEIGHT;
export const SAMPLE_COUNT = 12;

export type BatchId = 'A' | 'B';
/** front = 正面（记录坐标原方向）；back = 反面（从右边翻过后左右镜像）。 */
export type Face = 'front' | 'back';

/**
 * 一次点选。坐标一律使用“织样记录坐标系”：
 * 左上角 (0,0)，warp 为正面从左到右的经纱编号 0..639，weft 为纬纱行号 0..479。
 * 反面视图上的屏幕 x 与记录 warp 满足 screenX = 639 - warp。
 */
export interface Pick {
  batch: BatchId;
  sample: number;
  warp: number;
  weft: number;
  /** 点选发生时所在的布面。 */
  face: Face;
  /** 点选时刻（epoch ms）。 */
  at: number;
}

/** 签认后的补织格：在点选基础上增加稳定 id 与签认时间。 */
export interface SignedMark extends Pick {
  id: string;
  signedAt: number;
}

export interface SessionState {
  batch: BatchId;
  sample: number;
  face: Face;
  cursor: Pick | null;
  savedAt: number;
}

export function isBatchId(value: unknown): value is BatchId {
  return value === 'A' || value === 'B';
}

export function isFace(value: unknown): value is Face {
  return value === 'front' || value === 'back';
}

export function clampCell(value: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(max, Math.max(0, Math.floor(value)));
}

/** 画布 data-paint / 轮询使用的稳定画面键，与初版 dataset 格式保持一致（正/反中文）。 */
export function paintKey(batch: BatchId, sample: number, face: Face): string {
  return `${batch}:${sample}:${face === 'back' ? '反' : '正'}`;
}

export function faceLabel(face: Face): string {
  return face === 'back' ? '反面' : '正面';
}
