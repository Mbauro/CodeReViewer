import { useEffect, useState } from 'react';
import type { DiagramElement, FlowRow, FlowView } from '../../../src/model/review';
import type { ChangeStatus } from '../../../src/model/types';
import { api } from '../api';
import { MermaidView } from '../components/MermaidView';
import { Mark } from '../components/ui';

export function describeRoute(status: ChangeStatus, distance?: number): string {
  if (status === 'added') return 'New endpoint.';
  if (status === 'removed') return 'This endpoint was removed.';
  if (status === 'modified') return 'Same endpoint, but the code it runs has changed.';
  return distance === undefined ? 'Nothing it runs has changed.' : `Its own calls are the same, but it depends on code that changed, ${distance} ${distance === 1 ? 'step' : 'steps'} away.`;
}

export function useRouteFlow(routeId: string, rev: number) {
  const [flow, setFlow] = useState<FlowView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    api.liveFlow(routeId).then((f) => !cancelled && setFlow(f)).catch((e: Error) => !cancelled && setError(e.message));
    return () => { cancelled = true; };
  }, [routeId, rev]);
  return { flow: flow?.routeId === routeId ? flow : null, error };
}

function Lane({ title, rows, missing, onStep }: { title: string; rows?: FlowRow[]; missing: string; onStep: (row: FlowRow) => void }) {
  return (
    <section className="lane">
      <h3>{title}</h3>
      {!rows && <p className="muted">{missing}</p>}
      {rows?.length === 0 && <p className="muted">The handler could not be resolved by static analysis.</p>}
      {!!rows?.length && (
        <ol>
          {rows.map((r, i) => (
            <li key={i} style={{ marginLeft: Math.max(0, r.depth - 1) * 16 }}>
              <button type="button" className="item compact" disabled={!r.file} onClick={() => onStep(r)} title={r.file ? `${r.file}:${r.line}` : undefined}>
                <Mark small status={r.status} />
                <span className="grow">
                  <span className={`step-name${r.status === 'removed' ? ' struck' : ''}`}>{r.name}</span>
                  <span className="sub">{r.file}{r.when ? `, only ${r.when}` : ''}</span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** What an endpoint does before and after the change, as two lists of calls; the sequence diagrams are one click away. */
export function RouteFlow({ flow, error, labels, onOpen }: {
  flow: FlowView | null; error: string | null; labels: { before: string; after: string };
  onOpen: (path: string, line?: number, side?: 'base' | 'head') => void;
}) {
  const [diagrams, setDiagrams] = useState(false);
  if (error) return <div className="error">{error}</div>;
  if (!flow) return <p className="muted">Loading…</p>;
  const step = (side: 'base' | 'head') => (r: FlowRow) => onOpen(r.file!, r.line, side);
  const onDiagram = (el: DiagramElement) => { if (el.file) onOpen(el.file, el.line, el.side); };
  const both = flow.status !== 'unchanged';
  return (
    <div className="stack">
      <div className="lanes">
        {both && <Lane title={labels.before} rows={flow.rows.before} missing="This endpoint did not exist." onStep={step('base')} />}
        <Lane title={both ? labels.after : 'What it runs'} rows={flow.rows.after} missing="This endpoint no longer exists." onStep={step('head')} />
      </div>
      <div><button type="button" className="btn text" aria-expanded={diagrams} onClick={() => setDiagrams((d) => !d)}>{diagrams ? 'Hide sequence diagrams' : 'Show sequence diagrams'}</button></div>
      {diagrams && both && flow.before && <section><h3>{labels.before}</h3><MermaidView diagram={flow.before} onSelect={onDiagram} /></section>}
      {diagrams && flow.after && <section><h3>{labels.after}</h3><MermaidView diagram={flow.after} onSelect={onDiagram} /></section>}
    </div>
  );
}
