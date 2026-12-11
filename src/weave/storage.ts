import { GRID_HEIGHT, GRID_WIDTH, SAMPLE_COUNT, isBatchId, isFace } from './types';
import type { BatchId, Face, Pick, SessionState, SignedMark } from './types';

/**
 * 本地持久化。
 *
 * - `weave-marks`：与修订前校样台相同的键，值为签认点数组；
 *   旧数据只有 {batch,sample,warp,weft}，读取时把 face 归一化为 front。
 *   新增字段（id/face/signedAt）全部为可选/增量，不破坏旧记录。
 * - `weave-proof:session:v1`：最近一次打开的批次/样号/布面与未签认点，
 *   关页重开后据此回到“当时那片布”的布面位置。
 */

const MARKS_KEY = 'weave-marks';
const SESSION_KEY = 'weave-proof:session:v1';

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < max;
}

function normalizePick(raw: unknown): Pick | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (!isBatchId(item.batch)) return null;
  if (!inRange(item.sample, SAMPLE_COUNT) || item.sample < 1) return null;
  if (!inRange(item.warp, GRID_WIDTH)) return null;
  if (!inRange(item.weft, GRID_HEIGHT)) return null;
  const face: Face = isFace(item.face) ? item.face : 'front';
  return {
    batch: item.batch,
    sample: item.sample,
    warp: item.warp,
    weft: item.weft,
    face,
    at: typeof item.at === 'number' ? item.at : 0,
  };
}

export function loadMarks(): SignedMark[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(MARKS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const marks: SignedMark[] = [];
    parsed.forEach((entry, index) => {
      const pick = normalizePick(entry);
      if (!pick) return;
      const record = entry as Record<string, unknown>;
      marks.push({
        ...pick,
        id: typeof record.id === 'string' && record.id ? record.id : `legacy-${index}-${pick.batch}-${pick.sample}-${pick.warp}-${pick.weft}`,
        signedAt: typeof record.signedAt === 'number' ? record.signedAt : pick.at || 0,
      });
    });
    return marks;
  } catch {
    return [];
  }
}

export function persistMarks(marks: SignedMark[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(MARKS_KEY, JSON.stringify(marks));
  } catch {
    // 存储配额/隐私模式下静默降级为内存态，校样流程仍可继续。
  }
}

export function loadSession(): SessionState | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!isBatchId(parsed.batch) || !inRange(parsed.sample, SAMPLE_COUNT) || (parsed.sample as number) < 1) {
      return null;
    }
    const batch: BatchId = parsed.batch;
    const sample = parsed.sample as number;
    const face: Face = isFace(parsed.face) ? parsed.face : 'front';
    const cursor = normalizePick(parsed.cursor);
    // 恢复的待选点必须属于同一片布，否则只恢复批次/样号/布面。
    const safeCursor =
      cursor && cursor.batch === batch && cursor.sample === sample ? cursor : null;
    return {
      batch,
      sample,
      face,
      cursor: safeCursor,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function persistSession(session: SessionState): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // 同上，降级为内存态。
  }
}

export function createMarkId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `mark-${Date.now()}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}
