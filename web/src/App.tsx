import { useEffect, useMemo, useRef, useState } from 'react';
import type { DiagramElement, FlowView, ReviewData } from '../../src/model/review';
import type { ChangeStatus } from '../../src/model/types';
import { api, type Target } from './api';
import { MermaidView } from './components/MermaidView';
import { DiffView, type DiffFocus } from './components/DiffView';
import { FunctionFlowPanel, type FlowOrigin } from './live/panels';
import { AiPanel } from './components/AiPanel';
import { Splitter } from './components/Splitter';
import { Badge, clamp, useStoredNumber } from './components/common';

type View = { kind: 'overview' } | { kind: 'modules' } | { kind: 'calls' } | { kind: 'file'; path: string } | { kind: 'flow'; routeId: string } | { kind: 'fnflow'; origin: FlowOrigin };

function Legend() {
  return (
    <div className="legend">
      <span><i className="sw added" /> added</span>
      <span><i className="sw removed" /> removed</span>
      <span><i className="sw modified" /> modified</span>
      <span><i className="sw context" /> context</span>
      <span className="muted">Click an element to see its code</span>
    </div>
  );
}

const DEFAULT_NAV = 280;
const MIN_MAIN = 320;
const defaultAside = () => Math.round(window.innerWidth * 0.38);

