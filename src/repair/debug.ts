import type { SignedRepair, Stroke } from './types';

/**
 * 供验收脚本 / 控制台调试使用的只读接口（window.__WEAVE_REPAIR_DEBUG__）。
 * 页面通过 setRepairDebug 注入当前画面快照与像素读取函数。
 */

export interface RepairDebugSnapshot {
  batch: 'A' | 'B';
  face: 'front' | 'back';
  view: 'draft' | 'review';
  reviewId: string | null;
  cells: number[];
  drafts: Record<'A' | 'B', Stroke[]>;
  signed: SignedRepair[];
  highlightCells: number;
}

export interface RepairDebugApi {
  snapshot(): RepairDebugSnapshot;
  /** 画布上某物理格当前像素。 */
  pixelAt(cell: number): { r: number; g: number; b: number };
  /** 画布整幅 RGBA 的 base64（供逐像素核对）。 */
  pixelsBase64(): string;
}

declare global {
  interface Window {
    __WEAVE_REPAIR_DEBUG__?: RepairDebugApi;
  }
}

export function setRepairDebug(api: RepairDebugApi | null): void {
  if (typeof window === 'undefined') return;
  if (api) window.__WEAVE_REPAIR_DEBUG__ = api;
  else delete window.__WEAVE_REPAIR_DEBUG__;
}

export function pixelsToBase64(pixels32: Uint32Array): string {
  const bytes = new Uint8Array(pixels32.buffer, pixels32.byteOffset, pixels32.byteLength);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(i, Math.min(i + CHUNK, bytes.length)) as unknown as number[],
    );
  }
  return btoa(binary);
}
