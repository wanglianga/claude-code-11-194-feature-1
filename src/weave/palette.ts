import { GRID_WIDTH } from './types';

/**
 * 16 个纱线色号的调色板，顺序与题目附件完全一致：
 * 织样字节低四位 = 正面色号，高四位 = 反面色号。
 */
export const PALETTE_HEX: readonly string[] = [
  '#262438', // 0
  '#c75d52', // 1
  '#eab772', // 2
  '#487b78', // 3
  '#315374', // 4
  '#e3d6b9', // 5
  '#865d7e', // 6
  '#6b8954', // 7
  '#a06438', // 8
  '#c98f81', // 9
  '#133b40', // 10
  '#9bbaad', // 11
  '#614748', // 12
  '#e8ae9c', // 13
  '#856841', // 14
  '#dcd3d0', // 15
];

export type Rgb = readonly [number, number, number];

function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

export const PALETTE_RGB: readonly Rgb[] = PALETTE_HEX.map(hexToRgb);

const littleEndian =
  new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

/** 把 RGBA 打包成 ImageData 内存布局对应的 Uint32（小端机器上即 0xAABBGGRR）。 */
function packRgba(r: number, g: number, b: number): number {
  const packed = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  return littleEndian ? packed : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
}

/**
 * 以“原始字节”为下标的像素查找表：
 * FRONT_LUT[byte] 取低四位色号；BACK_LUT[byte] 取高四位色号。
 * 渲染热循环里每格只需一次下标读取 + 一次 Uint32 写入。
 */
export const FRONT_LUT = new Uint32Array(256);
export const BACK_LUT = new Uint32Array(256);
for (let byte = 0; byte < 256; byte += 1) {
  const front = PALETTE_RGB[byte & 0x0f];
  const back = PALETTE_RGB[byte >> 4];
  FRONT_LUT[byte] = packRgba(front[0], front[1], front[2]);
  BACK_LUT[byte] = packRgba(back[0], back[1], back[2]);
}

/** 供 Node 侧验收脚本独立复算期望色使用（与浏览器内 LUT 同源）。 */
export function expectedRgb(byte: number, face: 'front' | 'back'): Rgb {
  return PALETTE_RGB[face === 'back' ? byte >> 4 : byte & 0x0f];
}

export { GRID_WIDTH };