export function App() {
  const [data, setData] = useState<ReviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>({ kind: 'overview' });
  const [focus, setFocus] = useState<DiffFocus | null>(null);
  const [panel, setPanel] = useState<'diff' | 'ai'>('diff');
  const [language, setLanguage] = useState('English');
  const [notice, setNotice] = useState<string | null>(null);
  const [asideOpen, setAsideOpen] = useState(true);
  const [navWidth, setNavWidth] = useStoredNumber('codereviewer.navWidth', DEFAULT_NAV);
  const [asideWidth, setAsideWidth] = useStoredNumber('codereviewer.asideWidth', defaultAside());
  const dragFrom = useRef({ nav: navWidth, aside: asideWidth });

  useEffect(() => { api.review().then(setData).catch((e: Error) => setError(e.message)); }, []);

  const changedFiles = useMemo(() => new Set(data?.files.map((f) => f.path) ?? []), [data]);

  const aiTarget: Target = view.kind === 'file' ? { kind: 'file', path: view.path } : view.kind === 'flow' ? { kind: 'flow', routeId: view.routeId } : { kind: 'pr' };

  if (error) return <div className="error page">{error}</div>;
  if (!data) return <div className="page muted">Loading analysis…</div>;

  const openFile = (path: string) => {
    if (!data.diagrams.files[path]) { setNotice(`${path} is not changed in this PR`); return; }
    setView({ kind: 'file', path });
    setFocus({ path });
    setPanel('diff');
  };

  const onSelect = (el: DiagramElement) => {
    setNotice(null);
    if (el.type === 'node' && view.kind === 'modules' && el.file) return openFile(el.file);
    if (el.type === 'class' && el.file && el.file !== (view.kind === 'file' ? view.path : undefined)) {
      if (changedFiles.has(el.file)) return openFile(el.file);
    }
    if (!el.file) return;
    setFocus({ path: el.file, line: el.line, side: el.side, label: `${el.match} · ${el.file}${el.line ? `:${el.line}` : ''}` });
    setPanel('diff');
    setAsideOpen(true);
  };

  const flows = data.diagrams.flows;
  const changedFlows = flows.filter((f) => f.status !== 'unchanged');
  const counts = data.stats;

  return (
    <div
      className={asideOpen ? 'app' : 'app wide'}
      style={{ gridTemplateColumns: `${navWidth}px 6px minmax(${MIN_MAIN}px, 1fr) ${asideOpen ? `6px ${asideWidth}px` : '0px 44px'}` }}
    >
      <header>
        <div className="brand">CodeReViewer</div>
        <div className="refs">
          <code>{data.meta.baseRef}</code> ← <code>{data.meta.headRef}</code>
          {data.meta.title && <span className="title">{data.meta.title}</span>}
        </div>
        <div className="stats">
          <span className="added">+{counts.added}</span>
          <span className="modified">~{counts.modified}</span>
          <span className="removed">−{counts.removed}</span>
          <span className="muted">symbols · {data.files.length} files</span>
        </div>
      </header>

      <nav>
        <h4>Views</h4>
        <button className={view.kind === 'overview' ? 'active' : ''} onClick={() => setView({ kind: 'overview' })}>Overview</button>
        <button className={view.kind === 'modules' ? 'active' : ''} onClick={() => setView({ kind: 'modules' })}>Architecture (modules)</button>
        <button className={view.kind === 'calls' ? 'active' : ''} onClick={() => setView({ kind: 'calls' })}>Interactions (call graph)</button>

        <h4>Endpoints ({changedFlows.length} changed)</h4>
        {flows.map((f) => (
          <button key={f.routeId} className={view.kind === 'flow' && view.routeId === f.routeId ? 'active' : ''} onClick={() => setView({ kind: 'flow', routeId: f.routeId })}>
            <span className={`dot ${f.status}`} /> <span className="mono">{f.routeId}</span>
          </button>
        ))}
        {flows.length === 0 && <p className="muted small">No endpoints found</p>}

        <h4>Files</h4>
        {data.files.map((f) => (
          <button key={f.path} className={view.kind === 'file' && view.path === f.path ? 'active' : ''} disabled={!f.supported} title={f.supported ? f.path : 'unsupported language: diff only'}
            onClick={() => (f.supported ? openFile(f.path) : (setFocus({ path: f.path }), setPanel('diff')))}>
            <span className={`dot ${f.status === 'renamed' ? 'modified' : f.status}`} /> <span className="mono">{f.path}</span>
            <span className="delta"><span className="added">+{f.additions}</span> <span className="removed">−{f.deletions}</span></span>
          </button>
        ))}
      </nav>

      <Splitter
        area="s1"
        title="Drag to resize the sidebar (double-click to reset)"
        onDragStart={() => (dragFrom.current.nav = navWidth)}
        onDrag={(dx) => setNavWidth(clamp(dragFrom.current.nav + dx, 160, window.innerWidth - asideWidth - MIN_MAIN))}
        onReset={() => setNavWidth(DEFAULT_NAV)}
      />

      <main>
        {notice && <div className="notice" onClick={() => setNotice(null)}>{notice}</div>}
        {view.kind === 'overview' && <Overview data={data} onFlow={(id) => setView({ kind: 'flow', routeId: id })} onFile={openFile} onExplain={() => setPanel('ai')} />}
        {view.kind === 'modules' && (
          <section>
            <h2>Architecture: changed files and their direct dependencies</h2>
            <p className="muted">Actual imports, resolved by static analysis. Dashed arrows: removed imports.</p>
            <Legend />
            <MermaidView diagram={data.diagrams.moduleGraph} onSelect={onSelect} />
          </section>
        )}
        {view.kind === 'calls' && (
          <section>
            <h2>Interactions between components</h2>
            <p className="muted">Changed functions and methods, with their direct callers and callees.</p>
            <Legend />
            <MermaidView diagram={data.diagrams.callGraph} onSelect={onSelect} />
          </section>
        )}
        {view.kind === 'file' && (
          <section>
            <div className="row">
              <h2 className="mono">{view.path}</h2>
              <Badge status={data.files.find((f) => f.path === view.path)?.status ?? 'unchanged'} />
              <span className="spacer" />
              <button onClick={() => setPanel('ai')}>Explain this file</button>
            </div>
            <p className="muted">Functions and methods of the file (before ∪ after), who calls them and what they call in other files.</p>
            <Legend />
            <MermaidView diagram={data.diagrams.files[view.path]} onSelect={onSelect} />
          </section>
        )}
        {view.kind === 'fnflow' && (
          <section>
            <h2>Flow diagram</h2>
            <FunctionFlowPanel origin={view.origin} rev={0} onSelect={onSelect} />
          </section>
        )}
        {view.kind === 'flow' && <FlowSection flow={flows.find((f) => f.routeId === view.routeId)!} onSelect={onSelect} onExplain={() => setPanel('ai')} />}
      </main>

      {asideOpen ? (
        <Splitter
          area="s2"
          title="Drag to resize the code panel (double-click to reset)"
          onDragStart={() => (dragFrom.current.aside = asideWidth)}
          onDrag={(dx) => setAsideWidth(clamp(dragFrom.current.aside - dx, 280, window.innerWidth - navWidth - MIN_MAIN))}
          onReset={() => setAsideWidth(defaultAside())}
        />
      ) : <div style={{ gridArea: 's2' }} />}

      <aside>
        <div className="tabs">
          <button className="toggle" title={asideOpen ? 'Collapse panel' : 'Expand panel'} onClick={() => setAsideOpen((o) => !o)}>{asideOpen ? '⇥' : '⇤'}</button>
          <button className={panel === 'diff' ? 'active' : ''} onClick={() => setPanel('diff')}>Code / diff</button>
          <button className={panel === 'ai' ? 'active' : ''} onClick={() => setPanel('ai')}>AI explanation</button>
        </div>
        <div className="panel-body">
          {panel === 'diff' && (focus ? <DiffView focus={focus} onNavigate={(path, line, side) => { setFocus({ path, line, side }); setPanel('diff'); }} onFlow={(path, line, side) => setView({ kind: 'fnflow', origin: { path, line, side, n: Date.now() } })} /> : <p className="muted">Select a file or an element of a diagram.</p>)}
          {panel === 'ai' && <AiPanel target={aiTarget} language={language} setLanguage={setLanguage} />}
        </div>
      </aside>
    </div>
  );
}

