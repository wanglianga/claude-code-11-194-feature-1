import type { RefObject } from 'react';
import { markerCenterPercent } from '../weave/geometry';
import { GRID_HEIGHT, GRID_WIDTH } from '../weave/types';
import type { Face, SignedMark } from '../weave/types';
import type { Pick } from '../weave/types';

interface WeaveStageProps {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  face: Face;
  loading: boolean;
  error: string | null;
  cursor: Pick | null;
  visibleMarks: SignedMark[];
  onCanvasClick: (event: React.MouseEvent<HTMLCanvasElement>) => void;
  onRetry: () => void;
}

/**
 * 织样舞台：
 * - #weave 是唯一的图案画布，像素内容与 bin 记录严格对应（不含任何标记，
 *   便于自动化逐像素核对实际纹样）；
 * - 标记层是绝对定位的 DOM 圆点，按物理坐标 + 当前布面换算位置，
 *   pointer-events:none，不参与收点；
 * - 载入遮罩在请求未完成时盖住画布并拦截点击，杜绝旧图继续收点。
 */
export function WeaveStage({
  canvasRef,
  face,
  loading,
  error,
  cursor,
  visibleMarks,
  onCanvasClick,
  onRetry,
}: WeaveStageProps) {
  return (
    <div className="stage-wrap">
      <div className="stage" data-face={face}>
        <canvas
          id="weave"
          ref={canvasRef}
          width={GRID_WIDTH}
          height={GRID_HEIGHT}
          onClick={onCanvasClick}
          role="img"
          aria-label={`640×480 织样格画布，当前${face === 'back' ? '反面（左右镜像）' : '正面'}`}
        />

        <div className="marker-layer" aria-hidden="true">
          {visibleMarks.map((mark) => {
            const position = markerCenterPercent(mark.warp, mark.weft, face);
            return (
              <span
                key={mark.id}
                className="marker marker-signed"
                style={position}
                data-marker="signed"
                data-batch={mark.batch}
                data-sample={mark.sample}
                data-face={mark.face}
                data-warp={mark.warp}
                data-weft={mark.weft}
                title={`已签认 ${mark.batch} 批 ${mark.sample} 号 · 经纱 ${mark.warp} · 纬纱 ${mark.weft}`}
              />
            );
          })}
          {cursor && (
            <span
              className="marker marker-cursor"
              style={markerCenterPercent(cursor.warp, cursor.weft, face)}
              data-marker="cursor"
              data-batch={cursor.batch}
              data-sample={cursor.sample}
              data-face={cursor.face}
              data-warp={cursor.warp}
              data-weft={cursor.weft}
            />
          )}
        </div>

        {loading && (
          <div className="stage-veil" data-testid="loading-veil" role="status">
            <span className="veil-spinner" aria-hidden="true" />
            <span>织样载入中…</span>
          </div>
        )}

        {!loading && error && (
          <div className="stage-veil stage-veil-error" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-secondary" onClick={onRetry}>
              重新载入
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
