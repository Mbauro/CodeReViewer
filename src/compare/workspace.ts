import { createHash, randomUUID } from 'node:crypto';
import type { AgentRun, Proposal, RunLine } from '../model/proposal.js';
import type { ComparisonView, CompareRefs, CompareSelection } from '../model/compare.js';
import type { Diagram, FlowView, SymbolChange } from '../model/review.js';
import type { CodeSymbol } from '../model/types.js';
import { git } from '../git/exec.js';
import { workingTree } from '../git/snapshot.js';
import { isSourcePath } from '../languages/nodejs/project.js';
import { fulfilled, ProposalError, proposalPrompt } from '../live/proposal.js';
import { AgentRunner } from '../live/runner.js';
import { currentBranch, defaultBase, listBranches, resolvePullRequest, resolveRefs, type ResolvedRefs } from '../git/refs.js';
import { buildReview, type ReviewResult } from '../review.js';
import { changedUnits, computeImpact, unitHashes } from '../analysis/impact.js';
import { graphEdges, graphFiles, graphRoutes } from '../analysis/fileGraph.js';
import { fileDiagram } from '../diagrams/functionGraph.js';

const MAX_CACHED = 6;
export const IMPACT_DEPTH = 6;

/** The comparison as the project graph shows it: every source file, what changed, and what uses the changes. */
export function comparisonView(id: string, r: ReviewResult, checkedOut: boolean): ComparisonView {
  const stats = new Map(r.diffs.map((d) => [d.path, { status: d.status === 'renamed' ? ('modified' as const) : d.status, additions: d.additions, deletions: d.deletions }]));
  const files = graphFiles(r.base, r.head, r.data.symbols, (f) => stats.get(f));
  const inGraph = new Set(files.map((f) => f.path));
  return {
    id,
    meta: {
      repo: r.refs.repo, baseRef: r.refs.baseRef, headRef: r.refs.headRef, baseSha: r.refs.baseSha, headSha: r.refs.commit ?? r.refs.headSha,
      title: r.refs.title, staged: !!r.refs.staged, pr: r.refs.pr, uncommitted: !!r.refs.commit, checkedOut,
    },
    files,
    edges: graphEdges(r.data.edges, r.base, r.head),
    routes: graphRoutes(r.base, r.head, r.data.diagrams.flows),
    impact: computeImpact(r.base, r.head, {
      units: changedUnits(unitHashes(r.base), unitHashes(r.head)),
      files: files.filter((f) => f.status !== 'unchanged').map((f) => f.path),
    }, IMPACT_DEPTH),
    others: r.data.files.filter((f) => !inGraph.has(f.path)),
  };
}

/** What is being reviewed, whatever its commits are by now: runs of the agent belong to it. */
const sessionOf = (r: ResolvedRefs) => (r.pr ? `pr:${r.pr}` : `${r.baseRef}..${r.headRef}`);

/** A repository opened for browsing: builds comparisons on request and keeps the latest ones. */
export class Workspace {
  private cache = new Map<string, ReviewResult>();
  private latest: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private runners = new Map<string, AgentRunner>();

  constructor(readonly repo: string, private initial: CompareSelection, private remote = 'origin', private log: (m: string) => void = () => {}) {}

  async refs(): Promise<CompareRefs> {
    const [current, base, branches] = await Promise.all([currentBranch(this.repo), defaultBase(this.repo).catch(() => ''), listBranches(this.repo)]);
    return {
      repo: this.repo, current, defaultBase: base, initial: this.initial,
      branches: branches.map(({ name, kind, updatedAt }) => ({ name, kind, updatedAt })),
    };
  }

  /** Builds (or reuses) the comparison; one analysis at a time. */
  select(sel: CompareSelection): Promise<ComparisonView> {
    const run = this.queue.then(() => this.build(sel));
    this.queue = run.catch(() => {});
    return run;
  }

