import { useState } from 'react';
import { RepairDesk } from '../repair/RepairDesk';

type DeskTab = 'proof' | 'repair';

/**
 * 校样台与补织描线的入口切换。
 *
 * 补织工作台在首次打开后一直挂载（仅切换可见性），因此切走再切回不丢草稿；
 * 首屏未打开时不创建 1200×800 布面，避免拖慢校样台首帧。
 */
export function DeskTabs({ proofDesk }: { proofDesk: React.ReactNode }) {
  const [tab, setTab] = useState<DeskTab>('proof');
  const [repairOpened, setRepairOpened] = useState(false);

  return (
    <div className="desk-shell">
      <nav className="desk-tabs" role="tablist" aria-label="校样工作台">
        <button
          id="tab-proof"
          type="button"
          role="tab"
          aria-selected={tab === 'proof'}
          className={`desk-tab${tab === 'proof' ? ' desk-tab-active' : ''}`}
          onClick={() => setTab('proof')}
        >
          织样校样
        </button>
        <button
          id="tab-repair"
          type="button"
          role="tab"
          aria-selected={tab === 'repair'}
          className={`desk-tab${tab === 'repair' ? ' desk-tab-active' : ''}`}
          onClick={() => {
            setRepairOpened(true);
            setTab('repair');
          }}
        >
          补织描线
        </button>
      </nav>

      <div className="desk-panel" role="tabpanel" hidden={tab !== 'proof'}>
        {proofDesk}
      </div>
      <div className="desk-panel" role="tabpanel" hidden={tab !== 'repair' || !repairOpened}>
        {repairOpened ? <RepairDesk /> : null}
      </div>
    </div>
  );
}
