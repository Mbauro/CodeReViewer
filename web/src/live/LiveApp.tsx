import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeStatus } from '../../../src/model/types';
import type { ImpactSet, LiveRoute, TimelineEntry } from '../../../src/model/live';
import type { DiffFocus } from '../components/DiffView';
import { Splitter } from '../components/Splitter';
import { clamp, useStoredNumber } from '../components/common';
import { Icon, type IconName } from '../components/icons';
import { Rail } from '../components/Rail';
import { DepthSelect, FilterChips, IconButton, Mark, Popover, SearchBox, splitPath, Tabs, type Counts, type FilterKind } from '../components/ui';
import { embedded, onMessageFrom, toHost, type LiveMode } from '../host';
import { useLiveStore } from './store';
import { ProjectGraph } from './ProjectGraph';
import { ProposalPanel, type FlowOrigin } from './panels';
import type { FileContext } from './describe';
import { FileDetails, type FileTab } from './FileDetails';
import { describeRoute, RouteFlow, useRouteFlow } from './RouteFlow';
import { opFiles, overlay, useDraft } from './draft';
import { AskDialog, PlanPanel, RunCard, type Ask } from './ProposalBar';

const MIN_MAIN = 420;
const MIN_ASIDE = 320;
const AUTO_COLLAPSE_ABOVE = 150;
const DEFAULT_ASIDE = 420;
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

const SOURCE_FILE = /\.(tsx?|jsx?|mts|cts|mjs|cjs)$/;
const FLOW_LABELS = { after: 'Now', before: 'When the session started' };

/** What the side panel shows; `home` is the activity in Live and the plan in Plan */
type Shown = { kind: 'home' } | { kind: 'file'; path: string } | { kind: 'route'; id: string };
type HomeTab = 'activity' | 'files' | 'endpoints';
/** Tool of the Plan map */
type Tool = 'select' | 'link' | 'function';
const HOME: Shown = { kind: 'home' };
const NO_OPS: never[] = [];

const modeFromHash = (): LiveMode => (window.location.hash === '#plan' ? 'plan' : 'live');

