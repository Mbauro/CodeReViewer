import path from 'node:path';
import type { ChangeStatus, ProjectModel } from './model/types.js';
import type { FileChange, ReviewData } from './model/review.js';
import { diffRefs, type FileDiff } from './git/diff.js';
import { extractIndex, extractSnapshot, removeSnapshot } from './git/snapshot.js';
import type { ResolvedRefs } from './git/refs.js';
import { allAdapters } from './languages/registry.js';
import { applyRenames, compareEdges, compareSymbols } from './analysis/compare.js';
import { buildRouteViews } from './analysis/routeViews.js';
import { moduleGraph } from './diagrams/moduleGraph.js';
import { callGraph } from './diagrams/callGraph.js';
import { fileDiagram } from './diagrams/functionGraph.js';

export interface ReviewResult {
  refs: ResolvedRefs;
  data: ReviewData;
  diffs: FileDiff[];
  base: ProjectModel;
  head: ProjectModel;
}

export async function buildReview(refs: ResolvedRefs, log: (msg: string) => void = () => {}): Promise<ReviewResult> {
  log(`Diff ${refs.baseSha.slice(0, 8)}..${refs.headSha.slice(0, 8)}`);
  const diffs = await diffRefs(refs.repo, refs.baseSha, refs.headSha, refs.staged);

  log('Extracting snapshots');
  const [baseDir, headDir] = await Promise.all([
    extractSnapshot(refs.repo, refs.baseSha, 'base'),
    refs.staged ? extractIndex(refs.repo, 'head') : extractSnapshot(refs.repo, refs.headSha, 'head'),
  ]);
  try {
    const adapters = allAdapters();
    let adapter = adapters[0];
    for (const a of adapters) if (await a.detect(headDir)) { adapter = a; break; }

    log(`Static analysis (${adapter.displayName}) of base and head`);
    const [baseRaw, head] = await Promise.all([adapter.analyze(baseDir), adapter.analyze(headDir)]);
    const base = applyRenames(baseRaw, diffs);

    const supported = (p: string) => adapter.extensions.includes(path.extname(p));
    const files: FileChange[] = diffs.map(({ patch: _patch, ...d }) => ({ ...d, supported: supported(d.path) && !d.binary }));
    const symbols = compareSymbols(base, head);
    const edges = compareEdges(base, head);

    const { routes, flows } = buildRouteViews(base, head, symbols);

    log('Generating diagrams');
    const fileDiagrams: ReviewData['diagrams']['files'] = {};
    for (const f of files) if (f.supported) fileDiagrams[f.path] = fileDiagram(f.path, symbols, edges);

    const stats: Record<ChangeStatus, number> = { added: 0, removed: 0, modified: 0, unchanged: 0 };
    for (const s of symbols) stats[s.status]++;

    const data: ReviewData = {
      meta: {
        repo: refs.repo, baseRef: refs.baseRef, headRef: refs.headRef, baseSha: refs.baseSha, headSha: refs.headSha,
        title: refs.title, language: adapter.id, generatedAt: new Date().toISOString(),
      },
      files,
      symbols,
      edges,
      routes,
      stats,
      diagrams: {
        moduleGraph: moduleGraph(files, edges, new Set(Object.keys(head.modules))),
        callGraph: callGraph(symbols, edges),
        files: fileDiagrams,
        flows: flows.sort((a, b) => order(a.status) - order(b.status) || a.routeId.localeCompare(b.routeId)),
      },
    };
    return { refs, data, diffs, base, head };
  } finally {
    await Promise.all([removeSnapshot(baseDir), removeSnapshot(headDir)]);
  }
}

const order = (s: ChangeStatus) => ({ added: 0, modified: 1, removed: 2, unchanged: 3 })[s];

/** Ids of symbols whose own definition is in a given file (for any side). */
export function symbolsInFile(data: ReviewData, file: string) {
  return data.symbols.filter((s) => (s.head ?? s.base)!.file === file);
}
