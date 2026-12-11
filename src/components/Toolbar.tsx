import type { BatchId, Face, Pick } from '../weave/types';
import { SAMPLE_COUNT } from '../weave/types';

interface ToolbarProps {
  batch: BatchId;
  sample: number;
  face: Face;
  loading: boolean;
  canSign: boolean;
  cursor: Pick | null;
  onBatchChange: (batch: BatchId) => void;
  onSampleChange: (sample: number) => void;
  onFlip: () => void;
  onSign: () => void;
}

/** 顶部操作条：批次、样号、翻面、签认。保留修订前的元素 id 作为自动化契约。 */
export function Toolbar({
  batch,
  sample,
  face,
  loading,
  canSign,
  cursor,
  onBatchChange,
  onSampleChange,
  onFlip,
  onSign,
}: ToolbarProps) {
  return (
    <div className="toolbar" role="group" aria-label="校样操作">
      <label className="field" htmlFor="batch">
        <span className="field-label">批次</span>
        <select
          id="batch"
          value={batch}
          onChange={(event) => onBatchChange(event.target.value as BatchId)}
          aria-label="选择批次（A、B 为同款号的两次试织）"
        >
          <option value="A">A</option>
          <option value="B">B</option>
        </select>
      </label>

      <label className="field" htmlFor="sample">
        <span className="field-label">样号</span>
        <select
          id="sample"
          value={sample}
          onChange={(event) => onSampleChange(Number(event.target.value))}
          aria-label="选择样号（每批 12 张）"
        >
          {Array.from({ length: SAMPLE_COUNT }, (_, index) => (
            <option key={index + 1} value={index + 1}>
              {index + 1}
            </option>
          ))}
        </select>
      </label>

      <button
        id="flip"
        type="button"
        className="btn btn-secondary"
        onClick={onFlip}
        aria-pressed={face === 'back'}
        title="从右边翻布：左右换位，正反纱色切换"
      >
        翻面<span className="flip-hint">（{face === 'front' ? '现正面' : '现反面'}）</span>
      </button>

      <button
        id="sign"
        type="button"
        className="btn btn-primary"
        onClick={onSign}
        disabled={!canSign}
        title={
          !cursor
            ? '请先在织样上点选需要补织的格'
            : loading
              ? '织样画面尚未完整显示，不能签认'
              : '签认当前补织格（坐标为织样记录物理坐标）'
        }
      >
        签认补织
      </button>
    </div>
  );
}
