import type { Diagram, DiagramElement, EdgeChange, SymbolChange } from '../model/review.js';
import type { CodeSymbol } from '../model/types.js';
import { classDefs, q, STATUS_STYLE } from './mermaid.js';

export const MAX_CALL_NODES = 80;

export function symbolLabel(s: CodeSymbol): string {
  if (s.id.includes('#route:')) return s.name.replace('«route» ', 'route ');
  const owner = s.parent ? `${s.parent.split('#').pop()}.` : '';
  return s.kind === 'class' || s.kind === 'interface' ? s.name : `${owner}${s.name}()`;
}

/** Changed functions/methods and their direct callers/callees, grouped by file. */
export function callGraph(symbols: SymbolChange[], edges: EdgeChange[]): Diagram {
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const changed = new Set(
    symbols.filter((s) => s.status !== 'unchanged' && ['function', 'method', 'constructor'].includes((s.head ?? s.base)!.kind)).map((s) => s.id),
  );
  const calls = edges.filter((e) => e.kind === 'call');
  const nodes = new Set(changed);
  for (const e of calls) {
    if (nodes.size >= MAX_CALL_NODES) break;
    if (changed.has(e.from) || changed.has(e.to) || e.status !== 'unchanged') { nodes.add(e.from); nodes.add(e.to); }
  }
  const ids = new Map<string, string>();
  [...nodes].sort().forEach((n, i) => ids.set(n, `s${i}`));

  const byFile = new Map<string, string[]>();
  for (const n of ids.keys()) {
    const sym = byId.get(n);
    const file = (sym?.head ?? sym?.base)?.file ?? n.split('#')[0];
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file)!.push(n);
  }

  const lines = ['flowchart LR', ...classDefs()];
  const elements: DiagramElement[] = [];
  let g = 0;
  for (const [file, members] of [...byFile].sort()) {
    lines.push(`  subgraph f${g++}["${q(file)}"]`);
    for (const n of members) {
      const sc = byId.get(n);
      const sym = sc?.head ?? sc?.base;
      if (!sym) continue;
      const label = symbolLabel(sym);
      const cls = changed.has(n) ? sc!.status : 'context';
      lines.push(`    ${ids.get(n)}["${q(label)}"]:::${cls}`);
      elements.push({ type: 'node', match: label, status: sc!.status, entityId: n, file: sym.file, line: sym.range.start, side: sc!.head ? 'head' : 'base' });
    }
    lines.push('  end');
  }
  const linkStyles: string[] = [];
  let idx = 0;
  for (const e of calls) {
    const a = ids.get(e.from);
    const b = ids.get(e.to);
    if (!a || !b) continue;
    lines.push(`  ${a} ${e.status === 'removed' ? '-.->' : '-->'} ${b}`);
    if (e.status !== 'unchanged') linkStyles.push(`  linkStyle ${idx} stroke:${STATUS_STYLE[e.status].stroke},stroke-width:2.5px`);
    idx++;
  }
  lines.push(...linkStyles);
  if (ids.size === 0) lines.push('  empty["No function-level changes detected"]');
  return { kind: 'flowchart', code: lines.join('\n'), elements };
}
