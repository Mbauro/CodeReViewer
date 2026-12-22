import type { Diagram, DiagramElement, EdgeChange, SymbolChange } from '../model/review.js';
import type { ChangeStatus, CodeSymbol } from '../model/types.js';
import { plain, safeId, STATUS_STYLE } from './mermaid.js';

const VIS: Record<string, string> = { public: '+', private: '-', protected: '#' };

/** Mermaid-safe member text: drops complex types that would confuse the parser. */
export function memberText(sym: CodeSymbol): string {
  const vis = VIS[sym.visibility ?? 'public'];
  if (sym.id.includes('#route:')) return `+${plain(sym.name.replace('«route» ', 'route '))}`;
  if (sym.kind === 'property') {
    const [name, ...type] = sym.signature.split(':');
    const t = type.join(':').trim();
    const simple = /^[\w.\[\]| ]+$/.test(t);
    return `${vis}${plain(name)}${t && simple ? `: ${plain(t)}` : ''}${sym.isStatic ? '$' : ''}`;
  }
  const open = sym.signature.indexOf('(');
  const close = sym.signature.lastIndexOf(')');
  let inner = open >= 0 && close > open ? sym.signature.slice(open + 1, close) : '';
  if (/[(){}]|=>/.test(inner)) inner = inner.split(',').map((p) => p.split(':')[0].trim()).join(', ');
  const name = sym.kind === 'constructor' ? 'constructor' : sym.name;
  return `${vis}${plain(name)}(${plain(inner)})${sym.isStatic ? '$' : sym.isAbstract ? '*' : ''}`;
}

/** What text Mermaid renders for a member (used by the UI to find it in the SVG). */
function memberMatch(text: string): string {
  return text.replace(/[$*]$/, '');
}

const KIND_ORDER: Record<string, number> = { property: 0, constructor: 1, method: 2, function: 3 };

/**
 * UML-like class diagram for one file: union of base and head symbols, colored by status,
 * plus the classes/modules in other files it calls or is called by.
 */
