import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';

export interface RailItem { id: string; label: string; icon: IconName; disabled?: string }

/** Navigation rail on the left edge: the modes of the app. */
export function Rail({ items, value, onChange, children }: { items: RailItem[]; value: string; onChange: (id: string) => void; children?: ReactNode }) {
  return (
    <nav className="rail" aria-label="Modes">
      {items.map((i) => <RailButton key={i.id} item={i} active={i.id === value} onClick={() => onChange(i.id)} />)}
      {children && <div className="rail-end">{children}</div>}
    </nav>
  );
}

export function RailButton({ item, active, onClick }: { item: RailItem; active: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={active} disabled={!!item.disabled} title={item.disabled} onClick={onClick}>
      <span className="rail-icon"><Icon name={item.icon} /></span>{item.label}
    </button>
  );
}
