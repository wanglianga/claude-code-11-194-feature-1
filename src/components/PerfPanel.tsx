import { useSyncExternalStore } from 'react';
import { proofMetrics } from '../weave/metrics';

/**
 * 页面内的验收指标面板：把题目要求记录的三项处理量直接显示在界面上，
 * 数据全部来自 window.__WEAVE_PROOF__ 同一指标单例。
 */
export function PerfPanel() {
  useSyncExternalStore(proofMetrics.subscribe, proofMetrics.getVersion);
  const state = proofMetrics.getState();
  const lastFlip = state.flips[state.flips.length - 1];
  const maxFlipMs = state.flips.reduce((max, flip) => Math.max(max, flip.paintMs), 0);

  return (
    <details className="perf-panel" id="perf-panel">
      <summary>校样性能记录（验收指标）</summary>
      <dl className="perf-grid">
        <div>
          <dt>首帧前准备纹样格数</dt>
          <dd data-perf="cells-prepared">{state.cellsPreparedBeforeFirstClickable || '—'}</dd>
        </div>
        <div>
          <dt>每次翻面重新处理格数</dt>
          <dd data-perf="flip-cells">{lastFlip ? lastFlip.cells : '—'}</dd>
        </div>
        <div>
          <dt>已翻面次数</dt>
          <dd data-perf="flip-count">{state.flips.length}</dd>
        </div>
        <div>
          <dt>翻面绘制耗时（最近 / 最大，ms）</dt>
          <dd data-perf="flip-ms">
            {lastFlip ? `${lastFlip.paintMs.toFixed(1)} / ${maxFlipMs.toFixed(1)}` : '—'}
          </dd>
        </div>
        <div>
          <dt>同时保留已绘像素数</dt>
          <dd data-perf="retained-pixels">{state.retainedPaintedPixels}</dd>
        </div>
        <div>
          <dt>首次可点耗时（页面时钟，ms）</dt>
          <dd data-perf="first-clickable-ms">{state.firstClickableMs?.toFixed(0) ?? '—'}</dd>
        </div>
      </dl>
    </details>
  );
}
