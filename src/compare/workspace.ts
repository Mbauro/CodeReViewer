import { createHash, randomUUID } from 'node:crypto';
import type { ComparisonView, CompareRefs, CompareSelection } from '../model/compare.js';
import type { Diagram, FlowView, SymbolChange } from '../model/review.js';
import { currentBranch, defaultBase, listBranches, resolvePullRequest, resolveRefs, type ResolvedRefs } from '../git/refs.js';
import { buildReview, type ReviewResult } from '../review.js';
import { changedUnits, computeImpact, unitHashes } from '../analysis/impact.js';
import { graphEdges, graphFiles, graphRoutes } from '../analysis/fileGraph.js';
import { fileDiagram } from '../diagrams/functionGraph.js';

const MAX_CACHED = 6;
export const IMPACT_DEPTH = 6;

/** The comparison as the project graph shows it: every source file, what changed, and what uses the changes. */
export function comparisonView(id: string, r: ReviewResult): ComparisonView {
  const stats = new Map(r.diffs.map((d) => [d.path, { status: d.status === 'renamed' ? ('modified' as const) : d.status, additions: d.additions, deletions: d.deletions }]));
  const files = graphFiles(r.base, r.head, r.data.symbols, (f) => stats.get(f));
  const inGraph = new Set(files.map((f) => f.path));
  return {
    id,
    meta: {
      repo: r.refs.repo, baseRef: r.refs.baseRef, headRef: r.refs.headRef, baseSha: r.refs.baseSha, headSha: r.refs.headSha,
      title: r.refs.title, staged: !!r.refs.staged, pr: r.refs.pr,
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

/** A repository opened for browsing: builds comparisons on request and keeps the latest ones. */
export class Workspace {
  private cache = new Map<string, ReviewResult>();
  private latest: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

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
    if (sel.kind === 'pr') refs = await resolvePullRequest(this.repo, sel.number, this.remote);
    else {
      // The staging area belongs to the working tree, so it only applies to the branch that is checked out
      const staged = !!sel.staged && sel.head === (await currentBranch(this.repo) ?? 'HEAD');
      refs = await resolveRefs(this.repo, sel.base, sel.head, { staged });
    }
    // The index can change at any time: staged comparisons are never reused
    const id = refs.staged ? randomUUID() : createHash('sha1').update(`${refs.baseSha}..${refs.headSha}|${refs.baseRef}|${refs.headRef}|${refs.pr ?? ''}`).digest('hex').slice(0, 16);
    let result = this.cache.get(id);
    if (!result) {
      this.log(`Comparing ${refs.baseRef} ← ${refs.headRef}${refs.staged ? ' + staging area' : ''}`);
      result = await buildReview(refs, this.log);
    }
    this.cache.delete(id);
    this.cache.set(id, result);
    for (const old of [...this.cache.keys()].slice(0, -MAX_CACHED)) this.cache.delete(old);
    this.latest = id;
    return comparisonView(id, result);
  }

  /** The comparison with this id, or the latest one. */
  get(id?: string): ReviewResult | undefined {
    return (id && this.cache.get(id)) || (this.latest ? this.cache.get(this.latest) : undefined);
  }
}

/** Changed symbols and UML of one file of a comparison. */
export function fileView(r: ReviewResult, file: string): { symbols: SymbolChange[]; uml: Diagram } | null {
  if (!r.base.modules[file] && !r.head.modules[file]) return null;
  return {
    symbols: r.data.symbols.filter((s) => (s.head ?? s.base)!.file === file && s.status !== 'unchanged'),
    uml: r.data.diagrams.files[file] ?? fileDiagram(file, r.data.symbols, r.data.edges),
  };
}

export function flowView(r: ReviewResult, routeId: string): FlowView | null {
  return r.data.diagrams.flows.find((f) => f.routeId === routeId) ?? null;
}
