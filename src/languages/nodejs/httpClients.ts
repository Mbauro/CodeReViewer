import { Node, SyntaxKind, type SourceFile } from 'ts-morph';
import type { AnalysisContext } from './context.js';
import { evalString, objectProp } from './util.js';

const CLIENT_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'request'];
const CLIENT_RECEIVER = /(^|\.)(axios|http|api|client|apiClient|httpClient|\$http|ky|got|instance|request|superagent)$/i;

/** `http://host:3000/api/users/*?x=1` -> `/api/users/*` */
export function normalizeUrl(raw: string): string | null {
  let s = raw.trim();
  s = s.replace(/^[a-z]+:\/\/[^/]+/i, ''); // absolute url
  s = s.replace(/^\*(?=\/)/, ''); // `${BASE}/api` with unknown BASE
  s = s.replace(/[?#].*$/, '');
  if (!s.startsWith('/')) return null;
  s = s.replace(/\*+/g, '*').replace(/\/+/g, '/');
  return s.length > 1 ? s.replace(/\/$/, '') : s;
}

function enclosingSymbol(ctx: AnalysisContext, node: Node, file: string): string {
  let cur: Node | undefined = node.getParent();
  while (cur) {
    const id = ctx.nodeToId.get(cur);
    if (id) {
      const kind = ctx.model.symbols[id]?.kind;
      if (kind === 'function' || kind === 'method' || kind === 'constructor') return id;
    }
    cur = cur.getParent();
  }
  return `${file}#<module>`;
}

export function collectHttpCalls(ctx: AnalysisContext, file: string, sf: SourceFile) {
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    const args = call.getArguments();
    let library: string | null = null;
    let method = 'GET';
    let urlNode: Node | undefined;

    if (Node.isIdentifier(callee) && callee.getText() === 'fetch') {
      library = 'fetch';
      urlNode = args[0];
      const m = args[1] ? evalString(objectProp(args[1], 'method')) : null;
      if (m) method = m.toUpperCase();
    } else if (Node.isIdentifier(callee) && callee.getText() === 'axios' && args[0]) {
      library = 'axios';
      if (Node.isObjectLiteralExpression(args[0])) {
        urlNode = objectProp(args[0], 'url');
        method = (evalString(objectProp(args[0], 'method')) ?? 'GET').toUpperCase();
      } else {
        urlNode = args[0];
        const m = args[1] ? evalString(objectProp(args[1], 'method')) : null;
        if (m) method = m.toUpperCase();
      }
    } else if (Node.isPropertyAccessExpression(callee) && CLIENT_METHODS.includes(callee.getName()) && CLIENT_RECEIVER.test(callee.getExpression().getText())) {
      library = callee.getExpression().getText().split('.').pop()!;
      const name = callee.getName();
      if (name === 'request' && args[0] && Node.isObjectLiteralExpression(args[0])) {
        urlNode = objectProp(args[0], 'url');
        method = (evalString(objectProp(args[0], 'method')) ?? 'GET').toUpperCase();
      } else {
        urlNode = args[0];
        method = name.toUpperCase();
      }
      // a function argument means this is a route registration, not a client call
      if (args.some((a) => Node.isArrowFunction(a) || Node.isFunctionExpression(a))) continue;
    }
    if (!library || !urlNode) continue;
    const raw = evalString(urlNode);
    if (raw === null) continue;
    const pathPattern = normalizeUrl(raw);
    if (!pathPattern) continue;
    ctx.model.httpCalls.push({
      from: enclosingSymbol(ctx, call, file),
      file, line: call.getStartLineNumber(), method, pathPattern, raw: urlNode.getText(), library,
    });
  }
}
