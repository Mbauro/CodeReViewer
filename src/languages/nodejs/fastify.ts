import { Node, SyntaxKind, type CallExpression, type SourceFile } from 'ts-morph';
import type { Route } from '../../model/types.js';
import type { AnalysisContext } from './context.js';
import { declarationsOf, evalString, functionNodeOf, hashText, objectProp } from './util.js';

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'all'];
const NOT_FASTIFY = /^(axios|http|https|got|ky|superagent|request|fetch|api|client|map|cache|store|router\$|\$http|this\.http)$/i;

interface PendingRoute {
  route: Route;
  /** Plugin function that contains the route registration (for prefix resolution) */
  container?: Node;
  /** Path as written, without plugin prefixes */
  localPath: string;
}

interface Registration {
  plugin: Node;
  prefix: string;
  site: Node;
}

/** Heuristic: is `expr` a Fastify instance? Works without node_modules (types unavailable). */
function isFastifyReceiver(expr: Node): boolean {
  const text = expr.getText();
  if (NOT_FASTIFY.test(text)) return false;
  if (Node.isIdentifier(expr)) {
    for (const d of declarationsOf(expr)) {
      if (Node.isParameterDeclaration(d)) {
        const t = d.getTypeNode()?.getText() ?? '';
        if (/Fastify/.test(t)) return true;
      }
      if (Node.isVariableDeclaration(d)) {
        const init = d.getInitializer();
        if (init && Node.isCallExpression(init) && /fastify/i.test(init.getExpression().getText())) return true;
      }
    }
    return /^(fastify|app|server|instance|f|api|router|scope|plugin)$/i.test(text);
  }
  return /fastify|app|server/i.test(text);
}

function enclosingFunction(node: Node): Node | undefined {
  return node.getFirstAncestor((a) => Node.isFunctionDeclaration(a) || Node.isArrowFunction(a) || Node.isFunctionExpression(a) || Node.isMethodDeclaration(a));
}

function isFunctionLike(n: Node) {
  return Node.isArrowFunction(n) || Node.isFunctionExpression(n);
}

/** Resolve a handler expression to a symbol id, synthesizing one for inline functions. */
function handlerId(ctx: AnalysisContext, file: string, expr: Node | undefined, label: string): string | undefined {
  if (!expr) return undefined;
  if (isFunctionLike(expr)) {
    const existing = ctx.nodeToId.get(expr);
    if (existing) return existing;
    const id = `${file}#route:${label}`;
    if (!ctx.model.symbols[id]) {
      ctx.model.symbols[id] = {
        id, file, name: `«route» ${label}`, kind: 'function', signature: `«route» ${label}`,
        isAsync: Node.isArrowFunction(expr) || Node.isFunctionExpression(expr) ? expr.isAsync() : false,
        range: { start: expr.getStartLineNumber(), end: expr.getEndLineNumber() }, hash: hashText(expr.getText()),
      };
    }
    ctx.nodeToId.set(expr, id);
    return id;
  }
  const nameNode = Node.isPropertyAccessExpression(expr) ? expr.getNameNode() : expr;
  for (const d of declarationsOf(nameNode)) {
    const id = ctx.nodeToId.get(d) ?? (functionNodeOf(d) ? ctx.nodeToId.get(functionNodeOf(d)!) : undefined);
    if (id) return id;
  }
  return undefined;
}

function pluginNode(expr: Node): Node | undefined {
  if (isFunctionLike(expr)) return expr;
  if (Node.isCallExpression(expr)) {
    // fastify-plugin wrapper: fp(plugin) / fastifyPlugin(plugin)
    const arg = expr.getArguments()[0];
    const wrapped = arg ? pluginNode(arg) : undefined;
    if (wrapped) return wrapped;
    // Express: `app.use('/api', createRouter(deps))`, the routes are registered inside the factory
    const callee = expr.getExpression();
    return Node.isIdentifier(callee) || Node.isPropertyAccessExpression(callee) ? pluginNode(callee) : undefined;
  }
  const nameNode = Node.isPropertyAccessExpression(expr) ? expr.getNameNode() : expr;
  for (const d of declarationsOf(nameNode)) {
    const fn = functionNodeOf(d);
    if (fn) return fn;
    if (Node.isVariableDeclaration(d)) {
      const init = d.getInitializer();
      if (init && Node.isCallExpression(init)) return pluginNode(init);
    }
  }
  return undefined;
}

