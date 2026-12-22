import type { ChangeStatus, CodeSymbol, Edge, ProjectModel } from '../model/types.js';
import type { EdgeChange, SymbolChange } from '../model/review.js';
import type { FileDiff } from '../git/diff.js';

/** Rewrite base-side paths to head paths for renamed files so ids line up. */
export function applyRenames(model: ProjectModel, diffs: FileDiff[]): ProjectModel {
  const map = new Map<string, string>();
  for (const d of diffs) if (d.status === 'renamed' && d.oldPath && d.newPath) map.set(d.oldPath, d.newPath);
  if (map.size === 0) return model;
  const file = (f: string) => map.get(f) ?? f;
  const id = (i: string) => {
    const hash = i.indexOf('#');
    return hash < 0 ? file(i) : file(i.slice(0, hash)) + i.slice(hash);
  };
  const symbols: Record<string, CodeSymbol> = {};
  for (const s of Object.values(model.symbols)) {
    const ns = { ...s, id: id(s.id), file: file(s.file), parent: s.parent ? id(s.parent) : undefined };
    symbols[ns.id] = ns;
  }
  return {
    ...model,
    modules: Object.fromEntries(Object.values(model.modules).map((m) => [file(m.file), { ...m, file: file(m.file) }])),
    symbols,
    refs: Object.fromEntries(Object.entries(model.refs).map(([k, u]) => [id(k), { ...u, file: file(u.file), uses: u.uses.map(id) }])),
    edges: model.edges.map((e) => ({ ...e, from: id(e.from), to: id(e.to) })),
    routes: model.routes.map((r) => ({ ...r, file: file(r.file), handler: r.handler ? id(r.handler) : undefined })),
    httpCalls: model.httpCalls.map((h) => ({ ...h, file: file(h.file), from: id(h.from) })),
  };
}

export function compareSymbols(base: ProjectModel, head: ProjectModel): SymbolChange[] {
  const ids = new Set([...Object.keys(base.symbols), ...Object.keys(head.symbols)]);
  const out: SymbolChange[] = [];
  for (const id of ids) {
    const b = base.symbols[id];
    const h = head.symbols[id];
    let status: ChangeStatus;
    if (b && h) status = b.hash === h.hash ? 'unchanged' : 'modified';
    else status = b ? 'removed' : 'added';
    out.push({ id, status, base: b, head: h });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export const edgeKey = (e: Edge) => `${e.kind}:${e.from}->${e.to}`;

export function compareEdges(base: ProjectModel, head: ProjectModel): EdgeChange[] {
  const b = new Map(base.edges.map((e) => [edgeKey(e), e]));
  const h = new Map(head.edges.map((e) => [edgeKey(e), e]));
  const out: EdgeChange[] = [];
  for (const [k, e] of h) out.push({ ...e, status: b.has(k) ? 'unchanged' : 'added' });
  for (const [k, e] of b) if (!h.has(k)) out.push({ ...e, status: 'removed' });
  return out;
}
