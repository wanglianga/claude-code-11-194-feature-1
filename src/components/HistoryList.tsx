import { faceLabel } from '../weave/types';
import type { SignedMark } from '../weave/types';

interface HistoryListProps {
  marks: SignedMark[];
  lastSignedId: string | null;
  onOpenMark: (mark: SignedMark) => void;
}

/** 签认记录列表：点击任意一条可回到当时的批次、样号与布面位置。 */
export function HistoryList({ marks, lastSignedId, onOpenMark }: HistoryListProps) {
  return (
    <section className="history" aria-label="签认补织记录">
      <h2>
        签认记录
        <span className="history-count">{marks.length}</span>
      </h2>
      {marks.length === 0 ? (
        <p className="history-empty">尚无签认记录：开样 → 翻面核对 → 点选补织格 → 签认。</p>
      ) : (
        <ol id="history">
          {marks.map((mark, index) => (
            <li key={mark.id ?? `mark-${index}`} className={mark.id === lastSignedId ? 'history-item-last' : undefined}>
              <button
                type="button"
                data-mark-id={mark.id}
                onClick={() => onOpenMark(mark)}
                title={`回到 ${mark.batch} 批 ${mark.sample} 号 · ${faceLabel(mark.face)} · 经纱 ${mark.warp} · 纬纱 ${mark.weft}`}
              >
                <span className="history-text">
                  {mark.batch} 批 · {mark.sample} 号 · 经纱 {mark.warp} · 纬纱 {mark.weft}
                </span>
                <span className={`face-badge face-badge-${mark.face}`}>{faceLabel(mark.face)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
