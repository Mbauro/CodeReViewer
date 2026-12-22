import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComparisonView, CompareRefs, CompareSelection, PullRequestOption } from '../../../src/model/compare';
import type { AgentRun, RunLine } from '../../../src/model/proposal';
import type { FlowRow, FlowView } from '../../../src/model/review';
import type { ChangeStatus } from '../../../src/model/types';
import { api, type Target } from '../api';
import { AiPanel } from '../components/AiPanel';
import { DiffView, type DiffFocus } from '../components/DiffView';
import { Icon } from '../components/icons';
import { DepthSelect, FilterChips, IconButton, Mark, Popover, splitPath, type Counts, type FilterKind } from '../components/ui';
import { embedded, toHost } from '../host';
import { ProjectGraph } from '../live/ProjectGraph';
import { useGraphEditor } from '../live/editor';
import { opFiles } from '../live/draft';
import { PlanPanel, RunCard } from '../live/ProposalBar';
import { Delta, FileName } from '../live/LiveApp';
import { describeFile, type FileContext } from '../live/describe';
import { FileDetails, type FileTab } from '../live/FileDetails';
import { describeRoute, RouteFlow, useRouteFlow } from '../live/RouteFlow';
import type { FlowOrigin } from '../live/panels';

const NO_PULSES = {};
const NO_OPS: never[] = [];
const NO_FILES: never[] = [];
const NO_EDGES: never[] = [];
const RUN_KEY = 'codereviewer.review.dismissedRun';
/** How often the progress of the agent is read */
const POLL_MS = 1000;
const NO_STEP = new Set<string>();
const FLOW_LABELS = { after: 'After', before: 'Before' };

/** What the main area shows */
type Shown = { kind: 'map' } | { kind: 'file'; path: string } | { kind: 'route'; id: string };
const MAP: Shown = { kind: 'map' };

/** What is being reviewed, whatever its commits are by now: the changes drawn on the graph belong to it. */
const sessionKey = (v: ComparisonView) => `${v.meta.repo}:${v.meta.pr ? `pr:${v.meta.pr}` : `${v.meta.baseRef}..${v.meta.headRef}`}`;

/** Reviews are remembered for these exact two versions of the code: new commits start a new one. */
const reviewKey = (v: ComparisonView) => `codereviewer.reviewed:${v.meta.repo}:${v.meta.baseSha}..${v.meta.headSha}`;
const loadReviewed = (key: string): Set<string> => {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
};

/** The deepest changed step says best what the endpoint does differently; a new call to untouched code does not count. */
function mainFile(flow: FlowView | null, statuses: Record<string, ChangeStatus>, fallback?: string): string | undefined {
  const changed = (rows?: FlowRow[]) => rows?.filter((r) => r.status !== 'unchanged' && r.file && (statuses[r.file] ?? 'unchanged') !== 'unchanged' && r.depth > 0).at(-1)?.file;
  return changed(flow?.rows.after) ?? changed(flow?.rows.before) ?? fallback;
}

