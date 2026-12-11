import { BACK_LUT, FRONT_LUT } from './palette';
import { CELL_COUNT, GRID_HEIGHT, GRID_WIDTH } from './types';
import type { Face } from './types';

export interface PaintResult {
  /** 本次实际写入的纹样格数（每格对应一个记录字节）。 */
  cells: number;
  /** 热循环 + putImageData 耗时（毫秒，performance.now 时钟）。 */
  paintMs: number;
}

/**
 * 把一片 640×480 织样记录绘制到图案画布。
 *
 * 关键实现：
 * 1. 一次性构造 ImageData，用预计算的 Uint32 颜色查找表逐格写入，
 *    避免初版 307 200 次 fillRect + 每次切换 fillStyle 的状态开销；
 * 2. 反面按题目规则左右镜像：目标屏幕 x 读取记录 warp = 639 - x，
 *    颜色取字节高四位；正面取低四位、原方向；
 * 3. 单次 putImageData 提交完整帧，调用方在本函数返回后才更新 data-paint，
 *    因此“data-paint 变化”即代表整幅正确画面已完整上屏。
 *
 * 该函数每次调用都会重新处理全部 CELL_COUNT 格（翻面不做跨面缓存，
 * 以便如实统计“翻面时重新处理的格数”，并保证两面规则始终一致）。
 */
export function paintWeave(
  canvas: HTMLCanvasElement,
  woven: Uint8Array,
  face: Face,
): PaintResult {
  if (canvas.width !== GRID_WIDTH) canvas.width = GRID_WIDTH;
  if (canvas.height !== GRID_HEIGHT) canvas.height = GRID_HEIGHT;

  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Canvas 2D 上下文不可用');

  const image = context.createImageData(GRID_WIDTH, GRID_HEIGHT);
  const pixels32 = new Uint32Array(image.data.buffer);
  const lut = face === 'back' ? BACK_LUT : FRONT_LUT;
  const mirror = face === 'back';

  const startedAt = performance.now();
  for (let row = 0; row < GRID_HEIGHT; row += 1) {
    const recordRow = row * GRID_WIDTH;
    const pixelRow = row * GRID_WIDTH;
    if (mirror) {
      for (let x = 0; x < GRID_WIDTH; x += 1) {
        // 屏幕列 x <- 记录列 (GRID_WIDTH-1-x)
        pixels32[pixelRow + x] = lut[woven[recordRow + (GRID_WIDTH - 1 - x)]];
      }
    } else {
      for (let x = 0; x < GRID_WIDTH; x += 1) {
        pixels32[pixelRow + x] = lut[woven[recordRow + x]];
      }
    }
  }
  context.putImageData(image, 0, 0);
  const paintMs = performance.now() - startedAt;

  return { cells: CELL_COUNT, paintMs };
}