function frameworkOf(sf: SourceFile): string {
  const express = sf.getImportDeclarations().some((i) => i.getModuleSpecifierValue() === 'express')
    || /require\(\s*['"]express['"]\s*\)/.test(sf.getFullText());
  return express ? 'express' : 'fastify';
}

export class FastifyCollector {
  pending: PendingRoute[] = [];
  registrations: Registration[] = [];

  constructor(private ctx: AnalysisContext) {}

  scanFile(file: string, sf: SourceFile) {
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) this.scanCall(file, call);
  }

  private scanCall(file: string, call: CallExpression) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) return;
    const method = callee.getName();
    const receiver = callee.getExpression();
    const args = call.getArguments();

    if (method === 'register' && args.length >= 1 && isFastifyReceiver(receiver)) {
      const plugin = pluginNode(args[0]);
      const prefix = args[1] ? evalString(objectProp(args[1], 'prefix')) ?? '' : '';
      if (plugin) this.registrations.push({ plugin, prefix, site: call });
      return;
    }

    // Express: app.use('/prefix', router)
    if (method === 'use' && args.length >= 2 && isFastifyReceiver(receiver)) {
      const prefix = evalString(args[0]);
      const plugin = pluginNode(args[args.length - 1]);
      if (prefix !== null && prefix.startsWith('/') && plugin) this.registrations.push({ plugin, prefix, site: call });
      return;
    }

    if (method === 'route' && args.length === 1 && Node.isObjectLiteralExpression(args[0]) && isFastifyReceiver(receiver)) {
      const opts = args[0];
      const url = evalString(objectProp(opts, 'url') ?? objectProp(opts, 'path'));
      if (url === null) return;
      const mNode = objectProp(opts, 'method');
      const methods = mNode && Node.isArrayLiteralExpression(mNode)
        ? mNode.getElements().map((e) => evalString(e) ?? 'GET')
        : [evalString(mNode) ?? 'GET'];
      for (const m of methods) this.addRoute(file, call, m.toUpperCase(), url, objectProp(opts, 'handler'));
      return;
    }

    if (HTTP_METHODS.includes(method) && args.length >= 2 && isFastifyReceiver(receiver)) {
      const url = evalString(args[0]);
      if (url === null || !url.startsWith('/')) return;
      let handler: Node | undefined = args[args.length - 1];
      if (Node.isObjectLiteralExpression(handler)) handler = objectProp(handler, 'handler');
      this.addRoute(file, call, method === 'all' ? 'ALL' : method.toUpperCase(), url, handler);
    }
  }

  private addRoute(file: string, call: CallExpression, method: string, localPath: string, handlerExpr: Node | undefined) {
    const label = `${method} ${localPath}`;
    const handler = handlerId(this.ctx, file, handlerExpr, label);
    this.pending.push({
      localPath,
      container: enclosingFunction(call),
      route: { id: label, method, path: localPath, file, line: call.getStartLineNumber(), framework: frameworkOf(call.getSourceFile()), handler },
    });
  }

  /** Combine plugin prefixes (possibly nested) and emit final routes. */
  finalize(): Route[] {
    const prefixesOf = (fn: Node | undefined, depth: number): string[] => {
      if (!fn || depth > 8) return [''];
      const regs = this.registrations.filter((r) => r.plugin === fn);
      if (regs.length === 0) return [''];
      return regs.flatMap((r) => prefixesOf(enclosingFunction(r.site), depth + 1).map((outer) => joinPath(outer, r.prefix)));
    };
    const routes: Route[] = [];
    const seen = new Set<string>();
    for (const p of this.pending) {
      for (const prefix of prefixesOf(p.container, 0)) {
        const full = joinPath(prefix, p.localPath);
        const id = `${p.route.method} ${full}`;
        if (seen.has(id)) continue;
        seen.add(id);
        routes.push({ ...p.route, id, path: full });
      }
    }
    return routes;
  }
}

export function joinPath(a: string, b: string): string {
  const joined = `${a.replace(/\/+$/, '')}/${b.replace(/^\/+/, '')}`;
  const norm = joined.replace(/\/+/g, '/');
  return norm.length > 1 ? norm.replace(/\/$/, '') : norm;
}
