import { getTexture } from './texture';
import { cellWarp, cellWeft, CLOTH_CELLS, CLOTH_HEIGHT, CLOTH_WIDTH } from './types';
import type { ClothFace, RepairBatch } from './types';

const HIGHLIGHT = { r: 255, g: 196, b: 48, a: 0.55 } as const;
const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function unpack(packed: number): { r: number; g: number; b: number } {
  if (littleEndian) {
    return { r: packed & 255, g: (packed >>> 8) & 255, b: (packed >>> 16) & 255 };
  }
  return { r: (packed >>> 24) & 255, g: (packed >>> 16) & 255, b: (packed >>> 8) & 255 };
}

function pack(r: number, g: number, b: number): number {
  if (littleEndian) return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  return ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
}

/** 织纹像素叠上半透明高亮后的颜色（按底色缓存，整幅只有 4 种底色）。 */
const blendMemo = new Map<number, number>();
export function blendHighlight(texturePixel: number): number {
  const cached = blendMemo.get(texturePixel);
  if (cached !== undefined) return cached;
  const { r, g, b } = unpack(texturePixel);
  const out = pack(
    Math.round(HIGHLIGHT.r * HIGHLIGHT.a + r * (1 - HIGHLIGHT.a)),
    Math.round(HIGHLIGHT.g * HIGHLIGHT.a + g * (1 - HIGHLIGHT.a)),
    Math.round(HIGHLIGHT.b * HIGHLIGHT.a + b * (1 - HIGHLIGHT.a)),
  );
  blendMemo.set(texturePixel, out);
  return out;
}

export interface FullPaintResult {
  textureCells: number;
  highlightCells: number;
  repaintedCells: number;
  paintMs: number;
}

export interface IncrementalPaintResult {
  cells: number;
  paintMs: number;
}

/**
 * 补织布面绘制器。
 *
 * 单块 1200×800 画布同时承载“织纹 + 笔迹高亮”，没有第二块覆盖画布：
 * - 整幅绘制：把缓存的纹样缓冲一次性写入 ImageData，再把有效笔迹格
 *   叠加高亮，单次 putImageData；
 * - 拖划增量：只改写本事件新增的有效格，并以包围盒限定的
 *   putImageData 脏矩形提交，不整幅重绘；
 * - 撤销整笔：只把该笔独有（已无其他笔迹覆盖）的格恢复成织纹。
 */
export class RepairPainter {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly image: ImageData;
  private readonly pixels32: Uint32Array;
  private texture: Uint32Array = new Uint32Array(0);
  private batch: RepairBatch = 'A';
  private face: ClothFace = 'front';

  constructor(canvas: HTMLCanvasElement) {
    if (canvas.width !== CLOTH_WIDTH) canvas.width = CLOTH_WIDTH;
    if (canvas.height !== CLOTH_HEIGHT) canvas.height = CLOTH_HEIGHT;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('补织布面 Canvas 2D 上下文不可用');
    this.canvas = canvas;
    this.context = context;
    this.image = context.createImageData(CLOTH_WIDTH, CLOTH_HEIGHT);
    this.pixels32 = new Uint32Array(this.image.data.buffer);
  }

  get clothSize(): { width: number; height: number; cells: number } {
    return { width: CLOTH_WIDTH, height: CLOTH_HEIGHT, cells: CLOTH_CELLS };
  }

  setCloth(batch: RepairBatch, face: ClothFace): void {
    this.batch = batch;
    this.face = face;
    this.texture = getTexture(batch, face);
  }

  /** 物理格 -> 当前布面屏幕像素下标。 */
  screenIndex(cell: number): number {
    const weft = cellWeft(cell);
    const warp = cellWarp(cell);
    const x = this.face === 'back' ? CLOTH_WIDTH - 1 - warp : warp;
    return weft * CLOTH_WIDTH + x;
  }

  /** 某物理格在当前布面上应显示的织纹像素（供验收独立复算对照）。 */
  texturePixel(cell: number): number {
    return this.texture[this.screenIndex(cell)];
  }

  /** 已提交的像素缓冲（可直接按屏幕坐标取 ImageData 布局的 RGBA）。 */
  get pixelData(): Uint32Array {
    return this.pixels32;
  }

  paintFull(cells: Iterable<number>): FullPaintResult {
    const startedAt = performance.now();
    this.pixels32.set(this.texture);
    let highlightCells = 0;
    for (const cell of cells) {
      const index = this.screenIndex(cell);
      this.pixels32[index] = blendHighlight(this.texture[index]);
      highlightCells += 1;
    }
    this.context.putImageData(this.image, 0, 0);
    const paintMs = performance.now() - startedAt;
    return {
      textureCells: CLOTH_CELLS,
      highlightCells,
      repaintedCells: CLOTH_CELLS + highlightCells,
      paintMs,
    };
  }

  /** 拖划增量：只提交新增有效格所在包围盒。 */
  paintCells(cells: readonly number[]): IncrementalPaintResult {
    if (cells.length === 0) return { cells: 0, paintMs: 0 };
    const startedAt = performance.now();
    let minX = CLOTH_WIDTH;
    let minY = CLOTH_HEIGHT;
    let maxX = -1;
    let maxY = -1;
    for (const cell of cells) {
      const index = this.screenIndex(cell);
      this.pixels32[index] = blendHighlight(this.texture[index]);
      const x = index % CLOTH_WIDTH;
      const y = (index - x) / CLOTH_WIDTH;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    this.context.putImageData(this.image, 0, 0, minX, minY, maxX - minX + 1, maxY - minY + 1);
    return { cells: cells.length, paintMs: performance.now() - startedAt };
  }

  /**
   * 恢复一组格：仍被其他笔迹覆盖的格保持高亮，其余写回织纹。
   * 返回真正改画（恢复纹样）的格、仍被覆盖的格与耗时。
   */
  restoreCells(
    cells: readonly number[],
    stillCovered: (cell: number) => boolean,
  ): { restoredCellList: number[]; stillCoveredCells: number; paintMs: number } {
    if (cells.length === 0) {
      return { restoredCellList: [], stillCoveredCells: 0, paintMs: 0 };
    }
    const startedAt = performance.now();
    const restoredCellList: number[] = [];
    let stillCoveredCells = 0;
    let minX = CLOTH_WIDTH;
    let minY = CLOTH_HEIGHT;
    let maxX = -1;
    let maxY = -1;
    for (const cell of cells) {
      const index = this.screenIndex(cell);
      if (stillCovered(cell)) {
        stillCoveredCells += 1;
        continue;
      }
      this.pixels32[index] = this.texture[index];
      restoredCellList.push(cell);
      const x = index % CLOTH_WIDTH;
      const y = (index - x) / CLOTH_WIDTH;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (restoredCellList.length > 0) {
      this.context.putImageData(this.image, 0, 0, minX, minY, maxX - minX + 1, maxY - minY + 1);
    }
    return { restoredCellList, stillCoveredCells, paintMs: performance.now() - startedAt };
  }

  /** 画布上某物理格当前像素（验收/自测采样用）。 */
  sampleCell(cell: number): { r: number; g: number; b: number } {
    const index = this.screenIndex(cell);
    const pixel = this.pixels32[index];
    return unpack(pixel);
  }

  sampleScreen(x: number, y: number): { r: number; g: number; b: number } {
    return unpack(this.pixels32[y * CLOTH_WIDTH + x]);
  }

  get currentBatch(): RepairBatch {
    return this.batch;
  }

  get currentFace(): ClothFace {
    return this.face;
  }

  get canvasElement(): HTMLCanvasElement {
    return this.canvas;
  }
}
