import { Node } from 'ts-morph';
import type { Edge } from '../../model/types.js';
import type { AnalysisContext } from './context.js';
import { declarationsOfSymbol } from './util.js';

const isTest = (file: string) => /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(file);

/**
 * A call through an interface (or an abstract class) stops at its member: these edges carry it on to the code that
 * runs, from the member to each function that implements it: the methods of the classes that implement or extend the
 * type, and the functions of the objects written where the type is expected (`const x: Port = { run() {} }`, a
 * factory declared to return `Port`). Test doubles are left out, unless the type itself belongs to the tests.
 * Recomputed as a whole: cheap, and what implements what can change from any file.
 */
export function collectDispatch(ctx: AnalysisContext) {
  const { model } = ctx;
  model.edges = model.edges.filter((e) => !e.dispatch);
  const found = new Map<string, Set<string>>();
  const add = (member: string | undefined, impl: string) => {
    const m = member ? model.symbols[member] : undefined;
    const i = model.symbols[impl];
    if (!m || !i || !m.isAbstract || i.isAbstract || member === impl) return;
    if (isTest(i.file) && !isTest(m.file)) return;
    const set = found.get(m.id);
    if (set) set.add(impl); else found.set(m.id, new Set([impl]));
  };

  // classes: every type they implement or extend, however far up
  const parents = new Map<string, string[]>();
  for (const e of model.edges) {
    if (e.kind !== 'implements' && e.kind !== 'extends') continue;
    const list = parents.get(e.from);
    if (list) list.push(e.to); else parents.set(e.from, [e.to]);
  }
  const ancestors = (id: string) => {
    const seen = new Set<string>();
    const queue = [...(parents.get(id) ?? [])];
    for (let t = queue.pop(); t !== undefined; t = queue.pop()) {
      if (seen.has(t)) continue;
      seen.add(t);
      queue.push(...(parents.get(t) ?? []));
    }
    return seen;
  };
  const lineage = new Map<string, Set<string>>();
  for (const sym of Object.values(model.symbols)) {
    if (sym.kind !== 'method' || sym.isAbstract || !sym.parent || !parents.has(sym.parent)) continue;
    let up = lineage.get(sym.parent);
    if (!up) lineage.set(sym.parent, (up = ancestors(sym.parent)));
    for (const type of up) add(`${type}.${sym.name}`, sym.id);
  }

  // objects: the member of the expected type that each of their functions stands for
  for (const [node, id] of ctx.nodeToId) {
    if (!Node.isPropertyAssignment(node) && !Node.isShorthandPropertyAssignment(node) && !Node.isMethodDeclaration(node)) continue;
    const object = node.getParent();
    const sym = model.symbols[id];
    if (!sym || !Node.isObjectLiteralExpression(object)) continue;
    let member;
    try {
      member = object.getContextualType()?.getProperty(node.getName());
    } catch {
      continue; // a type the checker cannot work out
    }
    for (const decl of declarationsOfSymbol(member)) add(ctx.nodeToId.get(decl), id);
  }

  for (const [member, impls] of found) {
    const line = model.symbols[member].range.start;
    const list = [...impls].sort();
    list.forEach((to, i) => {
      const edge: Edge = { kind: 'call', from: member, to, line, dispatch: true };
      // several implementations: only one of them runs
      if (list.length > 1) edge.blocks = [{ kind: 'if', line, branch: i, text: `the implementation is ${to.slice(to.indexOf('#') + 1).split('.')[0]}` }];
      model.edges.push(edge);
    });
  }
}