export function classDiagramForFile(file: string, symbols: SymbolChange[], edges: EdgeChange[]): Diagram {
  const inFile = symbols.filter((s) => (s.head ?? s.base)!.file === file);
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const lines = ['classDiagram', '  direction LR'];
  const elements: DiagramElement[] = [];
  const styles: string[] = [];
  const pick = (s: SymbolChange) => (s.head ?? s.base)!;

  const nodeName = (id: string) => `C_${safeId(id)}`;
  const moduleNode = `M_${safeId(file)}`;
  const fileBase = file.split('/').pop()!;

  const addStyle = (node: string, status: ChangeStatus | 'context') => {
    const st = STATUS_STYLE[status];
    styles.push(`  style ${node} fill:${st.fill},stroke:${st.stroke},stroke-width:${status === 'unchanged' || status === 'context' ? 1 : 2}px`);
  };

  const containers = inFile.filter((s) => ['class', 'interface'].includes(pick(s).kind));
  for (const c of containers) {
    const sym = pick(c);
    const node = nodeName(c.id);
    const members = inFile
      .filter((m) => pick(m).parent === c.id)
      .sort((a, b) => (KIND_ORDER[pick(a).kind] ?? 9) - (KIND_ORDER[pick(b).kind] ?? 9) || pick(a).range.start - pick(b).range.start);
    lines.push(`  class ${node}["${plain(sym.name)}"] {`);
    if (sym.kind === 'interface') lines.push('    <<interface>>');
    for (const m of members) {
      const text = memberText(pick(m));
      lines.push(`    ${text}`);
      elements.push({
        type: 'member', match: memberMatch(text), container: node, status: m.status, entityId: m.id,
        file, line: pick(m).range.start, side: m.head ? 'head' : 'base',
      });
    }
    lines.push('  }');
    elements.push({ type: 'class', match: sym.name, container: node, status: c.status, entityId: c.id, file, line: sym.range.start, side: c.head ? 'head' : 'base' });
    addStyle(node, c.status);
  }

  const topLevel = inFile
    .filter((s) => pick(s).kind === 'function' && !pick(s).parent)
    .sort((a, b) => pick(a).range.start - pick(b).range.start);
  if (topLevel.length > 0) {
    lines.push(`  class ${moduleNode}["${plain(fileBase)}"] {`);
    lines.push('    <<module>>');
    for (const f of topLevel) {
      const text = memberText(pick(f));
      lines.push(`    ${text}`);
      elements.push({
        type: 'member', match: memberMatch(text), container: moduleNode, status: f.status, entityId: f.id,
        file, line: pick(f).range.start, side: f.head ? 'head' : 'base',
      });
    }
    lines.push('  }');
    const anyChange = topLevel.some((f) => f.status !== 'unchanged');
    addStyle(moduleNode, anyChange ? 'modified' : 'unchanged');
    elements.push({ type: 'class', match: fileBase, container: moduleNode, status: anyChange ? 'modified' : 'unchanged', entityId: file, file });
  }

  // Containers for symbols of this file (class node, or the module node for functions)
  const ownerNode = (id: string): string | undefined => {
    const s = byId.get(id);
    if (!s) return undefined;
    const sym = pick(s);
    if (sym.kind === 'class' || sym.kind === 'interface') return nodeName(sym.id);
    if (sym.parent) return nodeName(sym.parent);
    return sym.file === file ? moduleNode : `M_${safeId(sym.file)}`;
  };

  // Relations: calls between this file and others (aggregated per container pair)
  const relations = new Map<string, Set<ChangeStatus>>();
  const externals = new Map<string, { label: string; file: string; entityId: string }>();
  for (const e of edges) {
    if (e.kind !== 'call') continue;
    const fs = byId.get(e.from);
    const ts = byId.get(e.to);
    if (!fs || !ts) continue;
    const fFile = pick(fs).file;
    const tFile = pick(ts).file;
    if (fFile !== file && tFile !== file) continue;
    const a = ownerNode(e.from);
    const b = ownerNode(e.to);
    if (!a || !b || a === b) continue;
    for (const [sym, node] of [[pick(fs), a], [pick(ts), b]] as const) {
      if (sym.file === file || externals.has(node)) continue;
      const owner = sym.parent ? byId.get(sym.parent) : undefined;
      externals.set(node, {
        label: owner ? pick(owner).name : sym.file.split('/').pop()!,
        file: sym.file,
        entityId: owner?.id ?? sym.file,
      });
    }
    const key = `${a}|${b}`;
    if (!relations.has(key)) relations.set(key, new Set());
    relations.get(key)!.add(e.status);
  }
  // Inheritance / realization between types of this file and their parents or implementations
  const heritage: string[] = [];
  for (const e of edges) {
    if (e.kind !== 'implements' && e.kind !== 'extends') continue;
    const fs = byId.get(e.from);
    const ts = byId.get(e.to);
    if (!fs || !ts) continue;
    if (pick(fs).file !== file && pick(ts).file !== file) continue;
    const a = nodeName(e.from);
    const b = nodeName(e.to);
    for (const sc of [fs, ts]) {
      const sym = pick(sc);
      const node = nodeName(sym.id);
      if (sym.file === file || externals.has(node)) continue;
      externals.set(node, { label: sym.name, file: sym.file, entityId: sym.id });
    }
    const arrow = e.kind === 'implements' ? '..|>' : '--|>';
    const note = e.status === 'added' ? ' : new' : e.status === 'removed' ? ' : removed' : '';
    heritage.push(`  ${a} ${arrow} ${b}${note}`);
  }

  for (const [node, ext] of externals) {
    lines.push(`  class ${node}["${plain(ext.label)}"]`);
    lines.push(`  <<external>> ${node}`);
    addStyle(node, 'context');
    elements.push({ type: 'class', match: ext.label, container: node, status: 'unchanged', entityId: ext.entityId, file: ext.file });
  }
  for (const [key, set] of relations) {
    const [a, b] = key.split('|');
    const status: ChangeStatus = set.size === 1 ? [...set][0] : 'modified';
    const label = { unchanged: 'calls', added: 'calls (new)', removed: 'calls (removed)', modified: 'calls (changed)' }[status];
    lines.push(`  ${a} ..> ${b} : ${label}`);
  }

  lines.push(...heritage);

  if (containers.length === 0 && topLevel.length === 0) {
    lines.push(`  class ${moduleNode}["${plain(fileBase)}"]`);
    lines.push(`  <<module>> ${moduleNode}`);
  }
  lines.push(...styles);
  return { kind: 'classDiagram', code: lines.join('\n'), elements };
}