export function CompareApp() {
  const [refs, setRefs] = useState<CompareRefs | null>(null);
  const [sel, setSel] = useState<CompareSelection | null>(null);
  const [view, setView] = useState<ComparisonView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Changes with every comparison shown, so panels reload */
  const [rev, setRev] = useState(0);
  const [shownItem, setShownItem] = useState<Shown>(MAP);
  const [tab, setTab] = useState<FileTab>('code');
  const [focus, setFocus] = useState<DiffFocus | null>(null);
  const [origin, setOrigin] = useState<FlowOrigin | null>(null);
  /** File picked from the steps of the endpoint, shown under them */
  const [codePath, setCodePath] = useState<string | null>(null);
  const [explaining, setExplaining] = useState(false);
  const [reviewed, setReviewed] = useState<Set<string>>(new Set());
  const [depth, setDepth] = useState(3);
  const [filter, setFilter] = useState<FilterKind | null>(null);
  const [wholeProject, setWholeProject] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [relayout, setRelayout] = useState(0);
  const [prOpen, setPrOpen] = useState(false);
  const [language, setLanguage] = useState('English');
  /** File being edited on the graph; null = the list of the changes drawn */
  const [editPath, setEditPath] = useState<string | null>(null);
  const [agent, setAgent] = useState<{ run?: AgentRun; log: RunLine[] }>({ log: [] });
  const [dismissedRun, setDismissedRun] = useState(() => localStorage.getItem(RUN_KEY));
  /** Changes when a comparison has been loaded, or could not be */
  const [settled, setSettled] = useState(0);
  const session = useRef<string | null>(null);
  /** Runs seen working, whose result is not in a comparison yet */
  const followed = useRef(new Set<string>());
  const request = useRef(0);
  const codeRef = useRef<HTMLElement>(null);

  const baseKey = refs ? `codereviewer.base:${refs.repo}` : '';

  useEffect(() => {
    api.compareRefs().then((r) => {
      setRefs(r);
      const init = r.initial;
      if (init.kind === 'pr' || init.base) return setSel(init);
      // No base on the command line: the one used last time in this repository, else the usual PR target
      const stored = localStorage.getItem(`codereviewer.base:${r.repo}`);
      const base = stored && r.branches.some((b) => b.name === stored) ? stored : r.defaultBase || init.head;
      setSel({ ...init, base });
    }).catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!sel) return;
    const mine = ++request.current;
    setLoading(true);
    setError(null);
    api.select(sel)
      .then((v) => {
        if (mine !== request.current) return;
        setView(v);
        setRev((n) => n + 1);
        setFocus(null);
        setOrigin(null);
        setCodePath(null);
        setExplaining(false);
        setReviewed(loadReviewed(reviewKey(v)));
        // The same review with newer code: stay where the user is
        const again = session.current === sessionKey(v);
        session.current = sessionKey(v);
        if (again) {
          setShownItem((cur) => (cur.kind === 'file' && ![...v.files, ...v.others].some((f) => f.path === cur.path) ? MAP : cur));
          return;
        }
        setAgent({ log: [] });
        setEditPath(null);
        setFilter(null);
        setCollapsed(new Set());
        // The review starts from the behavior that changed; without endpoints, from the map
        const first = v.routes.find((r) => r.status !== 'unchanged');
        setShownItem(first ? { kind: 'route', id: first.id } : MAP);
      })
      .catch((e: Error) => { if (mine === request.current) setError(e.message); })
      .finally(() => { if (mine === request.current) { setLoading(false); setSettled((n) => n + 1); } });
  }, [sel]);

  // The agent works on the files on disk: when it ends, the comparison is made again with them
  useEffect(() => {
    if (!view) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = () => api.run().then((next) => {
      if (stop) return;
      if (next.run?.status === 'running') {
        followed.current.add(next.run.id);
        setAgent(next);
        timer = setTimeout(read, POLL_MS);
      } else if (next.run && followed.current.delete(next.run.id)) setSel((s) => s && { ...s, uncommitted: true });
      else setAgent(next);
    }).catch(() => { if (!stop) timer = setTimeout(read, POLL_MS); });
    void read();
    return () => { stop = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled]);

  const { run } = agent;
  const pending = useMemo(() => (run?.status === 'running' ? run.ops.filter((o) => !run.done.includes(o.id)) : NO_OPS), [run]);
  const editor = useGraphEditor({ draftKey: view ? `codereviewer.review.draft:${sessionKey(view)}` : undefined, files: view?.files ?? NO_FILES, edges: view?.edges ?? NO_EDGES, pending });
  const { editing, drawn, ops: proposedOps } = editor;

  const toggleFolder = useCallback((folder: string) => {
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(folder)) next.add(folder);
      return next;
    });
  }, []);

  const within = useCallback((map: Record<string, number>) => Object.fromEntries(Object.entries(map).filter(([, d]) => d <= depth)), [depth]);
  const distances = useMemo(() => within(view?.impact.files ?? {}), [view, within]);
  const routeDistances = useMemo(() => within(view?.impact.routes ?? {}), [view, within]);
  const symbolDistances = useMemo(() => within(view?.impact.symbols ?? {}), [view, within]);
  const statuses = useMemo(() => Object.fromEntries((view?.files ?? []).map((f) => [f.path, f.status])), [view]);
  const shown = useMemo(() => {
    const { files, edges } = drawn;
    if (wholeProject) return { files, edges };
    const proposed = new Set(proposedOps.flatMap(opFiles));
    const keep = new Set(files.filter((f) => f.status !== 'unchanged' || distances[f.path] !== undefined || proposed.has(f.path)).map((f) => f.path));
    return { files: files.filter((f) => keep.has(f.path)), edges: edges.filter((e) => keep.has(e.from) && keep.has(e.to)) };
  }, [drawn, proposedOps, wholeProject, distances]);
  const ctx: FileContext = useMemo(() => ({ files: view?.files ?? [], edges: view?.edges ?? [], statuses, distances, symbolDistances }), [view, statuses, distances, symbolDistances]);
  const faded = useCallback((path: string) => {
    if (editing || !filter) return false;
    const status = statuses[path] ?? 'unchanged';
    return filter === 'impacted' ? status !== 'unchanged' || !distances[path] : status !== filter;
  }, [filter, editing, statuses, distances]);

  if (!refs || !sel) return <div className="page">{error ? <div className="error">{error}</div> : <span className="muted">Loading…</span>}</div>;

  const branchSel = sel.kind === 'branch' ? sel : null;
  const canStage = !!branchSel && branchSel.head === (refs.current ?? 'HEAD');
  const local = refs.branches.filter((b) => b.kind === 'local');
  const remote = refs.branches.filter((b) => b.kind === 'remote');
  const known = new Set(refs.branches.map((b) => b.name));
  const pendingWork = { staged: branchSel?.staged ?? true, uncommitted: branchSel?.uncommitted };
  const chooseHead = (head: string) => setSel({ kind: 'branch', head, base: branchSel?.base || localStorage.getItem(baseKey) || refs.defaultBase || head, ...pendingWork });
  const chooseBase = (base: string) => {
    localStorage.setItem(baseKey, base);
    setSel({ kind: 'branch', head: branchSel?.head ?? refs.current ?? 'HEAD', base, ...pendingWork });
  };

  const changedFiles = view?.files.filter((f) => f.status !== 'unchanged') ?? [];
  const others = view?.others ?? [];
  const counts: Counts = { added: 0, modified: 0, removed: 0, impacted: Object.values(distances).filter((d) => d > 0).length };
  for (const f of changedFiles) if (f.status !== 'unchanged') counts[f.status]++;
  const routes = view?.routes.filter((r) => r.status !== 'unchanged' || routeDistances[r.id] !== undefined) ?? [];

  // Changed line counts are part of the mark: staged changes move without a new commit
  const fileMark = (f: { path: string; additions: number; deletions: number }) => `file:${f.path}:${f.additions}:${f.deletions}`;
  const routeMark = (id: string) => `route:${id}`;
  const marks = [...routes.map((r) => routeMark(r.id)), ...changedFiles.map(fileMark), ...others.map(fileMark)];
  const doneCount = marks.filter((m) => reviewed.has(m)).length;
  const toggleReviewed = (mark: string) => {
    const next = new Set(reviewed);
    if (!next.delete(mark)) next.add(mark);
    setReviewed(next);
    if (view) localStorage.setItem(reviewKey(view), JSON.stringify([...next]));
  };

  const show = (item: Shown) => { setShownItem(item); setExplaining(false); setCodePath(null); setFocus(null); setOrigin(null); };
  const openFile = (path: string, line?: number, side?: 'base' | 'head') => {
    const same = shownItem.kind === 'file' && shownItem.path === path;
    if (!same) show({ kind: 'file', path });
    setFocus({ path, line, side, rev });
    if (line) setTab('code');
    else if (!same) setTab(changed(path) ? 'code' : 'overview');
  };
  const changed = (path: string) => (statuses[path] ?? 'unchanged') !== 'unchanged' || others.some((f) => f.path === path);
  /** A step of the endpoint opens its code under the steps, so before and after stay in sight */
  const openStep = (path: string, line?: number, side?: 'base' | 'head') => {
    setCodePath(path);
    setFocus({ path, line, side, rev });
    codeRef.current?.scrollIntoView({ block: 'nearest' });
  };
  const file = shownItem.kind === 'file' ? changedFiles.find((f) => f.path === shownItem.path) ?? others.find((f) => f.path === shownItem.path) : undefined;
  const mark = shownItem.kind === 'route' ? routeMark(shownItem.id) : file ? fileMark(file) : null;
  const aiTarget: Target = shownItem.kind === 'route' ? { kind: 'flow', routeId: shownItem.id } : shownItem.kind === 'file' ? { kind: 'file', path: shownItem.path } : { kind: 'pr' };
  const project = refs.repo.split('/').filter(Boolean).pop() ?? refs.repo;

  const toggleEditing = (on: boolean) => {
    editor.setEditing(on);
    setExplaining(false);
    setEditPath(null);
  };
  const showRun = run && (run.status === 'running' || dismissedRun !== run.id);
  const dismissRun = () => { if (run) { localStorage.setItem(RUN_KEY, run.id); setDismissedRun(run.id); } };
  const runCard = showRun && <RunCard run={run} log={agent.log} progress={false} onDismiss={dismissRun} onRestore={(ops) => { editor.drafting.restore(ops); editor.setProposing(true); }} />;
  // The page being read stays, with its code editable; the list of the changes is next to the map, or comes when done
  const onMap = shownItem.kind === 'map';
  const listing = editing ? onMap : editor.proposing && (editor.drafting.draft.ops.length > 0 || !!showRun);
  const editable = shownItem.kind !== 'file' || ctx.files.some((f) => f.path === shownItem.path);
  const blocked = view && !view.meta.checkedOut ? `Claude Code edits the files on disk, where ${view.meta.headRef} is not checked out. Check it out in a terminal, then select it again here.` : undefined;

  const actions = (
    <div className="actions">
      {!editing && <button type="button" className="btn tonal" aria-expanded={explaining} onClick={() => setExplaining((e) => !e)}><Icon name="spark" size={18} />Explain</button>}
      {editor.changesButton()}
      {view && (editable || editing) && editor.button(toggleEditing)}
      {!editing && mark && <button type="button" className={`btn ${reviewed.has(mark) ? 'outlined' : 'filled'}`} aria-pressed={reviewed.has(mark)} onClick={() => toggleReviewed(mark)}><Icon name="check" size={18} />{reviewed.has(mark) ? 'Reviewed' : 'Mark reviewed'}</button>}
    </div>
  );
  const explanation = explaining && view && <div className="explain"><AiPanel key={view.id} target={aiTarget} language={language} setLanguage={setLanguage} /></div>;
  const done = (m: string) => reviewed.has(m) && <span className="done" title="Reviewed"><Icon name="check" size={18} /></span>;

  return (
    <div className="m-app">
      <div className="m-content">
        <header className="top">
          {embedded
            ? <button type="button" className="project" title={`${refs.repo}\nOpen another project (⌘O)`} onClick={() => toHost({ app: 'codereviewer', type: 'open-project' })}><span className="ellipsis">{project}</span><Icon name="down" /></button>
            : <span className="project" title={refs.repo}><span className="ellipsis">{project}</span></span>}
          {sel.kind === 'pr' ? (
            <span className="pr-chip"><span className="ellipsis">#{sel.number} {view?.meta.pr === sel.number ? view.meta.title : ''}</span><IconButton icon="close" label="Back to choosing a branch" onClick={() => chooseHead(refs.current ?? 'HEAD')} />
              {view?.meta.pr === sel.number && view.meta.checkedOut && <label title="Adds what is on disk and not committed yet to the commits of the pull request"><input type="checkbox" checked={!!sel.uncommitted} onChange={(e) => setSel({ ...sel, uncommitted: e.target.checked })} /> With local changes</label>}
            </span>
          ) : (
            <div className="compare-bar">
              <select aria-label="Branch to review" value={sel.head} onChange={(e) => chooseHead(e.target.value)}>
                {!known.has(sel.head) && <option value={sel.head}>{sel.head}</option>}
                <optgroup label="Local">{local.map((b) => <option key={b.name} value={b.name}>{b.name}{b.name === refs.current ? ' (current)' : ''}</option>)}</optgroup>
                {remote.length > 0 && <optgroup label="Remote">{remote.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</optgroup>}
              </select>
              <label title="The changes are those made on the branch since it split from this one (as in a PR)">compared to
                <select value={sel.base} onChange={(e) => chooseBase(e.target.value)}>
                  {!known.has(sel.base) && <option value={sel.base}>{sel.base}</option>}
                  <optgroup label="Local">{local.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</optgroup>
                  {remote.length > 0 && <optgroup label="Remote">{remote.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}</optgroup>}
                </select>
              </label>
              {canStage && (
                <select aria-label="Changes not committed yet" title="What to add to the commits of the branch" value={sel.uncommitted ? 'all' : sel.staged ? 'staged' : 'none'}
                  onChange={(e) => setSel({ ...sel, staged: e.target.value !== 'none', uncommitted: e.target.value === 'all' })}>
                  <option value="none">Commits only</option>
                  <option value="staged">With staged files</option>
                  <option value="all">With all local changes</option>
                </select>
              )}
            </div>
          )}
          <span className="grow" />
          {loading && <span className="status">Analyzing…</span>}
          <button type="button" className="btn outlined" onClick={() => setPrOpen(true)}><Icon name="pullRequest" size={18} />Pull requests</button>
        </header>
        {error && <div className="error">{error}</div>}

        <div className={`m-body review${listing ? ' editing' : ''}${loading ? ' busy' : ''}`}>
          {!listing && <nav className="side" aria-label="What to review">
            <header className="panel-title"><h1>What changes</h1><p>{marks.length ? `${doneCount} of ${marks.length} reviewed` : view ? 'No changes between these versions' : 'Analyzing the comparison…'}</p></header>
            {runCard}
            <div className="list">
              <button type="button" className="item" aria-pressed={shownItem.kind === 'map'} onClick={() => show(MAP)}><span className="mark unchanged"><Icon name="map" size={16} /></span><span className="grow">Impact map</span></button>
            </div>
            {routes.length > 0 && <h2>Endpoints</h2>}
            <div className="list">
              {routes.map((r) => (
                <button key={r.id} type="button" className="item" aria-pressed={shownItem.kind === 'route' && shownItem.id === r.id} onClick={() => show({ kind: 'route', id: r.id })}>
                  <Mark status={r.status} distance={routeDistances[r.id]} /><span className="grow break">{r.id}</span>{done(routeMark(r.id))}
                </button>
              ))}
            </div>
            {changedFiles.length > 0 && <h2>Files</h2>}
            <div className="list">
              {changedFiles.map((f) => (
                <button key={f.path} type="button" className="item" title={f.path} aria-pressed={shownItem.kind === 'file' && shownItem.path === f.path} onClick={() => openFile(f.path)}>
                  <Mark status={f.status} /><FileName path={f.path} />{done(fileMark(f)) || <Delta file={f} />}
                </button>
              ))}
            </div>
            {others.length > 0 && <h2 title="Not analyzed (documentation, configuration…): diff only">Other files</h2>}
            <div className="list">
              {others.map((f) => (
                <button key={f.path} type="button" className="item" title={f.path} aria-pressed={shownItem.kind === 'file' && shownItem.path === f.path} onClick={() => openFile(f.path)}>
                  <Mark status={f.status} /><FileName path={f.path} />{done(fileMark(f)) || <Delta file={f} />}
                </button>
              ))}
            </div>
          </nav>}

          {onMap && (
            <main className="surface graph-card">
              <div className="graph-bar">
                {editing ? <span className="hint">{editor.hint}</span> : <FilterChips counts={counts} value={filter} onChange={setFilter} />}
                <span className="grow" />
                <DepthSelect value={depth} max={view?.impact.maxDepth ?? 0} onChange={setDepth} />
                {editing ? editor.button(toggleEditing) : actions}
                <Popover icon="tune" label="View options">
                  <label><input type="checkbox" checked={wholeProject} onChange={(e) => setWholeProject(e.target.checked)} /> Show the whole project</label>
                  <button type="button" className="btn text" onClick={() => setRelayout((n) => n + 1)}>Rearrange the graph</button>
                </Popover>
              </div>
              {explanation}
              <div className="graph-wrap">
                {!loading && view && !wholeProject && shown.files.length === 0 && (
                  <div className="graph-empty"><p>No source file differs between {view.meta.baseRef} and {view.meta.headRef}{view.meta.uncommitted ? ', local changes included' : view.meta.staged ? ', staged files included' : ''}.</p><button type="button" className="btn tonal" onClick={() => setWholeProject(true)}>Show the whole project</button></div>
                )}
                <ProjectGraph
                  arrange={wholeProject ? 'folders' : 'impact'} files={shown.files} edges={shown.edges} autoFit={!wholeProject} statuses={statuses} distances={distances} faded={faded}
                  pulses={NO_PULSES} stepped={NO_STEP} selected={editing ? editor.linkFrom ?? editPath : null} collapsed={collapsed} onToggleFolder={toggleFolder}
                  onSelect={(path) => { if (!editing) openFile(path); else if (editor.pick(path)) return false; else setEditPath(path); }} focus={null} relayout={relayout} {...editor.graph}
                />
              </div>
              {editor.toolbar}
            </main>
          )}
          {shownItem.kind === 'route' && view && (
            <RouteReview key={`${view.id}:${shownItem.id}`} id={shownItem.id} rev={rev} statuses={statuses} actions={actions} explanation={explanation} onStep={openStep}
              description={describeRoute(view.routes.find((r) => r.id === shownItem.id)?.status ?? 'unchanged', routeDistances[shownItem.id])}
              fallback={view.routes.find((r) => r.id === shownItem.id)?.file} codePath={codePath} focus={focus} onFile={openFile} codeEditor={editing ? (path) => editor.codeEditor(path, rev) : undefined} codeRef={codeRef}
              onFlow={(path, line, side) => { openFile(path); setOrigin({ path, line, side, n: Date.now() }); setTab('functions'); }} />
          )}
          {shownItem.kind === 'file' && view && (
            <main className="surface doc">
              <header className="doc-head"><div className="grow"><h2 className="break">{splitPath(shownItem.path).name}</h2><p className="muted break">{splitPath(shownItem.path).dir || 'project root'}{ctx.files.some((f) => f.path === shownItem.path) ? `. ${describeFile(shownItem.path, ctx)}` : ''}</p></div>{actions}</header>
              {explanation}
              {editing && editable ? editor.filePanel(shownItem.path, rev) : <FileDetails path={shownItem.path} rev={rev} ctx={ctx} tab={tab} onTab={setTab} focus={focus} origin={origin} onOrigin={setOrigin} onOpen={openFile} />}
            </main>
          )}
          {listing && (
            <aside className="surface panel" aria-label="Your changes">
              {editing && editPath
                ? (
                  <>
                    <header className="panel-head"><IconButton icon="back" label="Back" onClick={() => setEditPath(null)} /><FileName path={editPath} /></header>
                    {editor.filePanel(editPath, rev)}
                  </>
                ) : (
                  <div className="details-body">
                    {runCard}
                    {(!showRun || editor.drafting.draft.ops.length > 0) && (
                      <PlanPanel draft={editor.drafting.draft} busyAgent={run?.status === 'running'} blocked={blocked} onRemove={editor.drafting.remove} onNote={editor.drafting.setNote} onClear={editor.drafting.clear}
                        onSubmitted={() => { editor.drafting.clear(); setSettled((n) => n + 1); }} onClose={editing ? undefined : () => editor.setProposing(false)} />
                    )}
                  </div>
                )}
            </aside>
          )}
        </div>
      </div>

      {editor.dialog}
      {prOpen && <PullRequestPicker current={sel.kind === 'pr' ? sel.number : undefined} onClose={() => setPrOpen(false)} onPick={(n) => { setPrOpen(false); setSel({ kind: 'pr', number: n }); }} />}
    </div>
  );
}

/** One endpoint: what it did, what it does now, and the code that makes the difference. */
function RouteReview({ id, rev, statuses, description, fallback, actions, explanation, codePath, focus, codeRef, codeEditor, onStep, onFile, onFlow }: {
  id: string; rev: number; statuses: Record<string, ChangeStatus>; description: string; fallback?: string;
  actions: React.ReactNode; explanation: React.ReactNode;
  codePath: string | null; focus: DiffFocus | null; codeRef: React.RefObject<HTMLElement | null>;
  /** While editing: the code of a file, to be changed by typing */
  codeEditor?: (path: string) => React.ReactNode;
  onStep: (path: string, line?: number, side?: 'base' | 'head') => void;
  onFile: (path: string, line?: number, side?: 'base' | 'head') => void;
  onFlow: (path: string, line: number, side: 'base' | 'head') => void;
}) {
  const { flow, error } = useRouteFlow(id, rev);
  const path = codePath ?? (flow || error ? mainFile(flow, statuses, fallback) : undefined);
  return (
    <main className="surface doc">
      <header className="doc-head"><div className="grow"><h2 className="break">{id}</h2><p className="muted">{description}</p></div>{actions}</header>
      {explanation}
      <RouteFlow flow={flow} error={error} labels={FLOW_LABELS} onOpen={onStep} />
      {path && (
        <section ref={codeRef}>
          <div className="section-head"><h3 className="grow break">{path}</h3><button type="button" className="btn text" onClick={() => onFile(path)}>Open file</button></div>
          {codeEditor ? codeEditor(path) : <DiffView bare focus={focus?.path === path ? { ...focus, rev } : { path, rev }} onNavigate={onFile} onFlow={onFlow} />}
        </section>
      )}
    </main>
  );
}

function PullRequestPicker({ current, onPick, onClose }: { current?: number; onPick: (n: number) => void; onClose: () => void }) {
  const [prs, setPrs] = useState<PullRequestOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const load = useCallback(() => {
    setPrs(null);
    setError(null);
    api.pullRequests().then(setPrs).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const q = filter.trim().toLowerCase();
  const list = (prs ?? []).filter((p) => !q || `#${p.number} ${p.title} ${p.author} ${p.headRef}`.toLowerCase().includes(q));
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal" role="dialog" aria-label="Open pull requests" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Open pull requests{prs ? ` (${prs.length})` : ''}</h2>
          <span className="spacer" />
          <input autoFocus aria-label="Filter pull requests" placeholder="Filter by title, author, branch…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button type="button" className="btn text" onClick={load} title="Read the list from GitHub again">Refresh</button>
          <IconButton icon="close" label="Close" onClick={onClose} />
        </div>
        <div className="modal-body">
          {error && <div className="error">{error}</div>}
          {!prs && !error && <p className="muted">Reading the PRs from GitHub…</p>}
          {prs && list.length === 0 && <p className="muted">{prs.length ? 'No PR matches the filter.' : 'No open PR in this repository.'}</p>}
          {list.map((p) => (
            <button key={p.number} className={`pr-row${p.number === current ? ' active' : ''}`} onClick={() => onPick(p.number)}>
              <span className="pr-title">{p.title}{p.draft && <span className="badge">Draft</span>}</span>
              <span className="sub">#{p.number} by {p.author}, {p.headRef} into {p.baseRef}, updated {new Date(p.updatedAt).toLocaleDateString()}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
