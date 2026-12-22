import { Node, SyntaxKind } from 'ts-morph';
import type { AnalysisContext } from './context.js';
import type { Edge } from '../../model/types.js';
import { declarationsOf, functionNodeOf } from './util.js';
import { callBlocks, commonBlocks } from './callContext.js';

function targetIdFor(ctx: AnalysisContext, decl: Node): string | undefined {
  const direct = ctx.nodeToId.get(decl);
  if (direct) return direct;
  const fn = functionNodeOf(decl);
  return fn ? ctx.nodeToId.get(fn) : undefined;
}

const norm = (s: string) => s.replace(/[^a-z0-9]/gi, '').toLowerCase();

/**
 * Where `receiver.name()` leads when types cannot tell (an injected dependency in plain JS): the only function called
 * `name` whose file, class or factory is named after the receiver (`userRepository.create()` -> userRepository.js,
 * `authService.register()` -> createAuthService).
 */
function guessTarget(ctx: AnalysisContext, byName: Map<string, string[]>, receiver: string, name: string): string | undefined {
  const want = norm(receiver);
  if (want.length < 3) return undefined;
  const hits = (byName.get(name) ?? []).filter((id) => {
    const sym = ctx.model.symbols[id];
    const fileBase = norm(sym.file.split('/').pop()!.replace(/\.[^.]+$/, ''));
    const owner = norm(id.slice(id.indexOf('#') + 1).split('.')[0]);
    return fileBase === want || owner === want || (id.includes('.') && owner.endsWith(want));
  });
  return hits.length === 1 ? hits[0] : undefined;
}

/** Root node of a function-like symbol whose body we scan for calls. */
function bodyRoots(ctx: AnalysisContext, files?: Set<string>): Array<[string, Node]> {
  const roots: Array<[string, Node]> = [];
  for (const [node, id] of ctx.nodeToId) {
    const sym = ctx.model.symbols[id];
    if (!sym || !['function', 'method', 'constructor'].includes(sym.kind)) continue;
    if (files && !files.has(sym.file)) continue;
    // the function node is registered too
    if (Node.isVariableDeclaration(node) || Node.isPropertyDeclaration(node) || Node.isPropertyAssignment(node) || Node.isShorthandPropertyAssignment(node)) continue;
    roots.push([id, node]);
  }
  return roots;
}

/** Collects call edges; with `files`, only for callers defined in those files (incremental re-analysis). */
export function collectCalls(ctx: AnalysisContext, files?: Set<string>) {
  const seen = new Map<string, Edge>();
  const byName = new Map<string, string[]>();
  for (const sym of Object.values(ctx.model.symbols)) {
    if (sym.kind !== 'function' && sym.kind !== 'method') continue;
    const list = byName.get(sym.name);
    if (list) list.push(sym.id); else byName.set(sym.name, [sym.id]);
  }
  for (const [fromId, root] of bodyRoots(ctx, files)) {
    root.forEachDescendant((node, traversal) => {
      // Nested functions that are symbols of their own (e.g. inline route handlers) own their calls.
      if (node !== root && ctx.nodeToId.has(node) && (Node.isArrowFunction(node) || Node.isFunctionExpression(node) || Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node))) {
        traversal.skip();
        return;
      }
      let callee: Node | undefined;
      let isNew = false;
      if (node.getKind() === SyntaxKind.CallExpression && Node.isCallExpression(node)) callee = node.getExpression();
      else if (Node.isNewExpression(node)) { callee = node.getExpression(); isNew = true; }
      if (!callee) return;
      const nameNode = Node.isPropertyAccessExpression(callee) ? callee.getNameNode() : callee;
      const link = (toId: string) => {
        if (isNew && ctx.model.symbols[`${toId}.constructor`]) toId = `${toId}.constructor`;
        if (toId === fromId) return;
        const key = `${fromId}->${toId}`;
        const blocks = callBlocks(node, root);
        const throws = Node.isThrowStatement(node.getParent());
        const known = seen.get(key);
        if (known) {
          // several calls to the same function: keep what is true of all of them
          const shared = commonBlocks(known.blocks ?? [], blocks);
          if (shared.length > 0) known.blocks = shared; else delete known.blocks;
          if (!throws) delete known.throws;
          return;
        }
        const edge: Edge = { kind: 'call', from: fromId, to: toId, line: node.getStartLineNumber() };
        if (blocks.length > 0) edge.blocks = blocks;
        if (throws) edge.throws = true;
        seen.set(key, edge);
        ctx.model.edges.push(edge);
      };
      const decls = declarationsOf(nameNode);
      const resolved = decls.map((d) => targetIdFor(ctx, d)).find(Boolean);
      if (resolved) { link(resolved); return; }
      if (decls.length > 0 || isNew || !Node.isPropertyAccessExpression(callee)) return;
      const receiver = callee.getExpression();
      const receiverName = Node.isIdentifier(receiver) ? receiver.getText() : Node.isPropertyAccessExpression(receiver) ? receiver.getName() : undefined;
      const guessed = receiverName && guessTarget(ctx, byName, receiverName, callee.getName());
      if (guessed) link(guessed);
    });
  }
}
