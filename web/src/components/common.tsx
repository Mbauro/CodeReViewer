import { useState } from 'react';
import type { ChangeStatus } from '../../../src/model/types';

export const STATUS_LABEL: Record<ChangeStatus | 'renamed', string> = {
  added: 'added', removed: 'removed', modified: 'modified', unchanged: 'unchanged', renamed: 'renamed',
};

export function Badge({ status }: { status: ChangeStatus | 'renamed' }) {
  return <span className={`badge ${status}`}>{STATUS_LABEL[status]}</span>;
}

export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), v));

/** Width remembered across reloads (localStorage of the local UI only). */
export function useStoredNumber(key: string, initial: number): [number, (v: number) => void] {
  const [value, setValue] = useState(() => {
    const stored = Number(localStorage.getItem(key));
    return Number.isFinite(stored) && stored > 0 ? stored : initial;
  });
  const set = (v: number) => {
    setValue(v);
    localStorage.setItem(key, String(Math.round(v)));
  };
  return [value, set];
}
