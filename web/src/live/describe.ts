import type { ChangeStatus } from '../../../src/model/types';
import type { GraphEdge, LiveFile } from '../../../src/model/live';
import { splitPath } from '../components/ui';

/** What the graph knows about the files, as shown now. */
export interface FileContext {
  files: LiveFile[];
  edges: GraphEdge[];
  statuses: Record<string, ChangeStatus>;
  distances: Record<string, number>;
  symbolDistances: Record<string, number>;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listed = (names: string[]) => (names.length < 3 ? names.join(' and ') : `${names[0]}, ${names[1]} and ${names.length - 2} more`);

/** The files of the graph linked to one, split by direction. */
export function neighbours(path: string, ctx: FileContext) {
  const uses = ctx.edges.filter((e) => e.from === path && e.status !== 'removed').map((e) => e.to);
  const usedBy = ctx.edges.filter((e) => e.to === path && e.status !== 'removed').map((e) => e.from);
  const near = (p: string) => ctx.distances[p] ?? Number.MAX_SAFE_INTEGER;
  const sort = (l: string[]) => [...new Set(l)].sort((a, b) => near(a) - near(b) || a.localeCompare(b));
  return { uses: sort(uses), usedBy: sort(usedBy) };
}

/** One or two sentences on why the file is in the picture; deterministic, from the graph. */
export function describeFile(path: string, ctx: FileContext): string {
  const status = ctx.statuses[path] ?? 'unchanged';
  const distance = ctx.distances[path];
  const { uses, usedBy } = neighbours(path, ctx);
  const name = (p: string) => splitPath(p).name;
  const reached = usedBy.filter((p) => (ctx.statuses[p] ?? 'unchanged') === 'unchanged' && ctx.distances[p] !== undefined).length;
  const reach = reached ? ` ${plural(reached, 'file')} that did not change ${reached === 1 ? 'uses' : 'use'} what changed here.` : '';
  if (status === 'added') return `New file.${reach}`;
  if (status === 'removed') return `This file was removed.${reach}`;
  if (status === 'modified') {
    const n = ctx.files.find((f) => f.path === path)?.symbols.filter((s) => s.kind !== 'property').length ?? 0;
    return `${n ? `${plural(n, 'function or type', 'functions and types')} changed.` : 'The file changed, but none of its functions did.'}${reach}`;
  }
  if (distance === undefined) return 'It has not changed and nothing it uses has.';
  const sources = uses.filter((p) => ctx.distances[p] !== undefined && ctx.distances[p] < distance);
  if (!sources.length) return `It has not changed, but it is ${plural(distance, 'step')} from a change.`;
  const direct = sources.every((p) => (ctx.statuses[p] ?? 'unchanged') !== 'unchanged');
  return `It has not changed, but it uses ${listed(sources.map(name))}, which ${direct ? (sources.length === 1 ? 'has changed' : 'have changed') : (sources.length === 1 ? 'is affected' : 'are affected')}.`;
}
