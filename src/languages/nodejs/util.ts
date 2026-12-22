import { createHash } from 'node:crypto';
import { Node, type Symbol as TsSymbol } from 'ts-morph';

export function hashText(text: string): string {
  const normalized = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return createHash('sha1').update(normalized).digest('hex').slice(0, 16);
}

/** Resolve identifiers through imports to their declarations. */
export function declarationsOf(node: Node): Node[] {
  return declarationsOfSymbol(node.getSymbol());
}

export function declarationsOfSymbol(symbol: TsSymbol | undefined): Node[] {
  if (!symbol) return [];
  if (symbol.isAlias()) {
    const aliased = symbol.getAliasedSymbol();
    if (aliased) symbol = aliased;
  }
  const decls = symbol.getDeclarations();
  // `export default foo` -> follow to foo
  return decls.flatMap((d) => {
    if (Node.isExportAssignment(d)) {
      const expr = d.getExpression();
      return Node.isIdentifier(expr) ? declarationsOf(expr) : [expr];
    }
    if (Node.isImportSpecifier(d) || Node.isImportClause(d) || Node.isNamespaceImport(d)) return [];
    return [d];
  });
}

/** Turn a VariableDeclaration with a function initializer into the function node itself. */
export function functionNodeOf(decl: Node): Node | undefined {
  if (Node.isFunctionDeclaration(decl) || Node.isMethodDeclaration(decl) || Node.isArrowFunction(decl) || Node.isFunctionExpression(decl) || Node.isConstructorDeclaration(decl)) return decl;
  if (Node.isVariableDeclaration(decl) || Node.isPropertyDeclaration(decl) || Node.isPropertyAssignment(decl)) {
    const init = decl.getInitializer();
    if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) return init;
  }
  return undefined;
}

/**
 * Best-effort static evaluation of a string-ish expression.
 * Unknown parts become `*`.
 */
export function evalString(node: Node | undefined, depth = 0): string | null {
  if (!node || depth > 6) return null;
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) return node.getLiteralValue();
  if (Node.isTemplateExpression(node)) {
    let out = node.getHead().getLiteralText();
    for (const span of node.getTemplateSpans()) {
      out += evalString(span.getExpression(), depth + 1) ?? '*';
      out += span.getLiteral().getLiteralText();
    }
    return out;
  }
  if (Node.isParenthesizedExpression(node) || Node.isAsExpression(node)) return evalString(node.getExpression(), depth + 1);
  if (Node.isBinaryExpression(node) && node.getOperatorToken().getText() === '+') {
    const l = evalString(node.getLeft(), depth + 1);
    const r = evalString(node.getRight(), depth + 1);
    if (l === null && r === null) return null;
    return (l ?? '*') + (r ?? '*');
  }
  if (Node.isIdentifier(node)) {
    for (const d of declarationsOf(node)) {
      if (Node.isVariableDeclaration(d)) {
        const init = d.getInitializer();
        if (init) return evalString(init, depth + 1);
      }
    }
  }
  return null;
}

export function objectProp(obj: Node, name: string): Node | undefined {
  if (!Node.isObjectLiteralExpression(obj)) return undefined;
  const p = obj.getProperty(name);
  if (!p) return undefined;
  if (Node.isPropertyAssignment(p)) return p.getInitializer();
  if (Node.isShorthandPropertyAssignment(p)) return p.getNameNode();
  if (Node.isMethodDeclaration(p)) return p;
  return undefined;
}
