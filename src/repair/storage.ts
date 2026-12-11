import {
  CLOTH_CELLS,
  cellWarp,
  cellWeft,
  inActiveRegion,
  isClothFace,
  isRepairBatch,
} from './types';
import type { ClothFace, RepairBatch, RepairSession, SignedRepair, Stroke } from './types';

/**
 * 补织描线的本地持久化。
 *
 * - `weave-repair-drafts:v1`：{ A: Stroke[], B: Stroke[] }，各批草稿分开保存，
 *   切换批次再切回不丢；刷新 / 关页重开仍在。
 * - `weave-repair-signed:v1`：按批次签认的记录（整笔快照 + 实际补织格），
 *   供“查看已签”重开当时的布面与补织格。
 * - `weave-repair:session:v1`：上次所在批次 / 布面 / 视图（草稿或查看某条签认）。
 *
 * 读取一律做范围与类型归一化；损坏或越界条目静默丢弃，不阻塞校样。
 */

const DRAFTS_KEY = 'weave-repair-drafts:v1';
const SIGNED_KEY = 'weave-repair-signed:v1';
const SESSION_KEY = 'weave-repair:session:v1';

const MAX_STROKES_PER_BATCH = 4000;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function normalizeCell(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null;
  if (raw < 0 || raw >= CLOTH_CELLS) return null;
  if (!inActiveRegion(cellWarp(raw), cellWeft(raw))) return null;
  return raw;
}

function normalizeCells(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set<number>();
  for (const entry of raw) {
    const cell = normalizeCell(entry);
    if (cell !== null) set.add(cell);
  }
  return [...set].sort((a, b) => a - b);
}

function normalizeStroke(raw: unknown): Stroke | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (!isRepairBatch(item.batch)) return null;
  const cells = normalizeCells(item.cells);
  if (cells.length === 0) return null;
  const face: ClothFace = isClothFace(item.face) ? item.face : 'front';
  return {
    id: typeof item.id === 'string' && item.id ? item.id : createRepairId('stroke'),
    batch: item.batch,
    cells,
    face,
    createdAt: typeof item.createdAt === 'number' ? item.createdAt : 0,
    completedAt: typeof item.completedAt === 'number' ? item.completedAt : 0,
  };
}

function normalizeStrokeList(raw: unknown): Stroke[] {
  if (!Array.isArray(raw)) return [];
  const strokes: Stroke[] = [];
  for (const entry of raw) {
    const stroke = normalizeStroke(entry);
    if (stroke) strokes.push(stroke);
    if (strokes.length >= MAX_STROKES_PER_BATCH) break;
  }
  return strokes;
}

function normalizeSigned(raw: unknown): SignedRepair | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (!isRepairBatch(item.batch)) return null;
  const cells = normalizeCells(item.cells);
  if (cells.length === 0) return null;
  const face: ClothFace = isClothFace(item.face) ? item.face : 'front';
  return {
    id: typeof item.id === 'string' && item.id ? item.id : createRepairId('signed'),
    batch: item.batch,
    face,
    cells,
    strokes: normalizeStrokeList(item.strokes),
    signedAt: typeof item.signedAt === 'number' ? item.signedAt : 0,
  };
}

function emptyDrafts(): Record<RepairBatch, Stroke[]> {
  return { A: [], B: [] };
}

export function loadDrafts(): Record<RepairBatch, Stroke[]> {
  const drafts = emptyDrafts();
  const store = storage();
  if (!store) return drafts;
  try {
    const raw = store.getItem(DRAFTS_KEY);
    if (!raw) return drafts;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return drafts;
    const record = parsed as Record<string, unknown>;
    drafts.A = normalizeStrokeList(record.A);
    drafts.B = normalizeStrokeList(record.B);
    return drafts;
  } catch {
    return drafts;
  }
}

export function persistDrafts(drafts: Record<RepairBatch, Stroke[]>): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(DRAFTS_KEY, JSON.stringify({ A: drafts.A, B: drafts.B }));
  } catch {
    // 配额 / 隐私模式下降级为内存态。
  }
}

export function loadSigned(): SignedRepair[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(SIGNED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const signed: SignedRepair[] = [];
    for (const entry of parsed) {
      const record = normalizeSigned(entry);
      if (record) signed.push(record);
    }
    return signed;
  } catch {
    return [];
  }
}

export function persistSigned(signed: SignedRepair[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(SIGNED_KEY, JSON.stringify(signed));
  } catch {
    // 同上。
  }
}

export function loadRepairSession(): RepairSession | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!isRepairBatch(parsed.batch)) return null;
    const face: ClothFace = isClothFace(parsed.face) ? parsed.face : 'front';
    const view = parsed.view === 'review' ? 'review' : 'draft';
    const reviewId =
      view === 'review' && typeof parsed.reviewId === 'string' ? parsed.reviewId : null;
    return {
      batch: parsed.batch,
      face,
      view,
      reviewId,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function persistRepairSession(session: RepairSession): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // 同上。
  }
}

export function createRepairId(prefix: string): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}
