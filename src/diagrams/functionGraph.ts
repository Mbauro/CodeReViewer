import type { Diagram, DiagramElement, EdgeChange, SymbolChange } from '../model/review.js';
import type { CodeSymbol } from '../model/types.js';
import { classDefs, q, STATUS_STYLE } from './mermaid.js';

/** Functions of other files drawn around a file; beyond this the rest is summed up in a note. */
export const MAX_OUTSIDE_FUNCTIONS = 40;

const CALLABLE = new Set(['function', 'method', 'constructor']);

function label(sym: CodeSymbol): string {
  if (sym.id.includes('#route:')) return `${sym.name.replace('«route» ', '')} (handler)`;
  if (sym.kind === 'constructor') return `new ${sym.parent?.split('#').pop()}()`;
  const owner = sym.parent ? `${sym.parent.split('#').pop()}.` : '';
  return `${owner}${sym.name}()`;
}

/**
 * A file made of functions, drawn as what it is: its functions in one box, and arrows from function to function,
 * to and from the functions of other files (each in the box of its own file) that call them or that they call.
 */
export function functionGraphForFile(file: string, symbols: SymbolChange[], edges: EdgeChange[]): Diagram {
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const pick = (s: SymbolChange) => (s.head ?? s.base)!;
  const callEdges = edges.filter((e) => e.kind === 'call' && byId.has(e.from) && byId.has(e.to));
  const linked = new Set(callEdges.flatMap((e) => [e.from, e.to]));
  // members of interfaces have no code: they are drawn when calls pass through them
  const own = symbols
    .filter((s) => pick(s).file === file && CALLABLE.has(pick(s).kind) && (!pick(s).isAbstract || linked.has(s.id)))
    .sort((a, b) => pick(a).range.start - pick(b).range.start);
  const ownIds = new Set(own.map((s) => s.id));

  const calls = callEdges.filter((e) => ownIds.has(e.from) || ownIds.has(e.to));
  // A call through an interface is followed to the other end: who calls the member a function of this file
  // implements, and what implements the member a function of this file calls
  const abstract = (id: string) => !ownIds.has(id) && pick(byId.get(id)!).isAbstract === true;
  const before = new Set(calls.filter((e) => e.dispatch && abstract(e.from)).map((e) => e.from));
  const after = new Set(calls.filter((e) => !e.dispatch && abstract(e.to)).map((e) => e.to));
  const through = callEdges.filter((e) => !calls.includes(e) && ((!e.dispatch && before.has(e.to)) || (e.dispatch && after.has(e.from))));
  const outside = new Map<string, SymbolChange>();
  let left = 0;
  const shown = [...calls, ...through].filter((e) => {
    for (const id of [e.from, e.to]) {
      if (ownIds.has(id) || outside.has(id)) continue;
      if (outside.size >= MAX_OUTSIDE_FUNCTIONS) { left++; return false; }
      outside.set(id, byId.get(id)!);
    }
    return true;
  });

  const ids = new Map<string, string>();
  [...own, ...outside.values()].forEach((s, i) => ids.set(s.id, `n${i}`));
  const lines = ['flowchart LR', ...classDefs()];
  const elements: DiagramElement[] = [];
  const node = (s: SymbolChange, context: boolean) => {
    const sym = pick(s);
    const text = label(sym);
    lines.push(`    ${ids.get(s.id)}["${q(text)}"]:::${context && s.status === 'unchanged' ? 'context' : s.status}`);
    elements.push({ type: 'node', match: text, status: s.status, entityId: s.id, file: sym.file, line: sym.range.start, side: s.head ? 'head' : 'base' });
  };

  const byFile = new Map<string, SymbolChange[]>();
  for (const s of outside.values()) {
    const f = pick(s).file;
    const list = byFile.get(f);
    if (list) list.push(s); else byFile.set(f, [s]);
  }
  // Files that call into this one come first, so that the drawing reads left to right as the calls go
  const callers = new Set(shown.filter((e) => !ownIds.has(e.from) && (ownIds.has(e.to) || before.has(e.to))).map((e) => pick(byId.get(e.from)!).file));
  const files = [...byFile.keys()].sort();
  const group = (f: string, i: number | 'own', members: SymbolChange[]) => {
    lines.push(`  subgraph g${i}["${q(f)}"]`);
    for (const s of members) node(s, i !== 'own');
    lines.push('  end');
    if (i !== 'own') lines.push(`  style g${i} fill:#ffffff,stroke:#afb8c1,stroke-dasharray:4 3`);
  };
  files.filter((f) => callers.has(f)).forEach((f) => group(f, files.indexOf(f), byFile.get(f)!));
  if (own.length > 0) {
    group(file, 'own', own);
    lines.push('  style gown fill:#f6f8fa,stroke:#57606a,stroke-width:1.5px');
  } else {
    lines.push(`  empty["${q(`${file.split('/').pop()}: no functions`)}"]`);
  }
  files.filter((f) => !callers.has(f)).forEach((f) => group(f, files.indexOf(f), byFile.get(f)!));

  const linkStyles: string[] = [];
  shown.forEach((e, i) => {
    lines.push(`  ${ids.get(e.from)} ${e.dispatch ? '-. implemented by .->' : e.status === 'removed' ? '-.->' : '-->'} ${ids.get(e.to)}`);
    if (e.status !== 'unchanged') linkStyles.push(`  linkStyle ${i} stroke:${STATUS_STYLE[e.status].stroke},stroke-width:2.5px`);
  });
  if (left > 0) lines.push(`  more["${q(`${left} more calls not shown`)}"]:::context`);
  lines.push(...linkStyles);
  return { kind: 'flowchart', code: lines.join('\n'), elements };
}

/**
 * The diagram of a file. For now always the graph of its functions (methods of classes included, as `Class.method()`):
 * the UML class diagram of `classDiagram.ts` is not offered while only JS/TS is supported.
 */
export function fileDiagram(file: string, symbols: SymbolChange[], edges: EdgeChange[]): Diagram {
  return functionGraphForFile(file, symbols, edges);
}
