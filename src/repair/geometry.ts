import { CLOTH_HEIGHT, CLOTH_WIDTH } from './types';
import type { ClothFace } from './types';

/**
 * 补织布面屏幕坐标（1200×800 网格）与物理经纬坐标的换算。
 *
 * 物理坐标始终以正面左上角为原点、以经纱编号为 warp：
 *   正面：screenX = warp
 *   反面（从右边翻过）：screenX = 1199 - warp
 * 纬纱行不受左右翻布影响。
 */
export function screenToPhysical(
  screenX: number,
  screenY: number,
  face: ClothFace,
): { warp: number; weft: number } {
  return {
    warp: face === 'back' ? CLOTH_WIDTH - 1 - screenX : screenX,
    weft: screenY,
  };
}

export function physicalToScreen(
  warp: number,
  weft: number,
  face: ClothFace,
): { x: number; y: number } {
  return {
    x: face === 'back' ? CLOTH_WIDTH - 1 - warp : warp,
    y: weft,
  };
}

/** 把画布上的指针事件换算成屏幕网格坐标（CSS 缩放按比例映射，越界夹取）。 */
export function pointerToScreen(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } {
  const x = Math.min(
    CLOTH_WIDTH - 1,
    Math.max(0, Math.floor(((clientX - rect.left) * CLOTH_WIDTH) / rect.width)),
  );
  const y = Math.min(
    CLOTH_HEIGHT - 1,
    Math.max(0, Math.floor(((clientY - rect.top) * CLOTH_HEIGHT) / rect.height)),
  );
  return { x, y };
}

export interface GridPoint {
  x: number;
  y: number;
}

/**
 * Bresenham 线段经过的整数格（含两端）。拖划时用它把两次指针事件之间的
 * 空隙补成连续笔迹，避免快速拖动出现断点。
 */
export function segmentCells(x0: number, y0: number, x1: number, y1: number): GridPoint[] {
  const points: GridPoint[] = [];
  let x = Math.round(x0);
  let y = Math.round(y0);
  const targetX = Math.round(x1);
  const targetY = Math.round(y1);
  const dx = Math.abs(targetX - x);
  const dy = -Math.abs(targetY - y);
  const stepX = x < targetX ? 1 : -1;
  const stepY = y < targetY ? 1 : -1;
  let error = dx + dy;

  for (;;) {
    points.push({ x, y });
    if (x === targetX && y === targetY) break;
    const double = 2 * error;
    if (double >= dy) {
      error += dy;
      x += stepX;
    }
    if (double <= dx) {
      error += dx;
      y += stepY;
    }
  }
  return points;
}
