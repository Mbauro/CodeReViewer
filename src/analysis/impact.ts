import type { ProjectModel } from '../model/types.js';
import type { ImpactSet } from '../model/live.js';
import { clientsOf } from './linkRoutes.js';

export const fileOfId = (id: string) => {
  const i = id.indexOf('#');
  return i < 0 ? id : id.slice(0, i);
};

function bfs(seeds: Iterable<string>, reverse: Map<string, Set<string>>, maxDepth: number): Map<string, number> {
  const dist = new Map<string, number>();
  let frontier: string[] = [];
  for (const s of seeds) if (!dist.has(s)) { dist.set(s, 0); frontier.push(s); }
  for (let d = 1; d <= maxDepth && frontier.length; d++) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const dependant of reverse.get(node) ?? []) {
        if (dist.has(dependant)) continue;
        dist.set(dependant, d);
        next.push(dependant);
      }
    }
    frontier = next;
  }
  return dist;
}

/**
 * A function written inline where it is used (e.g. a route handler passed to `app.get`) is followed on its own:
 * it is affected by what it calls, not by everything else the function around it touches.
 */
function isInline(model: ProjectModel, id: string): boolean {
  const sym = model.symbols[id];
  return !!sym && sym.kind === 'function' && !sym.parent && !model.refs[id];
}

/** Text hash of everything impact is computed on: units (see `CodeUnit`) and inline functions. */
export function unitHashes(model: ProjectModel): Map<string, string> {
  const out = new Map(Object.entries(model.refs).map(([id, u]) => [id, u.hash]));
  for (const s of Object.values(model.symbols)) if (isInline(model, s.id)) out.set(s.id, s.hash);
  return out;
}

/** Ids that were added, removed or whose text changed between two sets of hashes. */
export function changedUnits(a: Map<string, string>, b: Map<string, string>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].filter((id) => a.get(id) !== b.get(id));
}

/** The unit a symbol id belongs to: itself, its class or interface, the declaration around it, or the module code. */
function unitOf(model: ProjectModel, id: string): string {
  if (model.refs[id] || isInline(model, id)) return id;
  const sym = model.symbols[id];
  if (sym?.parent && model.refs[sym.parent]) return sym.parent;
  const file = fileOfId(id);
  if (sym) {
    // e.g. an inline route handler: the narrowest unit of the file that contains it
    let best: string | undefined;
    let bestSize = Infinity;
    for (const [uid, u] of Object.entries(model.refs)) {
      if (u.file !== file || u.range.start > sym.range.start || u.range.end < sym.range.end) continue;
      const size = u.range.end - u.range.start;
      if (size < bestSize) { best = uid; bestSize = size; }
    }
    if (best) return best;
  }
  return `${file}#<module>`;
}

/**
 * Everything that really uses the changed units, with its distance in hops: code that refers to a changed declaration
 * by name, calls a changed method, or (across HTTP) calls a route whose handler is affected; then the users of those,
 * and so on. Importing a file is not enough: what counts is which of its declarations are used.
 * Both models contribute, so that users of removed code are found too.
 */
export function computeImpact(base: ProjectModel, cur: ProjectModel, seeds: { units: Iterable<string>; files?: Iterable<string> }, maxDepth = 6): ImpactSet {
  const reverse = new Map<string, Set<string>>();
  const link = (used: string, user: string) => {
    if (used === user) return;
    let set = reverse.get(used);
    if (!set) reverse.set(used, (set = new Set()));
    set.add(user);
  };
  const routes = new Map<string, Set<string>>(); // route id -> units of its handlers
  for (const model of [base, cur]) {
    for (const [id, u] of Object.entries(model.refs)) for (const used of u.uses) link(used, id);
    for (const e of model.edges) if (e.kind !== 'import') link(unitOf(model, e.to), unitOf(model, e.from));
    for (const r of model.routes) {
      if (!r.handler) continue;
      const handler = unitOf(model, r.handler);
      let set = routes.get(r.id);
      if (!set) routes.set(r.id, (set = new Set()));
      set.add(handler);
      for (const c of clientsOf(r, model)) link(handler, unitOf(model, c.from));
    }
  }

  const unitDist = bfs(seeds.units, reverse, maxDepth);
  const fileDist = new Map<string, number>();
  for (const f of seeds.files ?? []) fileDist.set(f, 0);
  for (const [id, d] of unitDist) {
    const f = fileOfId(id);
    if (d < (fileDist.get(f) ?? Infinity)) fileDist.set(f, d);
  }
  const routeDist: Record<string, number> = {};
  for (const [id, handlers] of routes) {
    const d = Math.min(...[...handlers].map((h) => unitDist.get(h) ?? Infinity));
    if (Number.isFinite(d)) routeDist[id] = d;
  }
  return { maxDepth, files: Object.fromEntries(fileDist), symbols: Object.fromEntries(unitDist), routes: routeDist };
}
