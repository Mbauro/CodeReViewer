import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { ChangeStatus, CodeSymbol, ProjectModel } from '../model/types.js';
import type { AgentRun, Proposal } from '../model/proposal.js';
import { fulfilled, proposalPrompt } from './proposal.js';
import { startAgent } from './agentRun.js';
import type { Diagram, EdgeChange, FlowView, FunctionFlowView, SymbolChange } from '../model/review.js';
import { functionFlowView, type FunctionFlowOptions } from '../analysis/functionFlow.js';
import { EMPTY_IMPACT, type AgentInfo, type LiveEvent, type LiveState, type TimelineEntry } from '../model/live.js';
import { IncrementalAnalyzer, type UpdateResult } from '../languages/nodejs/incremental.js';
import { isSourcePath } from '../languages/nodejs/project.js';
import { compareEdges, compareSymbols } from '../analysis/compare.js';
import { changedUnits, computeImpact, fileOfId, unitHashes } from '../analysis/impact.js';
import { buildRouteViews } from '../analysis/routeViews.js';
import { graphEdges, graphFiles, graphRoutes } from '../analysis/fileGraph.js';
import { fileDiagram } from '../diagrams/functionGraph.js';
import { unifiedPatch } from './patch.js';
import { watchTree } from './watcher.js';
import type { HookEvent } from './hooks.js';
import { findNavigation, MEMORY_ROOT, memoryProject } from '../languages/nodejs/definition.js';
import type { CodeNavigation } from '../model/navigation.js';
import type { Project } from 'ts-morph';
import { dirtyFiles, gitHead, gitMoveSince, watchGitHead, type GitMove } from './gitMoves.js';

const DEBOUNCE_MS = 150;
const MAX_WAIT_MS = 1000;
const MAX_TIMELINE = 500;
const HOOK_WINDOW_MS = 3000;
const MAX_RUN_LOG = 300;
export const IMPACT_DEPTH = 6;

/** A proposal was confirmed while the agent is still working on the previous one. */
export class RunBusyError extends Error {}

interface Comparison {
  symbols: SymbolChange[];
  edges: EdgeChange[];
  flows: FlowView[];
}

/**
 * Follows a working tree while something edits it: compares the code as it is now with the code as it was when
 * the session started, and publishes each step (what was written, what changed, what depends on it) to subscribers.
 */
export class LiveSession {
  readonly token = randomBytes(24).toString('hex');
  private listeners = new Set<(e: LiveEvent) => void>();
  private pending = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private firstPendingAt = 0;
  private running: Promise<void> | null = null;
  private hooks: HookEvent[] = [];
  private stopWatching: (() => Promise<void>) | null = null;
  private stopWatchingGit: (() => void) | null = null;
  /** Commit the baseline was last reconciled with; null outside git */
  private head: string | null = null;
  private gitCheck = false;
  private current: LiveState;
  private comparison: Comparison;
  /** Text of non-source files is not tracked; this holds line counts of source files that differ from the baseline */
  private lineStats = new Map<string, { additions: number; deletions: number }>();
  /** The baseline as a project, built when a definition is first looked up in it */
  private baseProject: Project | null = null;
  private agent: { stop: () => void } | null = null;

  private constructor(
    private analyzer: IncrementalAnalyzer,
    private baseModel: ProjectModel,
    private baseText: Map<string, string>,
  ) {
    this.comparison = this.compare();
    this.current = {
      rev: 0, root: analyzer.root, startedAt: new Date().toISOString(),
      ...this.view(), impact: { ...EMPTY_IMPACT, maxDepth: IMPACT_DEPTH }, timeline: [],
    };
  }