function Overview({ data, onFlow, onFile, onExplain }: { data: ReviewData; onFlow: (id: string) => void; onFile: (p: string) => void; onExplain: () => void }) {
  const changedRoutes = data.routes.filter((r) => r.status !== 'unchanged');
  const changedSymbols = data.symbols.filter((s) => s.status !== 'unchanged' && (s.head ?? s.base)!.kind !== 'property');
  return (
    <section>
      <div className="row">
        <h2>Overview</h2>
        <span className="spacer" />
        <button onClick={onExplain}>Explain the PR with Claude</button>
      </div>
      <p className="muted mono small">{data.meta.repo} · {data.meta.baseSha.slice(0, 8)}..{data.meta.headSha.slice(0, 8)} · analyzer {data.meta.language}</p>

      <h3>Endpoints touched</h3>
      {changedRoutes.length === 0 && <p className="muted">No endpoint changed.</p>}
      <table>
        <tbody>
          {changedRoutes.map((r) => {
            const rt = r.head ?? r.base!;
            const clients = new Set([...r.clients.head, ...r.clients.base].map((c) => c.file));
            return (
              <tr key={r.id} onClick={() => onFlow(r.id)} className="clickable">
                <td><Badge status={r.status} /></td>
                <td className="mono">{r.id}</td>
                <td className="mono muted">{rt.file}:{rt.line}</td>
                <td className="muted">{clients.size ? `client: ${[...clients].join(', ')}` : 'no client in the repo'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h3>Changed symbols</h3>
      <table>
        <tbody>
          {changedSymbols.map((s) => {
            const sym = (s.head ?? s.base)!;
            return (
              <tr key={s.id} onClick={() => onFile(sym.file)} className="clickable">
                <td><Badge status={s.status} /></td>
                <td className="muted">{sym.kind}</td>
                <td className="mono">{sym.parent ? `${sym.parent.split('#').pop()}.` : ''}{sym.signature}</td>
                <td className="mono muted">{sym.file}:{sym.range.start}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function FlowSection({ flow, onSelect, onExplain }: { flow: FlowView; onSelect: (el: DiagramElement) => void; onExplain: () => void }) {
  return (
    <section>
      <div className="row">
        <h2 className="mono">{flow.routeId}</h2>
        <Badge status={flow.status} />
        <span className="spacer" />
        <button onClick={onExplain}>Explain this flow</button>
      </div>
      <p className="muted">Sequence client → route → handler → services, derived from the static call graph.</p>
      <Legend />
      <div className="compare">
        <div>
          <h3>Before the PR</h3>
          {flow.before ? <MermaidView diagram={flow.before} onSelect={onSelect} /> : <p className="muted">The endpoint did not exist.</p>}
        </div>
        <div>
          <h3>After the PR</h3>
          {flow.after ? <MermaidView diagram={flow.after} onSelect={onSelect} /> : <p className="muted">The endpoint is removed.</p>}
        </div>
      </div>
    </section>
  );
}