export function LiveApp() {
  const store = useLiveStore();
  const state = store.state;
  const [mode, setModeState] = useState<LiveMode>(modeFromHash);
  const [shownItem, setShownItem] = useState<Shown>(HOME);
  const [homeTab, setHomeTab] = useState<HomeTab>('activity');
  const [tab, setTab] = useState<FileTab>('overview');
  const [focus, setFocus] = useState<DiffFocus | null>(null);
  const [origin, setOrigin] = useState<FlowOrigin | null>(null);
  const [depth, setDepth] = useState(3);
  const [scope, setScope] = useState<'session' | 'last'>('session');
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState<FilterKind | null>(null);
  const [query, setQuery] = useState('');
  /** Step being looked at; null = now */
  const [at, setAt] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string> | null>(null);
  /** In Live, the map of the whole project instead of what changed and what feels it */
  const [wholeProject, setWholeProject] = useState(false);
  const [relayout, setRelayout] = useState(0);
  const [asideOpen, setAsideOpen] = useState(true);
  const [asideWidth, setAsideWidth] = useStoredNumber('codereviewer.live.panelWidth', DEFAULT_ASIDE);
  const dragFrom = useRef(asideWidth);
  const [tool, setTool] = useState<Tool>('select');
  /** First end of the link being drawn with the Link tool */
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  /** Why the last link was not added */
  const [linkNote, setLinkNote] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [dismissedRun, setDismissedRun] = useState(() => localStorage.getItem('codereviewer.live.dismissedRun'));
  const drafting = useDraft(state?.root);
  const { draft, add: addOp, remove: removeOp } = drafting;
  const run = state?.run;
  const planning = mode === 'plan';
  const byImpact = !planning && !wholeProject;

  /** Switches mode here; `goTo` also tells the desktop window, which draws the navigation */
  const setMode = useCallback((m: LiveMode) => {
    setModeState(m);
    window.history.replaceState(null, '', m === 'plan' ? '#plan' : '#');
    setShownItem(HOME);
    setLinkFrom(null);
    setTool('select');
    setQuery('');
    if (m === 'plan') setAt(null);
  }, []);
  useEffect(() => {
    // A link or the address bar can switch mode without loading the page again
    const onHash = () => setMode(modeFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [setMode]);
  const goTo = (m: LiveMode) => { setMode(m); toHost({ app: 'codereviewer', type: 'mode', mode: m }); };
  useEffect(() => (embedded ? onMessageFrom(() => window.parent, (m) => { if (m.type === 'mode') setMode(m.mode === 'plan' ? 'plan' : 'live'); }) : undefined), [setMode]);

  // Drawn over the graph: what the agent has not done yet of the plan it is working on and, in Plan, the draft
  const proposedOps = useMemo(
    () => [...(run?.status === 'running' ? run.ops.filter((o) => !run.done.includes(o.id)) : NO_OPS), ...(planning ? draft.ops : NO_OPS)],
    [run, draft.ops, planning],
  );
  const drawn = useMemo(() => overlay(state?.files ?? [], state?.edges ?? [], proposedOps), [state?.files, state?.edges, proposedOps]);

  // Large projects start with folders closed; a folder opens when something inside it is written
  useEffect(() => {
    if (!state || collapsed) return;
    setCollapsed(new Set(state.files.length > AUTO_COLLAPSE_ABOVE ? state.files.map((f) => f.folder) : []));
  }, [state, collapsed]);
  useEffect(() => {
    const folder = store.lastTouch && state?.files.find((f) => f.path === store.lastTouch!.path)?.folder;
    if (folder !== undefined && folder !== null && collapsed?.has(folder)) setCollapsed(new Set([...collapsed].filter((f) => f !== folder)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.lastTouch?.n]);

  const toggleFolder = useCallback((folder: string) => {
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });
  }, []);

  const entry: TimelineEntry | undefined = useMemo(
    () => (at === null ? state?.timeline.at(-1) : state?.timeline.find((t) => t.rev === at)),
    [state, at],
  );
  const shownState = useMemo(() => {
    const none: ImpactSet = { maxDepth: 0, files: {}, symbols: {}, routes: {} };
    if (!state) return { statuses: {} as Record<string, ChangeStatus>, impact: none };
    if (at !== null) return { statuses: entry?.changed ?? {}, impact: entry?.impact ?? none };
    return {
      statuses: Object.fromEntries(state.files.map((f) => [f.path, f.status])),
      impact: scope === 'session' ? state.impact : entry?.impact ?? none,
    };
  }, [state, at, entry, scope]);
  const within = useCallback((map: Record<string, number>) => Object.fromEntries(Object.entries(map).filter(([, d]) => d <= depth)), [depth]);
  const distances = useMemo(() => within(shownState.impact.files), [shownState, within]);
  const routeDistances = useMemo(() => within(shownState.impact.routes), [shownState, within]);
  const symbolDistances = useMemo(() => within(shownState.impact.symbols), [shownState, within]);
  const stepped = useMemo(() => new Set(at !== null ? entry?.touched ?? [] : []), [at, entry]);
  const shown = useMemo(() => {
    if (!byImpact) return { files: drawn.files, edges: drawn.edges };
    const proposed = new Set(proposedOps.flatMap(opFiles));
    const keep = new Set(drawn.files.filter((f) => (shownState.statuses[f.path] ?? 'unchanged') !== 'unchanged' || distances[f.path] !== undefined || stepped.has(f.path) || proposed.has(f.path)).map((f) => f.path));
    return { files: drawn.files.filter((f) => keep.has(f.path)), edges: drawn.edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
  }, [byImpact, drawn, proposedOps, shownState, distances, stepped]);
  const q = query.trim().toLowerCase();
  const faded = useCallback((path: string) => {
    if (q && !path.toLowerCase().includes(q)) return true;
    if (planning || !filter) return false;
    const status = shownState.statuses[path] ?? 'unchanged';
    return filter === 'impacted' ? status !== 'unchanged' || !distances[path] : status !== filter;
  }, [q, filter, planning, shownState, distances]);
  const ctx: FileContext = useMemo(
    () => ({ files: drawn.files, edges: drawn.edges, statuses: shownState.statuses, distances, symbolDistances }),
    [drawn, shownState, distances, symbolDistances],
  );

  const filePaths = useMemo(() => new Set(drawn.files.map((f) => f.path)), [drawn]);
  const askRename = useCallback((path: string) => {
    if (drawn.marks[path]?.isNew) return; // a proposed file is renamed by proposing it again
    const current = draft.ops.find((o) => o.kind === 'renameFile' && o.path === path);
    setAsk({
      title: `Rename ${path}`, submit: 'Propose',
      fields: [{ key: 'to', label: 'New path', value: current?.kind === 'renameFile' ? current.to : path }],
      onSubmit: ({ to }) => {
        if (to === path) { if (current) removeOp(current.id); return; }
        if (!SOURCE_FILE.test(to) || to.startsWith('/') || to.split('/').some((s) => !s || s === '..' || s === '.')) return 'A path relative to the project is needed, with a source extension (.ts, .js…)';
        if (filePaths.has(to)) return `“${to}” already exists`;
        addOp({ kind: 'renameFile', path, to });
      },
    });
  }, [drawn, draft.ops, addOp, removeOp, filePaths]);
  const askNewFile = useCallback((folder: string) => {
    setAsk({
      title: 'New file', submit: 'Propose',
      fields: [
        { key: 'path', label: 'Path', value: folder === '.' ? '' : `${folder}/`, placeholder: 'src/services/audit.ts' },
        { key: 'description', label: 'What it is for', multiline: true, optional: true },
      ],
      onSubmit: ({ path, description }) => {
        if (!SOURCE_FILE.test(path) || path.startsWith('/') || path.split('/').some((s) => !s || s === '..' || s === '.')) return 'A path relative to the project is needed, with a source extension (.ts, .js…)';
        if (filePaths.has(path)) return `“${path}” already exists`;
        addOp({ kind: 'addFile', path, description: description || undefined });
      },
    });
  }, [addOp, filePaths]);
  const connect = useCallback((from: string, to: string) => {
    if (!state?.edges.some((e) => e.from === from && e.to === to)) addOp({ kind: 'addEdge', from, to });
  }, [state?.edges, addOp]);
  const dismissRun = useCallback(() => {
    if (!run) return;
    localStorage.setItem('codereviewer.live.dismissedRun', run.id);
    setDismissedRun(run.id);
  }, [run]);

  if (!state || !collapsed) return <div className="page muted">{store.connected ? 'Loading…' : 'Connecting to the live session…'}</div>;

  const rev = state.rev;
  const counts: Counts = { added: 0, modified: 0, removed: 0, impacted: 0 };
  for (const f of state.files) {
    const status = shownState.statuses[f.path] ?? 'unchanged';
    if (status !== 'unchanged') counts[status]++;
    else if (distances[f.path]) counts.impacted++;
  }
  const changedFiles = state.files.filter((f) => (shownState.statuses[f.path] ?? 'unchanged') !== 'unchanged');
  const routes = state.routes.filter((r) => r.status !== 'unchanged' || routeDistances[r.id] !== undefined);
  const selected = shownItem.kind === 'file' ? shownItem.path : null;

  const show = (item: Shown) => { setShownItem(item); setAsideOpen(true); };
  const openFile = (path: string, line?: number, side?: 'base' | 'head') => {
    if (path !== selected || line) setOrigin(null);
    setFocus({ path, line, side, rev });
    if (line) setTab('code');
    else if (path !== selected) setTab('overview');
    show({ kind: 'file', path });
  };
  const onGraphSelect = (path: string): boolean => {
    if (!planning || tool !== 'link') { openFile(path); return true; }
    setLinkNote(null);
    if (!linkFrom) setLinkFrom(path);
    else {
      if (state.edges.some((e) => e.from === linkFrom && e.to === path)) setLinkNote(`${splitPath(linkFrom).name} already uses ${splitPath(path).name}`);
      else if (linkFrom !== path) connect(linkFrom, path);
      setLinkFrom(null);
    }
    return false;
  };
  const pickTool = (t: Tool) => { setTool(t); setLinkFrom(null); setLinkNote(null); };
  const toolHint = tool === 'link'
    ? (linkFrom ? `Now select the file that ${splitPath(linkFrom).name} must use` : linkNote ?? 'Select the file that must use another one')
    : tool === 'function' ? 'Select the file that gets the new function' : 'Double-click a file to rename it, or drag from its right edge to link it';
  const showRun = run && (run.status === 'running' || dismissedRun !== run.id);
  const runCard = showRun && (
    <RunCard run={run} log={state.runLog ?? []} onDismiss={dismissRun} onRestore={(ops) => { drafting.restore(ops); if (!planning) goTo('plan'); }}>
      {planning && run.status === 'running' && <button type="button" className="btn tonal" onClick={() => goTo('live')}>Watch it live</button>}
    </RunCard>
  );
  const project = state.root.split('/').pop() ?? state.root;

  return (
    <div className="m-app">
      {!embedded && <Rail value={mode} onChange={(id) => setMode(id as LiveMode)} items={[{ id: 'live', label: 'Live', icon: 'live' }, { id: 'plan', label: 'Plan', icon: 'plan' }]} />}
      <div className="m-content">
        <header className="top">
          {embedded
            ? <button type="button" className="project" title={`${state.root}\nOpen another project (⌘O)`} onClick={() => toHost({ app: 'codereviewer', type: 'open-project' })}><span className="ellipsis">{project}</span><Icon name="down" /></button>
            : <span className="project" title={state.root}><span className="ellipsis">{project}</span></span>}
          <SearchBox value={query} onChange={setQuery} placeholder="Search files" />
          <span className="grow" />
          {!store.connected && <span className="status off">Disconnected, trying again…</span>}
          {store.connected && store.analyzing && <span className="status">Analyzing…</span>}
          {embedded && !planning && (
            <button type="button" className="btn outlined" title="Start again from the code as it is now (⇧⌘B)"
              onClick={() => { if (window.confirm('Start again from the code as it is now? The activity so far is cleared; your files and terminals are not touched.')) toHost({ app: 'codereviewer', type: 'new-baseline' }); }}>New baseline</button>
          )}
        </header>

        <div className="m-body" style={{ gridTemplateColumns: asideOpen ? `minmax(${MIN_MAIN}px, 1fr) 16px ${asideWidth}px` : 'minmax(0, 1fr)' }}>
          <main className="surface graph-card">
            <div className="graph-bar">
              {planning ? <span className="hint">{toolHint}</span> : <FilterChips counts={counts} value={filter} onChange={setFilter} />}
              <span className="grow" />
              {!planning && <DepthSelect value={depth} max={state.impact.maxDepth} onChange={setDepth} />}
              <Popover icon="tune" label="View options">
                {!planning && (
                  <>
                    <label><input type="checkbox" checked={wholeProject} onChange={(e) => setWholeProject(e.target.checked)} /> Show the whole project</label>
                    <label title="Centers the map on the file being written"><input type="checkbox" checked={follow} disabled={!wholeProject} onChange={(e) => setFollow(e.target.checked)} /> Follow the agent on the map</label>
                    <label><input type="checkbox" checked={scope === 'last'} disabled={at !== null} onChange={(e) => setScope(e.target.checked ? 'last' : 'session')} /> Impact of the last change only</label>
                  </>
                )}
                <button type="button" className="btn text" onClick={() => setRelayout((n) => n + 1)}>Rearrange the graph</button>
              </Popover>
              <IconButton icon="panel" label={asideOpen ? 'Hide the side panel' : 'Show the side panel'} pressed={asideOpen} onClick={() => setAsideOpen((o) => !o)} />
            </div>
            {at !== null && (
              <div className="notice"><span className="grow">You are looking at the change of {entry ? time(entry.at) : '—'}, with the impact of that step alone.</span><button type="button" className="btn text" onClick={() => setAt(null)}>Back to now</button></div>
            )}
            {store.error && <div className="error">Analysis failed: {store.error}</div>}
            <div className="graph-wrap">
              {byImpact && shown.files.length === 0 && (
                <div className="graph-empty">
                  <p>{at === null ? 'No changes yet. They appear here as soon as a file is written.' : 'This step did not touch any source file.'}</p>
                  <button type="button" className="btn tonal" onClick={() => setWholeProject(true)}>Show the whole project</button>
                </div>
              )}
              <ProjectGraph
                arrange={byImpact ? 'impact' : 'folders'} editing={planning} marks={drawn.marks} proposedEdges={drawn.proposedEdges} onConnect={connect} onRename={askRename} onAddFile={askNewFile}
                files={shown.files} edges={shown.edges} autoFit={byImpact} statuses={shownState.statuses} distances={distances} faded={faded}
                pulses={store.pulses} stepped={stepped} selected={linkFrom ?? selected} collapsed={collapsed} onToggleFolder={toggleFolder}
                onSelect={onGraphSelect} focus={follow && at === null && !planning ? store.lastTouch : null} relayout={relayout}
              />
            </div>
            {planning && (
              <div className="toolbar" role="group" aria-label="Tools">
                {([['select', 'select', 'Select'], ['link', 'link', 'Link'], ['function', 'function', 'Function']] as Array<[Tool, IconName, string]>).map(([id, icon, label]) => (
                  <button key={id} type="button" aria-pressed={tool === id} onClick={() => pickTool(id)}><Icon name={icon} />{label}</button>
                ))}
                <button type="button" onClick={() => askNewFile('.')}><Icon name="plus" />New file</button>
              </div>
            )}
          </main>

          {asideOpen && (
            <>
              <Splitter title="Drag to resize the panel (double-click to reset)"
                onDragStart={() => (dragFrom.current = asideWidth)}
                onDrag={(dx) => setAsideWidth(clamp(dragFrom.current - dx, MIN_ASIDE, window.innerWidth - MIN_MAIN - 120))}
                onReset={() => setAsideWidth(DEFAULT_ASIDE)} />
              <aside className="surface panel" aria-label="Details">
                {shownItem.kind === 'file' && (
                  <>
                    <PanelHeader path={shownItem.path} onBack={() => setShownItem(HOME)} additions={state.files.find((f) => f.path === shownItem.path)} />
                    {planning
                      ? <div className="details-body">{filePaths.has(shownItem.path) && <ProposalPanel key={`${shownItem.path}:${tool}`} addFirst={tool === 'function'} path={shownItem.path} rev={rev} isNew={!!drawn.marks[shownItem.path]?.isNew} ops={draft.ops} onAdd={drafting.add} onRemove={drafting.remove} onRenameFile={() => askRename(shownItem.path)} />}</div>
                      : drawn.marks[shownItem.path]?.isNew
                        ? <div className="details-body"><p className="lead">Claude Code has not created this file yet.</p></div>
                        : <FileDetails path={shownItem.path} rev={rev} ctx={ctx} tab={tab} onTab={setTab} focus={focus} origin={origin} onOrigin={setOrigin} onOpen={openFile} />}
                  </>
                )}
                {shownItem.kind === 'route' && <RoutePanel id={shownItem.id} rev={rev} route={state.routes.find((r) => r.id === shownItem.id)} distance={routeDistances[shownItem.id]} onBack={() => setShownItem(HOME)} onOpen={openFile} />}
                {shownItem.kind === 'home' && planning && (
                  <div className="details-body">
                    {runCard}
                    {(!showRun || draft.ops.length > 0) && <PlanPanel draft={draft} busyAgent={run?.status === 'running'} onRemove={drafting.remove} onNote={drafting.setNote} onClear={drafting.clear} onSubmitted={drafting.clear} />}
                  </div>
                )}
                {shownItem.kind === 'home' && !planning && (
                  <>
                    <header className="panel-title"><h1>Activity</h1><p>Compared with the code at {time(state.startedAt)}</p></header>
                    {runCard && <div className="panel-run">{runCard}</div>}
                    <Tabs label="Session" value={homeTab} onChange={setHomeTab} tabs={[{ id: 'activity', label: 'Steps' }, { id: 'files', label: 'Files', count: changedFiles.length }, { id: 'endpoints', label: 'Endpoints', count: routes.length }]} />
                    <div className="details-body">
                      {homeTab === 'activity' && <Steps timeline={state.timeline} depth={depth} at={at} onStep={setAt} onFile={openFile} />}
                      {homeTab === 'files' && (changedFiles.length === 0 ? <p className="muted">No source file has changed.</p> : (
                        <div className="list">
                          {changedFiles.map((f) => (
                            <button key={f.path} type="button" className="item" title={f.path} onClick={() => openFile(f.path)}>
                              <Mark status={shownState.statuses[f.path]} /><FileName path={f.path} />{at === null && <Delta file={f} />}
                            </button>
                          ))}
                        </div>
                      ))}
                      {homeTab === 'endpoints' && (routes.length === 0 ? <p className="muted">No endpoint is involved.</p> : (
                        <div className="list">
                          {routes.map((r) => (
                            <button key={r.id} type="button" className="item" onClick={() => show({ kind: 'route', id: r.id })}>
                              <Mark status={r.status} distance={routeDistances[r.id]} /><span className="grow break">{r.id}</span>
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </aside>
            </>
          )}
        </div>
      </div>
      {ask && <AskDialog ask={ask} onClose={() => setAsk(null)} />}
    </div>
  );
}

export function FileName({ path }: { path: string }) {
  const { name, dir } = splitPath(path);
  return <span className="grow two-lines"><span className="ellipsis">{name}</span><span className="sub ellipsis">{dir || 'project root'}</span></span>;
}

export function Delta({ file }: { file: { additions: number; deletions: number } }) {
  return <span className="sub nowrap">+{file.additions} −{file.deletions}</span>;
}

function PanelHeader({ path, onBack, additions }: { path: string; onBack: () => void; additions?: { additions: number; deletions: number } }) {
  const { name, dir } = splitPath(path);
  return (
    <header className="panel-head">
      <IconButton icon="back" label="Back" onClick={onBack} />
      <span className="grow two-lines" title={path}><h2 className="ellipsis">{name}</h2><span className="sub ellipsis">{dir || 'project root'}</span></span>
      {additions && additions.additions + additions.deletions > 0 && <Delta file={additions} />}
    </header>
  );
}

function RoutePanel({ id, rev, route, distance, onBack, onOpen }: { id: string; rev: number; route?: LiveRoute; distance?: number; onBack: () => void; onOpen: (path: string, line?: number, side?: 'base' | 'head') => void }) {
  const { flow, error } = useRouteFlow(id, rev);
  return (
    <>
      <header className="panel-head"><IconButton icon="back" label="Back" onClick={onBack} /><span className="grow two-lines"><h2 className="break">{id}</h2><span className="sub ellipsis">{route?.file}</span></span></header>
      <div className="details-body">
        <p className="lead">{describeRoute(route?.status ?? 'unchanged', distance)}</p>
        <RouteFlow flow={flow} error={error} labels={FLOW_LABELS} onOpen={onOpen} />
      </div>
    </>
  );
}

/** History of the session, newest first. A step opens to the files it wrote. */
function Steps({ timeline, depth, at, onStep, onFile }: { timeline: TimelineEntry[]; depth: number; at: number | null; onStep: (rev: number | null) => void; onFile: (path: string) => void }) {
  return (
    <div className="list">
      <button type="button" className="item" aria-pressed={at === null} onClick={() => onStep(null)}><span className="now-dot" /><span className="grow">Now</span></button>
      {timeline.length === 0 && <p className="muted">Waiting for the first change.</p>}
      {[...timeline].reverse().map((t) => {
        const affected = Object.entries(t.impact.files).filter(([f, d]) => d > 0 && d <= depth && !t.changed[f]).length;
        const first = t.touched[0];
        const who = t.git ? 'Files rewritten by git, now the baseline' : t.agent?.tool ?? 'File saved';
        return (
          <div key={t.rev}>
            <button type="button" className="item" aria-pressed={at === t.rev} onClick={() => onStep(t.rev)} title={t.git ?? t.touched.join('\n')}>
              {t.git ? <span className="mark unchanged"><Icon name="pullRequest" size={16} /></span> : <Mark status={t.changed[first] ?? 'unchanged'} />}
              <span className="grow two-lines">
                <span className="ellipsis">{t.git ? `git ${t.git.split(':')[0]}` : `${splitPath(first ?? '').name}${t.touched.length > 1 ? ` and ${t.touched.length - 1} more` : ''}`}</span>
                <span className="sub ellipsis">{who}{affected > 0 ? `, affects ${files(affected)}` : ''}</span>
              </span>
              <span className="sub">{time(t.at)}</span>
            </button>
            {at === t.rev && t.touched.length > 0 && (
              <div className="nested">{t.touched.map((p) => <button key={p} type="button" className="item compact" title={p} onClick={() => onFile(p)}><Mark small status={t.changed[p] ?? 'unchanged'} /><span className="grow ellipsis">{splitPath(p).name}</span><span className="sub ellipsis">{splitPath(p).dir}</span></button>)}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
