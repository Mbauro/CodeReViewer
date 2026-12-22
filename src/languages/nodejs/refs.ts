import path from 'node:path';
import { Node, SyntaxKind, type ClassDeclaration, type SourceFile, type Symbol as TsSymbol } from 'ts-morph';
import type { AnalysisContext } from './context.js';
import { relPath } from './context.js';
import { declarationsOfSymbol, functionNodeOf, hashText } from './util.js';

export const MODULE_UNIT = '<module>';

/** Class members that are units of their own; everything else in a class belongs to the class itself. */
function memberName(m: Node): string | undefined {
  if (Node.isConstructorDeclaration(m)) return 'constructor';
  if (Node.isMethodDeclaration(m) || Node.isGetAccessorDeclaration(m) || Node.isSetAccessorDeclaration(m)) return m.getName();
  if (Node.isPropertyDeclaration(m) && functionNodeOf(m)) return m.getName();
  return undefined;
}

function isTopLevel(n: Node | undefined): boolean {
  return !!n && Node.isSourceFile(n.getParent());
}

/** Name of the unit a top-level statement declares (variable statements are handled per declaration). */
function statementName(stmt: Node): string | undefined {
  if (Node.isFunctionDeclaration(stmt) || Node.isClassDeclaration(stmt)) return stmt.getName() ?? 'default';
  if (Node.isInterfaceDeclaration(stmt) || Node.isTypeAliasDeclaration(stmt) || Node.isEnumDeclaration(stmt) || Node.isModuleDeclaration(stmt)) return stmt.getName();
  if (Node.isExportAssignment(stmt)) return 'default';
  return undefined;
}

/** Unit id of the top-level declaration (or class member) that contains `decl`, if it is in the project. */
function unitOfDeclaration(ctx: AnalysisContext, decl: Node): string | undefined {
  const abs = decl.getSourceFile().getFilePath();
  if (!abs.startsWith(ctx.root + path.sep)) return undefined;
  const file = relPath(ctx.root, abs);
  if (!ctx.model.modules[file]) return undefined;
  let top: Node = decl;
  let member: Node | undefined;
  let variable: Node | undefined;
  for (let parent = top.getParent(); parent && !Node.isSourceFile(parent); parent = top.getParent()) {
    if (Node.isClassDeclaration(parent) && isTopLevel(parent)) member = top;
    if (Node.isVariableDeclaration(top) && isTopLevel(parent.getParent())) variable = top;
    top = parent;
  }
  if (Node.isVariableStatement(top)) {
    const nameNode = variable && Node.isVariableDeclaration(variable) ? variable.getNameNode() : undefined;
    return `${file}#${nameNode && Node.isIdentifier(nameNode) ? nameNode.getText() : MODULE_UNIT}`;
  }
  const name = statementName(top);
  if (!name) return `${file}#${MODULE_UNIT}`;
  const sub = member && memberName(member);
  return sub ? `${file}#${name}.${sub}` : `${file}#${name}`;
}

function symbolOf(id: Node): TsSymbol | undefined {
  const parent = id.getParent();
  // `{ foo }` names a property; what it uses is the variable
  if (parent && Node.isShorthandPropertyAssignment(parent)) return parent.getValueSymbol();
  return id.getSymbol();
}

/**
 * Splits a file into units (each top-level declaration, each method of a class, and the remaining module-level code)
 * and records, for each one, a hash of its text and which other units of the project it refers to by name.
 * This is what lets a change be followed to the code that really uses it, instead of to every importer of the file.
 */
export function collectRefs(ctx: AnalysisContext, file: string, sf: SourceFile) {
  // Only identifiers that could name an import or a top-level declaration are resolved (the costly part)
  const names = new Set<string>();
  const namespaces = new Set<string>();
  for (const imp of sf.getImportDeclarations()) {
    const def = imp.getDefaultImport();
    if (def) names.add(def.getText());
    for (const n of imp.getNamedImports()) names.add((n.getAliasNode() ?? n.getNameNode()).getText());
    const ns = imp.getNamespaceImport();
    if (ns) namespaces.add(ns.getText());
  }
  for (const stmt of sf.getStatements()) {
    const name = statementName(stmt);
    if (name) names.add(name);
    if (Node.isVariableStatement(stmt)) for (const d of stmt.getDeclarations()) if (Node.isIdentifier(d.getNameNode())) names.add(d.getName());
  }

  const units = new Map<string, { texts: string[]; uses: Set<string>; start: number; end: number }>();
  const unit = (id: string, node: Node) => {
    let u = units.get(id);
    if (!u) units.set(id, (u = { texts: [], uses: new Set(), start: node.getStartLineNumber(), end: node.getEndLineNumber() }));
    u.end = Math.max(u.end, node.getEndLineNumber());
    return u;
  };
  const scan = (id: string, node: Node, skip: Node[] = []) => {
    const u = unit(id, node);
    for (const ident of node.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (skip.some((s) => ident.getPos() >= s.getPos() && ident.getEnd() <= s.getEnd())) continue;
      let target: Node = ident;
      const text = ident.getText();
      if (namespaces.has(text)) {
        // `ns.foo`: what is used is `foo` of the imported module
        const parent = ident.getParent();
        if (parent && Node.isPropertyAccessExpression(parent) && parent.getExpression() === ident) target = parent.getNameNode();
        else if (parent && Node.isQualifiedName(parent) && parent.getLeft() === ident) target = parent.getRight();
        else continue;
      } else if (!names.has(text)) continue;
      for (const decl of declarationsOfSymbol(symbolOf(target))) {
        const used = unitOfDeclaration(ctx, decl);
        if (used && used !== id) u.uses.add(used);
      }
    }
  };

  const scanClass = (id: string, cls: ClassDeclaration) => {
    const members = cls.getMembers().filter((m) => memberName(m) !== undefined);
    // The class itself: heritage, fields, decorators... A change here concerns everyone who uses the class
    let shell = cls.getText();
    const base = cls.getStart();
    for (const m of [...members].reverse()) shell = shell.slice(0, m.getStart() - base) + shell.slice(m.getEnd() - base);
    unit(id, cls).texts.push(shell);
    scan(id, cls, members);
    for (const m of members) {
      const mid = `${id}.${memberName(m)}`;
      unit(mid, m).texts.push(m.getText());
      scan(mid, m);
    }
  };

  for (const stmt of sf.getStatements()) {
    if (Node.isImportDeclaration(stmt) || Node.isExportDeclaration(stmt)) continue; // re-exports are seen through
    if (Node.isClassDeclaration(stmt)) { scanClass(`${file}#${statementName(stmt)}`, stmt); continue; }
    if (Node.isVariableStatement(stmt)) {
      for (const d of stmt.getDeclarations()) {
        const id = `${file}#${Node.isIdentifier(d.getNameNode()) ? d.getName() : MODULE_UNIT}`;
        unit(id, d).texts.push(d.getText());
        scan(id, d);
      }
      continue;
    }
    const id = `${file}#${statementName(stmt) ?? MODULE_UNIT}`;
    unit(id, stmt).texts.push(stmt.getText());
    scan(id, stmt);
  }

  for (const [id, u] of units) {
    ctx.model.refs[id] = { file, hash: hashText(u.texts.join('\n')), uses: [...u.uses].sort(), range: { start: u.start, end: u.end } };
  }
}
