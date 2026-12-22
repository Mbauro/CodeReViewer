import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChangeStatus } from '../../../src/model/types';
import { Icon, type IconName } from './icons';

export const STATUS_GLYPH: Record<ChangeStatus | 'renamed', string> = { added: '+', modified: '~', renamed: '~', removed: '−', unchanged: '' };

/** Round mark of a file, a function or an endpoint: how it changed or, if it did not, how far it is from a change. */
export function Mark({ status, distance, small }: { status: ChangeStatus | 'renamed'; distance?: number; small?: boolean }) {
  const impacted = status === 'unchanged' && distance !== undefined;
  return (
    <span className={`mark ${impacted ? 'impacted' : status}${small ? ' small' : ''}`} title={impacted ? `Not changed, ${distance} ${distance === 1 ? 'step' : 'steps'} from a change` : status}>
      {impacted ? distance : STATUS_GLYPH[status]}
    </span>
  );
}

export function IconButton({ icon, label, onClick, pressed, className = '' }: { icon: IconName; label: string; onClick: () => void; pressed?: boolean; className?: string }) {
  return <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}><Icon name={icon} /></button>;
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: Array<{ id: T; label: string; count?: number }>; value: T; onChange: (id: T) => void; label: string }) {
  return (
    <div className="m-tabs" role="group" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.id} type="button" aria-pressed={t.id === value} onClick={() => onChange(t.id)}>
          {t.label}{t.count !== undefined && <span className="count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Button that opens a small panel of options; a click outside or Esc closes it. */
export function Popover({ icon, label, children }: { icon: IconName; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="popover" ref={ref}>
      <button type="button" className="icon-btn" aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name={icon} /></button>
      {open && <div className="popover-body">{children}</div>}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="search">
      <Icon name="search" />
      <input type="search" value={value} placeholder={placeholder} aria-label={placeholder} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export type FilterKind = 'added' | 'modified' | 'removed' | 'impacted';
export type Counts = Record<FilterKind, number>;
const FILTER_LABEL: Record<FilterKind, string> = { added: 'Added', modified: 'Modified', removed: 'Removed', impacted: 'Affected' };

/** Counts of the changes that also act as filters: legend, summary and filter in one row. */
export function FilterChips({ counts, value, onChange }: { counts: Counts; value: FilterKind | null; onChange: (v: FilterKind | null) => void }) {
  return (
    <>
      {(Object.keys(FILTER_LABEL) as FilterKind[]).filter((k) => counts[k] > 0 || k === value).map((k) => (
        <button key={k} type="button" className="chip" aria-pressed={value === k} onClick={() => onChange(value === k ? null : k)}>
          <span className={`mark small ${k}`}>{k === 'impacted' ? '→' : STATUS_GLYPH[k]}</span>{FILTER_LABEL[k]} {counts[k]}
        </button>
      ))}
    </>
  );
}

export function DepthSelect({ value, max, onChange }: { value: number; max: number; onChange: (n: number) => void }) {
  const top = Math.max(max, value, 1);
  return (
    <label className="field" title="How far to follow dependencies from a change">
      Show impact up to
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        <option value={0}>changes only</option>
        {Array.from({ length: top }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} {n === 1 ? 'step' : 'steps'}</option>)}
      </select>
    </label>
  );
}

export const splitPath = (path: string) => {
  const cut = path.lastIndexOf('/');
  return { name: path.slice(cut + 1), dir: cut < 0 ? '' : path.slice(0, cut) };
};
