import { CLOTH_HEIGHT, CLOTH_WIDTH } from './types';
import type { ClothFace, RepairBatch } from './types';

/**
 * 补织布面的织纹。
 *
 * 与附件 repair/ 使用同一套合成织机记录规则：每格纱线色号由经/纬位置与
 * 批次、布面共同决定。这里把附件里逐格字符串拼色改为整数取模 + 预计算
 * 调色板查找表，一次生成 1200×800 的整幅纹样缓冲；翻面/换批只是换用
 * 另一份缓冲后一次 putImageData。
 */

const PALETTES: readonly (readonly [string, string, string, string])[] = [
  ['#b98a62', '#683a50', '#ead5ac', '#376163'],
  ['#9d715a', '#304669', '#f1d7b2', '#548461'],
];

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

export const PALETTE_RGB: readonly (readonly [number, number, number][])[] = PALETTES.map(
  (palette) => palette.map(hexToRgb),
);

const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function packRgba(r: number, g: number, b: number): number {
  const packed = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  return littleEndian ? packed : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
}

const PALETTE_U32: readonly Uint32Array[] = PALETTE_RGB.map((colors) => {
  const lut = new Uint32Array(16);
  colors.forEach((rgb, index) => {
    lut[index] = packRgba(rgb[0], rgb[1], rgb[2]);
  });
  return lut;
});

/** 物理格 (warp,weft) 的纱线色号（0..3），与附件公式一致。 */
export function shadeIndexOf(
  warp: number,
  weft: number,
  batchIndex: number,
  back: boolean,
): number {
  const shift =
    (warp + (weft % 4) * 3 + (Math.floor(weft / 13) % 2) * 5 + batchIndex * 2 + (back ? 1 : 0)) %
    11;
  return shift < 3 ? 0 : shift < 6 ? 1 : shift < 8 ? 2 : 3;
}

export function batchIndex(batch: RepairBatch): number {
  return batch === 'B' ? 1 : 0;
}

/** 物理格在当前布面上的织纹 RGB（翻面不改变物理纱线，只改变视图位置）。 */
export function textureRgb(
  warp: number,
  weft: number,
  batch: RepairBatch,
  back: boolean,
): readonly [number, number, number] {
  return PALETTE_RGB[batchIndex(batch)][shadeIndexOf(warp, weft, batchIndex(batch), back)];
}

const textureCache = new Map<string, Uint32Array>();

/** 取得（并缓存）某批次 + 布面的整幅纹样：按屏幕像素排列的已打包 RGBA。 */
export function getTexture(batch: RepairBatch, face: ClothFace): Uint32Array {
  const key = `${batch}:${face}`;
  const cached = textureCache.get(key);
  if (cached) return cached;

  const back = face === 'back';
  const index = batchIndex(batch);
  const lut = PALETTE_U32[index];
  const texture = new Uint32Array(CLOTH_WIDTH * CLOTH_HEIGHT);
  for (let y = 0; y < CLOTH_HEIGHT; y += 1) {
    const row = y * CLOTH_WIDTH;
    for (let x = 0; x < CLOTH_WIDTH; x += 1) {
      const warp = back ? CLOTH_WIDTH - 1 - x : x;
      texture[row + x] = lut[shadeIndexOf(warp, y, index, back)];
    }
  }
  textureCache.set(key, texture);
  return texture;
}

export function textureCount(): number {
  return textureCache.size;
}

/** 笔迹高亮：半透明暖黄色，叠在织纹上仍能读出经纬纹样。 */
export const HIGHLIGHT_RGB = [255, 196, 48] as const;
export const HIGHLIGHT_ALPHA = 0.55;
export const HIGHLIGHT_CSS = `rgba(${HIGHLIGHT_RGB[0]}, ${HIGHLIGHT_RGB[1]}, ${HIGHLIGHT_RGB[2]}, ${HIGHLIGHT_ALPHA})`;

/** 供验收脚本独立核对用的织纹色（十六进制）。 */
export function textureHex(warp: number, weft: number, batch: RepairBatch, face: ClothFace): string {
  const [r, g, b] = textureRgb(warp, weft, batch, face === 'back');
  return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}
