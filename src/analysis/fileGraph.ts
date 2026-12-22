import type { ChangeStatus, ProjectModel } from '../model/types.js';
import type { EdgeChange, FlowView, SymbolChange } from '../model/review.js';
import type { GraphEdge, LiveFile, LiveRoute } from '../model/live.js';
import { fileOfId } from './impact.js';
import { clientsOf } from './linkRoutes.js';

export interface FileStat { status: ChangeStatus; additions: number; deletions: number }

/** Every source file of either model, with its status and the symbols that changed in it. */
export function graphFiles(base: ProjectModel, head: ProjectModel, symbols: SymbolChange[], statOf: (file: string) => FileStat | undefined): LiveFile[] {
  const changed = new Map<string, LiveFile['symbols']>();
  for (const s of symbols) {
    if (s.status === 'unchanged') continue;
    const sym = (s.head ?? s.base)!;
    const list = changed.get(sym.file) ?? [];
    list.push({ id: s.id, name: sym.parent ? `${sym.parent.split('#').pop()}.${sym.name}` : sym.name, kind: sym.kind, status: s.status });
    changed.set(sym.file, list);
  }
  return [...new Set([...Object.keys(base.modules), ...Object.keys(head.modules)])].sort().map((file) => {
    const slash = file.lastIndexOf('/');
    const stat = statOf(file) ?? { status: 'unchanged' as const, additions: 0, deletions: 0 };
    return { path: file, folder: slash < 0 ? '.' : file.slice(0, slash), ...stat, symbols: changed.get(file) ?? [] };
  });
}

/** File pairs linked across HTTP: who calls an endpoint -> who handles it. */
function httpLinks(model: ProjectModel): Map<string, { from: string; to: string }> {
  const out = new Map<string, { from: string; to: string }>();
  for (const r of model.routes) {
    const to = r.handler ? fileOfId(r.handler) : r.file;
    for (const c of clientsOf(r, model)) if (c.file !== to) out.set(`${c.file}->${to}`, { from: c.file, to });
  }
  return out;
}

/** Imports, calls, inheritance and HTTP calls between two files, merged into one edge per pair of files. */
export function graphEdges(edges: EdgeChange[], base: ProjectModel, head: ProjectModel): GraphEdge[] {
  const merged = new Map<string, { from: string; to: string; kinds: Set<GraphEdge['kinds'][number]>; statuses: Set<ChangeStatus> }>();
  const add = (from: string, to: string, kind: GraphEdge['kinds'][number], status: ChangeStatus) => {
    if (from === to) return;
    const id = `${from}->${to}`;
    const m = merged.get(id) ?? { from, to, kinds: new Set(), statuses: new Set() };
    m.kinds.add(kind);
    m.statuses.add(status);
    merged.set(id, m);
  };
  for (const e of edges) add(fileOfId(e.from), fileOfId(e.to), e.kind, e.status);
  const before = httpLinks(base);
  const after = httpLinks(head);
  for (const [id, l] of new Map([...before, ...after])) add(l.from, l.to, 'http', !before.has(id) ? 'added' : !after.has(id) ? 'removed' : 'unchanged');
  return [...merged].map(([id, m]) => ({
    id, from: m.from, to: m.to, kinds: [...m.kinds].sort(),
    status: m.statuses.size === 1 ? [...m.statuses][0] : 'modified',
  }));
}

export function graphRoutes(base: ProjectModel, head: ProjectModel, flows: FlowView[]): LiveRoute[] {
  return flows.map((f) => {
    const route = head.routes.find((r) => r.id === f.routeId) ?? base.routes.find((r) => r.id === f.routeId)!;
    return { id: f.routeId, status: f.status, file: route.file };
  });
}
