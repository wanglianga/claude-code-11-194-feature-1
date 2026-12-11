import { GRID_HEIGHT, GRID_WIDTH } from './types';
import type { Face, Pick } from './types';

/**
 * 屏幕像素坐标（画布 backing/CSS 同比例映射后的网格坐标）
 * 与织样记录物理坐标之间的换算。
 *
 * 题目规则：记录坐标从左上角 (0,0) 起；正面第 0 根经纱在“从右边翻过去”
 * 后移到视图最右侧。因此：
 *   正面：recordWarp = screenX
 *   反面：recordWarp = GRID_WIDTH - 1 - screenX
 * 纬纱行方向不受左右翻布影响：recordWeft = screenY。
 */
export function screenToPhysical(
  screenX: number,
  screenY: number,
  face: Face,
): { warp: number; weft: number } {
  const warp = face === 'back' ? GRID_WIDTH - 1 - screenX : screenX;
  return { warp, weft: screenY };
}

/** 物理记录坐标 -> 当前布面视图上的屏幕网格坐标（用于标记定位）。 */
export function physicalToScreen(
  warp: number,
  weft: number,
  face: Face,
): { x: number; y: number } {
  return {
    x: face === 'back' ? GRID_WIDTH - 1 - warp : warp,
    y: weft,
  };
}

/** 标记中心点在舞台中的百分比位置（相对 640×480 网格，支持 CSS 缩放）。 */
export function markerCenterPercent(
  warp: number,
  weft: number,
  face: Face,
): { left: string; top: string } {
  const { x, y } = physicalToScreen(warp, weft, face);
  return {
    left: `${((x + 0.5) / GRID_WIDTH) * 100}%`,
    top: `${((y + 0.5) / GRID_HEIGHT) * 100}%`,
  };
}

export function pickFromScreen(
  batch: Pick['batch'],
  sample: number,
  screenX: number,
  screenY: number,
  face: Face,
): Pick {
  const { warp, weft } = screenToPhysical(screenX, screenY, face);
  return { batch, sample, warp, weft, face, at: Date.now() };
}
