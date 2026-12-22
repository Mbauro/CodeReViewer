import type { Diagram, DiagramElement, EdgeChange, FileChange } from '../model/review.js';
import type { ChangeStatus } from '../model/types.js';
import { classDefs, q, STATUS_STYLE } from './mermaid.js';

export const MAX_GRAPH_NODES = 60;

/** Changed files + their direct importers/imports, with import edges colored by status. */
export function moduleGraph(files: FileChange[], edges: EdgeChange[], knownModules: Set<string>): Diagram {
  const status = new Map<string, ChangeStatus>();
  for (const f of files) if (f.supported) status.set(f.path, f.status === 'renamed' ? 'modified' : f.status);

  const imports = edges.filter((e) => e.kind === 'import');
  const nodes = new Set(status.keys());
  for (const e of imports) {
    if (nodes.size >= MAX_GRAPH_NODES) break;
    if (status.has(e.from) || status.has(e.to)) { nodes.add(e.from); nodes.add(e.to); }
  }
  const ids = new Map<string, string>();
  [...nodes].sort().forEach((n, i) => ids.set(n, `m${i}`));

  const lines = ['flowchart LR', ...classDefs()];
  const elements: DiagramElement[] = [];
  for (const [file, id] of ids) {
    const st = status.get(file);
    lines.push(`  ${id}["${q(file)}"]:::${st ?? 'context'}`);
    elements.push({ type: 'node', match: file, status: st ?? 'unchanged', file, entityId: file });
  }
  const linkStyles: string[] = [];
  let idx = 0;
  for (const e of imports) {
    const a = ids.get(e.from);
    const b = ids.get(e.to);
    if (!a || !b) continue;
    lines.push(`  ${a} ${e.status === 'removed' ? '-.->' : '-->'} ${b}`);
    if (e.status !== 'unchanged') linkStyles.push(`  linkStyle ${idx} stroke:${STATUS_STYLE[e.status].stroke},stroke-width:2.5px`);
    idx++;
  }
  lines.push(...linkStyles);
  if (ids.size === 0) lines.push('  empty["No supported source files changed"]');
  void knownModules;
  return { kind: 'flowchart', code: lines.join('\n'), elements };
}
