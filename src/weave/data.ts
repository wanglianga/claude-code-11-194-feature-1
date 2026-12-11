import { CELL_COUNT } from './types';
import type { BatchId } from './types';

/**
 * 织样资料加载。
 *
 * 性能/体积策略（对应验收第一轮 ≤340 KiB 织样资料）：
 * 只按“批次 + 样号”请求单个 640×480 记录文件 {batch}-{sample}.bin，
 * 每个文件恰好 307 200 字节（300 KiB），绝不请求 3.5 MiB 的 {batch}-whole.bin。
 *
 * - 内存缓存：同一样布再次打开（含切回）零网络；
 * - 进行中请求去重；
 * - 调用方通过 AbortSignal 取消过期请求，React 层另有 generation 令牌，
 *   双重保证快速切换批次时旧响应不可能覆盖新画面。
 */

const cache = new Map<string, Uint8Array>();
const inflight = new Map<string, Promise<Uint8Array>>();

export function weaveFileUrl(batch: BatchId, sample: number): string {
  // document.baseURI 与初版一致：兼容根路径、子路径与 file 以外的任意静态托管目录。
  return new URL(`weave/${batch}-${sample}.bin`, document.baseURI).href;
}

export function cacheKey(batch: BatchId, sample: number): string {
  return `${batch}-${sample}`;
}

export async function fetchSample(
  batch: BatchId,
  sample: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const key = cacheKey(batch, sample);
  const cached = cache.get(key);
  if (cached) return cached;

  const pending = inflight.get(key);
  if (pending) return pending;

  const request = (async (): Promise<Uint8Array> => {
    const response = await fetch(weaveFileUrl(batch, sample), {
      method: 'GET',
      signal,
      headers: { Accept: 'application/octet-stream' },
    });
    if (!response.ok) {
      throw new Error(`织样记录不可取（HTTP ${response.status}）`);
    }
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength < CELL_COUNT) {
      throw new Error('织样记录不齐');
    }
    // 单样文件正好 CELL_COUNT；subarray 统一视图类型，不复制 300 KiB 数据。
    const record = bytes.subarray(0, CELL_COUNT);
    cache.set(key, record);
    return record;
  })();

  inflight.set(key, request);
  try {
    return await request;
  } finally {
    inflight.delete(key);
  }
}

/** 仅供测试/验收重置缓存使用。 */
export function clearWeaveCache(): void {
  cache.clear();
  inflight.clear();
}

export function cachedSampleCount(): number {
  return cache.size;
}