  static async start(root: string, opts: { watch?: boolean } = {}): Promise<LiveSession> {
    const analyzer = await IncrementalAnalyzer.create(path.resolve(root));
    const baseModel = structuredClone(analyzer.model);
    const baseText = new Map(Object.keys(baseModel.modules).map((f) => [f, analyzer.text(f) ?? '']));
    const session = new LiveSession(analyzer, baseModel, baseText);
    session.head = await gitHead(analyzer.root);
    if (opts.watch !== false) {
      session.stopWatchingGit = await watchGitHead(analyzer.root, () => session.notifyGit());
      const watcher = watchTree(analyzer.root, (file) => session.notify([file]));
      session.stopWatching = watcher.close;
      await watcher.ready;
    }
    return session;
  }

  get root(): string { return this.current.root; }
  state(): LiveState { return this.current; }

  subscribe(fn: (e: LiveEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: LiveEvent) {
    for (const fn of this.listeners) fn(e);
  }

  /** Paths (repo-relative) that may have been written. Bursts are coalesced into one step. */
  notify(paths: string[]) {
    const now = Date.now();
    for (const p of paths) {
      if (!this.pending.has(p)) this.emit({ type: 'touch', path: p, at: new Date(now).toISOString(), agent: this.agentFor([p], now) });
      this.pending.add(p);
    }
    if (!this.firstPendingAt) this.firstPendingAt = now;
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, this.firstPendingAt + MAX_WAIT_MS - now));
    this.timer = setTimeout(() => void this.flush(), wait);
  }

  /** HEAD may have moved (checkout, pull, commit...): look at it even if no watched file changed. */
  notifyGit() {
    this.gitCheck = true;
    if (!this.timer) this.timer = setTimeout(() => void this.flush(), DEBOUNCE_MS);
  }

  /** Analyzes whatever is pending now; resolves when the session has caught up. */
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    while (this.running) await this.running;
    if (!this.pending.size && !this.gitCheck) return;
    const paths = [...this.pending];
    this.pending.clear();
    this.gitCheck = false;
    this.firstPendingAt = 0;
    this.running = this.step(paths).finally(() => { this.running = null; });
    await this.running;
    if (this.pending.size || this.gitCheck) await this.flush();
  }

  private async step(paths: string[]) {
    this.emit({ type: 'status', analyzing: true });
    let error: string | undefined;
    try {
      const before = unitHashes(this.analyzer.model);
      const res = await this.analyzer.update(paths);
      this.publish(paths, before, res, await this.absorbGitMove());
    } catch (err) {
      error = (err as Error).message;
    }
    this.emit({ type: 'status', analyzing: false, error });
  }

  /**
   * When git itself moved the tree (branch switch, pull, rebase...), the files it rewrote are not edits: they become
   * the new reference. Files that still differ from the new commit keep their baseline, so real edits stay visible.
   */
  private async absorbGitMove(): Promise<(GitMove & { absorbed: string[] }) | null> {
    const head = await gitHead(this.root);
    if (!head || !this.head || head === this.head) { this.head = head; return null; }
    const move = await gitMoveSince(this.root, this.head, head);
    this.head = head;
    if (!move) return null;
    const dirty = await dirtyFiles(this.root);
    const cur = this.analyzer.model;
    const absorbed: string[] = [];
    for (const file of move.files) {
      if (dirty.has(file) || !(this.baseModel.modules[file] || cur.modules[file])) continue;
      const text = this.analyzer.text(file);
      if (text === this.baseText.get(file)) continue;
      if (text === undefined) this.baseText.delete(file); else this.baseText.set(file, text);
      this.lineStats.delete(file);
      absorbed.push(file);
    }
    if (absorbed.length) { this.rebaseModel(); this.baseProject = null; }
    return { ...move, absorbed };
  }

  /** Baseline model = the current model, except for files that still differ from their baseline text. */
  private rebaseModel() {
    const old = this.baseModel;
    const next = structuredClone(this.analyzer.model);
    const keep = new Set([...new Set([...this.baseText.keys(), ...Object.keys(next.modules)])].filter((f) => this.baseText.get(f) !== this.analyzer.text(f)));
    if (keep.size) {
      const kept = (id: string) => keep.has(fileOfId(id));
      for (const f of keep) { if (old.modules[f]) next.modules[f] = old.modules[f]; else delete next.modules[f]; }
      for (const id of Object.keys(next.symbols)) if (kept(id)) delete next.symbols[id];
      for (const s of Object.values(old.symbols)) if (keep.has(s.file)) next.symbols[s.id] = s;
      for (const id of Object.keys(next.refs)) if (kept(id)) delete next.refs[id];
      for (const [id, u] of Object.entries(old.refs)) if (keep.has(u.file)) next.refs[id] = u;
      next.edges = [...next.edges.filter((e) => !kept(e.from)), ...old.edges.filter((e) => kept(e.from))];
      next.httpCalls = [...next.httpCalls.filter((h) => !keep.has(h.file)), ...old.httpCalls.filter((h) => keep.has(h.file))];
      next.routes = [...next.routes.filter((r) => !keep.has(r.file)), ...old.routes.filter((r) => keep.has(r.file))];
    }
    this.baseModel = next;
  }

  private publish(paths: string[], beforeHashes: Map<string, string>, res: UpdateResult, move: (GitMove & { absorbed: string[] }) | null) {
    // Source files count only if their text really changed; anything else written is reported as activity
    const written = new Set([...res.changed, ...res.added, ...res.removed]);
    const sourceWrites = paths.filter((p) => written.has(p));
    const otherWrites = paths.filter((p) => !isSourcePath(p));
    if (!sourceWrites.length && !otherWrites.length && !move?.absorbed.length) return;
    const absorbed = new Set(move?.absorbed);
    const touched = [...new Set([...sourceWrites, ...otherWrites, ...absorbed])];

    for (const f of sourceWrites) this.updateLineStats(f);
    this.comparison = this.compare();
    const view = this.view();

    // What git brought in is not this step's doing
    const stepUnits = changedUnits(beforeHashes, unitHashes(this.analyzer.model)).filter((id) => !absorbed.has(fileOfId(id)));

    const changedFiles = view.files.filter((f) => f.status !== 'unchanged').map((f) => f.path);
    const impact = computeImpact(this.baseModel, this.analyzer.model, { units: changedUnits(unitHashes(this.baseModel), unitHashes(this.analyzer.model)), files: changedFiles }, IMPACT_DEPTH);

    const now = Date.now();
    const rev = this.current.rev + 1;
    const entry: TimelineEntry = {
      rev, at: new Date(now).toISOString(), touched: [...touched].sort(),
      agent: this.agentFor(touched, now), git: move?.label,
      changed: Object.fromEntries(view.files.filter((f) => f.status !== 'unchanged').map((f) => [f.path, f.status])),
      impact: computeImpact(this.baseModel, this.analyzer.model, { units: stepUnits, files: sourceWrites.filter((f) => !absorbed.has(f)) }, IMPACT_DEPTH),
    };

    const prev = this.current;
    const prevFiles = new Map(prev.files.map((f) => [f.path, JSON.stringify(f)]));
    const prevEdges = new Map(prev.edges.map((e) => [e.id, JSON.stringify(e)]));
    const nextFilePaths = new Set(view.files.map((f) => f.path));
    const nextEdgeIds = new Set(view.edges.map((e) => e.id));
    this.current = { ...prev, rev, ...view, impact, timeline: [...prev.timeline, entry].slice(-MAX_TIMELINE) };
    this.refreshRun();
    this.emit({
      type: 'delta', rev,
      files: view.files.filter((f) => prevFiles.get(f.path) !== JSON.stringify(f)),
      removedFiles: [...prevFiles.keys()].filter((p) => !nextFilePaths.has(p)),
      edges: {
        upsert: view.edges.filter((e) => prevEdges.get(e.id) !== JSON.stringify(e)),
        remove: [...prevEdges.keys()].filter((id) => !nextEdgeIds.has(id)),
      },
      routes: view.routes, impact, entry,
    });
  }

  /** A tool call from Claude Code. Labels the step that wrote the same file, whichever of the two comes first. */
  hook(ev: HookEvent) {
    this.hooks = [...this.hooks.filter((h) => ev.at - h.at < 10_000), ev];
    const agent: AgentInfo = { tool: ev.tool, sessionId: ev.sessionId, phase: ev.phase };
    if (ev.phase === 'pre') {
      for (const p of ev.paths) this.emit({ type: 'touch', path: p, at: new Date(ev.at).toISOString(), agent });
      return;
    }
    const timeline = this.current.timeline;
    for (let i = timeline.length - 1; i >= 0; i--) {
      const entry = timeline[i];
      if (ev.at - Date.parse(entry.at) > HOOK_WINDOW_MS) break;
      if (entry.agent?.phase === 'post') continue;
      if (ev.paths.length ? !ev.paths.some((p) => entry.touched.includes(p)) : !!entry.agent) continue;
      const patched = { ...entry, agent };
      this.current = { ...this.current, timeline: timeline.map((e) => (e === entry ? patched : e)) };
      this.emit({ type: 'agent', rev: entry.rev, agent });
      break;
    }
  }

  private agentFor(paths: string[], now: number): AgentInfo | undefined {
    const recent = this.hooks.filter((h) => Math.abs(now - h.at) <= HOOK_WINDOW_MS).reverse();
    const hit = recent.find((h) => h.paths.some((p) => paths.includes(p))) ?? recent.find((h) => !h.paths.length);
    return hit && { tool: hit.tool, sessionId: hit.sessionId, phase: hit.phase };
  }

  /** What a proposal would tell the agent, for the code as it is now. Throws a ProposalError if it is not valid. */
  prompt(proposal: Proposal): string {
    return proposalPrompt(proposal, this.analyzer.model);
  }

  get model(): ProjectModel { return this.analyzer.model; }

  /** Hands a confirmed proposal to Claude Code, which edits the watched tree; its writes show up as ordinary steps. */
  startRun(proposal: Proposal): AgentRun {
    if (this.current.run?.status === 'running') throw new RunBusyError('The agent is still working on the previous proposal');
    const id = randomBytes(8).toString('hex');
    // Later rounds continue the conversation of the previous one, so the agent remembers what it did
    const resume = this.current.run?.sessionId;
    this.current = { ...this.current, runLog: [] };
    this.setRun({ id, status: 'running', startedAt: new Date().toISOString(), ops: proposal.ops, done: [], fromRev: this.current.rev });
    const mine = () => (this.current.run?.id === id ? this.current.run : null);
    this.agent = startAgent(this.root, this.prompt(proposal), resume, {
      onSession: (sessionId) => { const run = mine(); if (run) this.setRun({ ...run, sessionId }); },
      onOutput: (line) => {
        if (!mine()) return;
        this.current = { ...this.current, runLog: [...(this.current.runLog ?? []), line].slice(-MAX_RUN_LOG) };
        this.emit({ type: 'runOutput', runId: id, line });
      },
      onEnd: (result) => {
        const run = mine();
        if (!run) return;
        this.agent = null;
        // The last writes may still be waiting to be analyzed
        void this.flush().catch(() => {}).then(() => {
          const latest = mine();
          if (latest) this.setRun({ ...latest, ...result, endedAt: new Date().toISOString() });
        });
      },
    });
    return this.current.run!;
  }

  stopRun() {
    this.agent?.stop();
  }

  private setRun(run: AgentRun) {
    const done = run.ops.filter((op) => fulfilled(op, this.analyzer.model, run.ops)).map((op) => op.id);
    const next = { ...run, done };
    this.current = { ...this.current, run: next };
    this.emit({ type: 'run', run: next });
  }

  /** After a step: which proposed operations are in the code now. */
  private refreshRun() {
    const run = this.current.run;
    if (!run) return;
    const done = run.ops.filter((op) => fulfilled(op, this.analyzer.model, run.ops)).map((op) => op.id);
    if (done.join('\n') !== run.done.join('\n')) this.setRun(run);
  }

  private compare(): Comparison {
    const symbols = compareSymbols(this.baseModel, this.analyzer.model);
    const edges = compareEdges(this.baseModel, this.analyzer.model);
    return { symbols, edges, flows: buildRouteViews(this.baseModel, this.analyzer.model, symbols).flows };
  }

  private updateLineStats(file: string) {
    const p = unifiedPatch(file, this.baseText.get(file) ?? null, this.analyzer.text(file) ?? null);
    if (p) this.lineStats.set(file, { additions: p.additions, deletions: p.deletions });
    else this.lineStats.delete(file);
  }

  private view(): Pick<LiveState, 'files' | 'edges' | 'routes'> {
    const cur = this.analyzer.model;
    const files = graphFiles(this.baseModel, cur, this.comparison.symbols, (file) => {
      const status: ChangeStatus = !this.baseModel.modules[file] ? 'added' : !cur.modules[file] ? 'removed' : this.lineStats.has(file) ? 'modified' : 'unchanged';
      return { status, ...(this.lineStats.get(file) ?? { additions: 0, deletions: 0 }) };
    });
    return { files, edges: graphEdges(this.comparison.edges, this.baseModel, cur), routes: graphRoutes(this.baseModel, cur, this.comparison.flows) };
  }

  /** Diff of one file between the session start and now; null if it is unchanged or unknown. */
  diff(file: string, full = false): string | null {
    return unifiedPatch(file, this.baseText.get(file) ?? null, this.analyzer.text(file) ?? null, full ? 100_000 : 3)?.patch ?? null;
  }

  source(file: string, side: 'base' | 'head'): string | null {
    return (side === 'base' ? this.baseText.get(file) : this.analyzer.text(file)) ?? null;
  }

  /** Where a click on the name at a position leads: in the code as it is now, or (base) as it was at the session start. */
  navigation(file: string, side: 'base' | 'head', line: number, column: number): CodeNavigation | null {
    if (side === 'head') return this.analyzer.navigation(file, line, column);
    this.baseProject ??= memoryProject(this.baseText);
    return findNavigation(this.baseProject, MEMORY_ROOT, file, line, column);
  }

  /** Changed symbols and UML of one file, for drilling into a graph node. */
  fileView(file: string): { symbols: SymbolChange[]; uml: Diagram; all: CodeSymbol[] } | null {
    if (!this.baseModel.modules[file] && !this.analyzer.model.modules[file]) return null;
    return {
      all: Object.values(this.analyzer.model.symbols).filter((s) => s.file === file).sort((a, b) => a.range.start - b.range.start),
      symbols: this.comparison.symbols.filter((s) => (s.head ?? s.base)!.file === file && s.status !== 'unchanged'),
      uml: fileDiagram(file, this.comparison.symbols, this.comparison.edges),
    };
  }

  /** Calls made from the function around a line (or with a given id), now or (base) at the session start. */
  functionFlow(side: 'base' | 'head', at: { id?: string; file?: string; line?: number }, opts: FunctionFlowOptions): FunctionFlowView | null {
    return functionFlowView(side === 'base' ? this.baseModel : this.analyzer.model, this.comparison.symbols, side, at, opts);
  }

  flow(routeId: string): FlowView | null {
    return this.comparison.flows.find((f) => f.routeId === routeId) ?? null;
  }

  async close() {
    if (this.timer) clearTimeout(this.timer);
    this.agent?.stop();
    this.stopWatchingGit?.();
    await this.stopWatching?.();
    this.listeners.clear();
  }
}
