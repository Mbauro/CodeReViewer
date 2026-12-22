import { useEffect, useMemo, useState } from 'react';
import type { DiagramElement, SymbolChange } from '../../../src/model/review';
import { api } from '../api';
import { DiffView, type DiffFocus } from '../components/DiffView';
import { Mark, splitPath, Tabs } from '../components/ui';
import { describeFile, neighbours, type FileContext } from './describe';
import { FileDiagram, FunctionFlowPanel, type FlowOrigin } from './panels';

export type FileTab = 'overview' | 'code' | 'functions';

function FileLinks({ title, paths, ctx, onOpen }: { title: string; paths: string[]; ctx: FileContext; onOpen: (path: string) => void }) {
  const [all, setAll] = useState(false);
  if (!paths.length) return null;
  const shown = all ? paths : paths.slice(0, 6);
  return (
    <section>
      <h3>{title}</h3>
      <div className="list">
        {shown.map((p) => {
          const { name, dir } = splitPath(p);
          return (
            <button key={p} type="button" className="item compact" onClick={() => onOpen(p)} title={p}>
              <Mark small status={ctx.statuses[p] ?? 'unchanged'} distance={ctx.distances[p] || undefined} />
              <span className="grow ellipsis">{name}</span><span className="sub ellipsis">{dir}</span>
            </button>
          );
        })}
      </div>
      {paths.length > shown.length && <button type="button" className="btn text" onClick={() => setAll(true)}>Show all {paths.length}</button>}
    </section>
  );
}

function Overview({ path, rev, ctx, onOpen, onSymbol }: { path: string; rev: number; ctx: FileContext; onOpen: (path: string) => void; onSymbol: (s: SymbolChange) => void }) {
  const [symbols, setSymbols] = useState<{ path: string; list: SymbolChange[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    // Files outside the graph (documentation, configuration) have no symbols
    api.liveFile(path).then((v) => v.symbols, () => []).then((list) => { if (!cancelled) setSymbols({ path, list }); });
    return () => { cancelled = true; };
  }, [path, rev]);
  const { uses, usedBy } = useMemo(() => neighbours(path, ctx), [path, ctx]);
  const changed = symbols?.path === path ? symbols.list.filter((s) => (s.head ?? s.base)!.kind !== 'property') : [];
  const affected = Object.entries(ctx.symbolDistances).filter(([id, d]) => d > 0 && id.startsWith(`${path}#`)).sort((a, b) => a[1] - b[1]);
  return (
    <div className="stack">
      <p className="lead">{describeFile(path, ctx)}</p>
      {changed.length > 0 && (
        <section>
          <h3>What changed</h3>
          <div className="list">
            {changed.map((s) => {
              const sym = (s.head ?? s.base)!;
              return (
                <button key={s.id} type="button" className="item compact" onClick={() => onSymbol(s)} title={`${sym.signature} — line ${sym.range.start}`}>
                  <Mark small status={s.status} />
                  <span className="grow mono ellipsis">{sym.parent ? `${sym.parent.split('#').pop()}.` : ''}{sym.name}{sym.kind === 'function' || sym.kind === 'method' ? '()' : ''}</span>
                  <span className="sub">{sym.kind}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      {affected.length > 0 && (
        <section>
          <h3>Affected here</h3>
          <div className="list">
            {affected.map(([id, d]) => <div key={id} className="item compact static"><Mark small status="unchanged" distance={d} /><span className="grow mono ellipsis">{id.slice(path.length + 1)}</span></div>)}
          </div>
        </section>
      )}
      <FileLinks title="Used by" paths={usedBy} ctx={ctx} onOpen={onOpen} />
      <FileLinks title="Uses" paths={uses} ctx={ctx} onOpen={onOpen} />
    </div>
  );
}

/** Everything about one file: why it matters, its code, its functions. */
export function FileDetails({ path, rev, ctx, tab, onTab, focus, origin, onOrigin, onOpen }: {
  path: string; rev: number; ctx: FileContext;
  tab: FileTab; onTab: (t: FileTab) => void;
  focus: DiffFocus | null;
  /** Function whose flow diagram is open in the Functions tab */
  origin: FlowOrigin | null; onOrigin: (o: FlowOrigin | null) => void;
  onOpen: (path: string, line?: number, side?: 'base' | 'head') => void;
}) {
  const analyzed = ctx.files.some((f) => f.path === path);
  const shown = analyzed ? tab : 'code';
  const onDiagram = (el: DiagramElement) => { if (el.file) onOpen(el.file, el.line, el.side); };
  return (
    <>
      {analyzed && <Tabs label="File details" value={shown} onChange={onTab} tabs={[{ id: 'overview', label: 'Overview' }, { id: 'code', label: 'Code' }, { id: 'functions', label: 'Functions' }]} />}
      <div className={`details-body${shown === 'code' ? ' flush' : ''}`}>
        {shown === 'overview' && <Overview path={path} rev={rev} ctx={ctx} onOpen={onOpen} onSymbol={(s) => onOpen(path, (s.head ?? s.base)!.range.start, s.head ? 'head' : 'base')} />}
        {shown === 'code' && (
          <DiffView bare focus={focus?.path === path ? { ...focus, rev } : { path, rev }} onNavigate={onOpen}
            onFlow={analyzed ? (p, line, side) => { onOrigin({ path: p, line, side, n: Date.now() }); onTab('functions'); } : undefined} />
        )}
        {shown === 'functions' && (origin
          ? <><button type="button" className="btn text" onClick={() => onOrigin(null)}>All functions of the file</button><FunctionFlowPanel origin={origin} rev={rev} onSelect={onDiagram} /></>
          : <FileDiagram path={path} rev={rev} onSelect={onDiagram} />)}
      </div>
    </>
  );
}