  private async build(sel: CompareSelection): Promise<ComparisonView> {
    let refs: ResolvedRefs;
    let checkedOut: boolean;
    if (sel.kind === 'pr') {
      refs = await resolvePullRequest(this.repo, sel.number, this.remote);
      checkedOut = await this.checkedOut(refs);
    } else {
      // The staging area belongs to the working tree, so it only applies to the branch that is checked out
      checkedOut = sel.head === (await currentBranch(this.repo) ?? 'HEAD');
      const staged = !!sel.staged && !sel.uncommitted && checkedOut;
      refs = await resolveRefs(this.repo, sel.base, sel.head, { staged });
    }
    if (sel.uncommitted && checkedOut) refs = { ...refs, commit: refs.headSha, headSha: await workingTree(this.repo, isSourcePath) };
    // The index can change at any time: staged comparisons are never reused
    const id = refs.staged ? randomUUID() : createHash('sha1').update(`${refs.baseSha}..${refs.headSha}|${refs.baseRef}|${refs.headRef}|${refs.pr ?? ''}|${refs.commit ?? ''}`).digest('hex').slice(0, 16);
    let result = this.cache.get(id);
    if (!result) {
      this.log(`Comparing ${refs.baseRef} ← ${refs.headRef}${refs.staged ? ' + staging area' : refs.commit ? ' + local changes' : ''}`);
      result = await buildReview(refs, this.log);
    }
    this.cache.delete(id);
    this.cache.set(id, result);
    for (const old of [...this.cache.keys()].slice(0, -MAX_CACHED)) this.cache.delete(old);
    this.latest = id;
    return comparisonView(id, result, checkedOut);
  }

  /** Is the code under review the one on disk? */
  private async checkedOut(refs: ResolvedRefs): Promise<boolean> {
    if (!refs.pr) return refs.headRef === (await currentBranch(this.repo) ?? 'HEAD');
    return (await git(this.repo, ['rev-parse', 'HEAD'])).trim() === (refs.commit ?? refs.headSha);
  }

  prompt(r: ReviewResult, proposal: Proposal): string {
    return proposalPrompt(proposal, r.head, { head: r.refs.headRef, base: r.refs.baseRef });
  }

  /** Hands the changes drawn on a comparison to Claude Code, which works on the files on disk. */
  async startRun(r: ReviewResult, proposal: Proposal): Promise<AgentRun> {
    if (!(await this.checkedOut(r.refs))) throw new ProposalError(`Claude Code edits the files on disk, and ${r.refs.headRef} is not checked out there`);
    const key = sessionOf(r.refs);
    let runner = this.runners.get(key);
    if (!runner) this.runners.set(key, runner = new AgentRunner(this.repo));
    return runner.start(this.prompt(r, proposal), proposal.ops);
  }

  /** The last run on what is being reviewed; what was found done stays done, even if the comparison then leaves it out. */
  async runOf(r: ReviewResult): Promise<{ run?: AgentRun; log: RunLine[] }> {
    const runner = this.runners.get(sessionOf(r.refs));
    if (!runner?.run) return { log: [] };
    const { run } = runner;
    const texts = new Map<string, string>();
    const edited = run.ops.flatMap((op) => (op.kind === 'editFile' && !run.done.includes(op.id) ? [op.path] : []));
    for (const f of edited.length ? [...edited, ...run.ops.flatMap((op) => (op.kind === 'renameFile' ? [op.to] : []))] : []) {
      if (r.head.modules[f]) texts.set(f, await git(this.repo, ['show', `${r.refs.staged ? '' : r.refs.headSha}:${f}`]));
    }
    const done = run.ops.filter((op) => run.done.includes(op.id) || fulfilled(op, r.head, run.ops, (f) => texts.get(f))).map((op) => op.id);
    if (runner.run?.id === run.id) runner.run = { ...runner.run, done };
    return { run: runner.run, log: runner.log };
  }

  stopRun(r: ReviewResult) {
    this.runners.get(sessionOf(r.refs))?.stop();
  }

  close() {
    for (const runner of this.runners.values()) runner.stop();
  }

  /** The comparison with this id, or the latest one. */
  get(id?: string): ReviewResult | undefined {
    return (id && this.cache.get(id)) || (this.latest ? this.cache.get(this.latest) : undefined);
  }
}

/** Changed symbols and UML of one file of a comparison. */
export function fileView(r: ReviewResult, file: string): { symbols: SymbolChange[]; uml: Diagram; all: CodeSymbol[] } | null {
  if (!r.base.modules[file] && !r.head.modules[file]) return null;
  return {
    all: Object.values(r.head.symbols).filter((s) => s.file === file).sort((a, b) => a.range.start - b.range.start),
    symbols: r.data.symbols.filter((s) => (s.head ?? s.base)!.file === file && s.status !== 'unchanged'),
    uml: r.data.diagrams.files[file] ?? fileDiagram(file, r.data.symbols, r.data.edges),
  };
}

export function flowView(r: ReviewResult, routeId: string): FlowView | null {
  return r.data.diagrams.flows.find((f) => f.routeId === routeId) ?? null;
}
