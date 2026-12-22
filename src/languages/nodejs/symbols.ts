import { Node, Scope, SourceFile, SyntaxKind, type ClassDeclaration, type InterfaceDeclaration, type ParameterDeclaration } from 'ts-morph';
import type { CodeSymbol } from '../../model/types.js';
import type { AnalysisContext } from './context.js';
import { declarationsOfSymbol, functionNodeOf, hashText } from './util.js';

function params(ps: ParameterDeclaration[]): string {
  return ps
    .map((p) => {
      const type = p.getTypeNode()?.getText();
      const name = p.getNameNode().getText().replace(/\s+/g, ' ');
      return `${p.isRestParameter() ? '...' : ''}${name}${p.hasQuestionToken() ? '?' : ''}${type ? `: ${type}` : ''}`;
    })
    .join(', ');
}

function compactType(t: string | undefined): string {
  if (!t) return '';
  const s = t.replace(/\s+/g, ' ');
  return s.length > 40 ? s.slice(0, 37) + '...' : s;
}

function scopeOf(n: Node): CodeSymbol['visibility'] {
  if ((Node.isScoped(n) || Node.isScopeable(n))) {
    const s = n.getScope();
    if (s === Scope.Private) return 'private';
    if (s === Scope.Protected) return 'protected';
  }
  if (Node.isPropertyNamed(n) && n.getName().startsWith('#')) return 'private';
  return 'public';
}

function add(ctx: AnalysisContext, sym: CodeSymbol, node: Node) {
  ctx.model.symbols[sym.id] = sym;
  ctx.nodeToId.set(node, sym.id);
}

function range(n: Node) {
  return { start: n.getStartLineNumber(), end: n.getEndLineNumber() };
}

function collectClass(ctx: AnalysisContext, file: string, cls: ClassDeclaration) {
  const name = cls.getName() ?? 'default';
  const id = `${file}#${name}`;
  add(ctx, {
    id, file, name, kind: 'class', signature: name,
    exported: cls.isExported() || cls.isDefaultExport(),
    range: range(cls), hash: hashText(cls.getText()),
  }, cls);

  for (const ctor of cls.getConstructors()) {
    add(ctx, {
      id: `${id}.constructor`, file, name: 'constructor', kind: 'constructor', parent: id,
      signature: `constructor(${params(ctor.getParameters())})`, visibility: scopeOf(ctor),
      range: range(ctor), hash: hashText(ctor.getText()),
    }, ctor);
    // TS parameter properties: constructor(private db: Db)
    for (const p of ctor.getParameters()) {
      if (!p.isParameterProperty()) continue;
      add(ctx, {
        id: `${id}.${p.getName()}`, file, name: p.getName(), kind: 'property', parent: id,
        signature: `${p.getName()}${p.getTypeNode() ? `: ${compactType(p.getTypeNode()!.getText())}` : ''}`,
        visibility: scopeOf(p), range: range(p), hash: hashText(p.getText()),
      }, p);
    }
  }
  for (const prop of cls.getProperties()) {
    const fn = functionNodeOf(prop);
    const pname = prop.getName();
    if (fn && (Node.isArrowFunction(fn) || Node.isFunctionExpression(fn))) {
      add(ctx, {
        id: `${id}.${pname}`, file, name: pname, kind: 'method', parent: id,
        signature: `${pname}(${params(fn.getParameters())})`, visibility: scopeOf(prop),
        isStatic: prop.isStatic(), isAsync: fn.isAsync(), range: range(prop), hash: hashText(prop.getText()),
      }, fn);
      ctx.nodeToId.set(prop, `${id}.${pname}`);
    } else {
      add(ctx, {
        id: `${id}.${pname}`, file, name: pname, kind: 'property', parent: id,
        signature: `${pname}${prop.getTypeNode() ? `: ${compactType(prop.getTypeNode()!.getText())}` : ''}`,
        visibility: scopeOf(prop), isStatic: prop.isStatic(), range: range(prop), hash: hashText(prop.getText()),
      }, prop);
    }
  }
  for (const m of cls.getMethods()) {
    const mname = m.getName();
    const ret = compactType(m.getReturnTypeNode()?.getText());
    add(ctx, {
      id: `${id}.${mname}`, file, name: mname, kind: 'method', parent: id,
      signature: `${mname}(${params(m.getParameters())})${ret ? ` ${ret}` : ''}`, visibility: scopeOf(m),
      isStatic: m.isStatic(), isAsync: m.isAsync(), isAbstract: m.isAbstract(), range: range(m), hash: hashText(m.getText()),
    }, m);
  }
  for (const acc of [...cls.getGetAccessors(), ...cls.getSetAccessors()]) {
    const aname = acc.getName();
    if (ctx.model.symbols[`${id}.${aname}`]) continue;
    add(ctx, {
      id: `${id}.${aname}`, file, name: aname, kind: 'property', parent: id, signature: aname,
      visibility: scopeOf(acc), range: range(acc), hash: hashText(acc.getText()),
    }, acc);
  }
}

/**
 * Interface members: method signatures, and properties whose type is a function
 * (`run: (x: string) => void`) are methods; the rest are properties. All are abstract.
 */
function collectInterface(ctx: AnalysisContext, file: string, itf: InterfaceDeclaration) {
  const name = itf.getName();
  const id = `${file}#${name}`;
  add(ctx, {
    id, file, name, kind: 'interface', signature: name,
    exported: itf.isExported() || itf.isDefaultExport(), range: range(itf), hash: hashText(itf.getText()),
  }, itf);

  for (const m of itf.getMethods()) {
    const mname = m.getName();
    if (ctx.model.symbols[`${id}.${mname}`]) continue; // overloads: keep the first
    const ret = compactType(m.getReturnTypeNode()?.getText());
    add(ctx, {
      id: `${id}.${mname}`, file, name: mname, kind: 'method', parent: id,
      signature: `${mname}${m.hasQuestionToken() ? '?' : ''}(${params(m.getParameters())})${ret ? ` ${ret}` : ''}`,
      visibility: 'public', isAbstract: true, range: range(m), hash: hashText(m.getText()),
    }, m);
  }
  for (const p of itf.getProperties()) {
    const pname = p.getName();
    const typeNode = p.getTypeNode();
    const optional = p.hasQuestionToken() ? '?' : '';
    if (typeNode && Node.isFunctionTypeNode(typeNode)) {
      const ret = compactType(typeNode.getReturnTypeNode()?.getText());
      add(ctx, {
        id: `${id}.${pname}`, file, name: pname, kind: 'method', parent: id,
        signature: `${pname}${optional}(${params(typeNode.getParameters())})${ret ? ` ${ret}` : ''}`,
        visibility: 'public', isAbstract: true, range: range(p), hash: hashText(p.getText()),
      }, p);
    } else {
      add(ctx, {
        id: `${id}.${pname}`, file, name: pname, kind: 'property', parent: id,
        signature: `${pname}${optional}${typeNode ? `: ${compactType(typeNode.getText())}` : ''}`,
        visibility: 'public', range: range(p), hash: hashText(p.getText()),
      }, p);
    }
  }
}

/** Name of the top-level function or variable a node is written in. */
function ownerName(node: Node): string | undefined {
  let top: Node = node;
  let variable: Node | undefined;
  for (let parent = top.getParent(); parent && !Node.isSourceFile(parent); parent = top.getParent()) {
    if (Node.isVariableDeclaration(top)) variable = top;
    top = parent;
  }
  if (Node.isFunctionDeclaration(top)) return top.getName() ?? 'default';
  if (Node.isVariableStatement(top) && variable && Node.isVariableDeclaration(variable)) {
    const name = variable.getNameNode();
    return Node.isIdentifier(name) ? name.getText() : undefined;
  }
  if (Node.isExportAssignment(top)) return 'default';
  return undefined;
}

/** Is this object what a function returns, or the value of a variable? (not an options bag passed to a call) */
function isServiceObject(obj: Node): boolean {
  let parent = obj.getParent();
  while (parent && (Node.isParenthesizedExpression(parent) || Node.isAsExpression(parent) || Node.isSatisfiesExpression(parent))) parent = parent.getParent();
  if (!parent) return false;
  if (Node.isReturnStatement(parent) || Node.isVariableDeclaration(parent) || Node.isExportAssignment(parent)) return true;
  if (Node.isArrowFunction(parent)) return true; // `() => ({ ... })`
  if (Node.isCallExpression(parent)) return /^Object\.freeze$/.test(parent.getExpression().getText()) && isServiceObject(parent);
  return false;
}

/**
 * Functions of an object a factory returns or a variable holds (`return { async register() {} }`, `{ save: () => {} }`,
 * `{ save }` naming a local function): the usual shape of services without classes. Id: `<file>#<owner>.<name>`.
 */
function collectObjectMembers(ctx: AnalysisContext, file: string, sf: SourceFile) {
  for (const obj of sf.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
    if (!isServiceObject(obj)) continue;
    const owner = ownerName(obj);
    if (!owner) continue;
    for (const prop of obj.getProperties()) {
      let fn: Node | undefined;
      let name: string | undefined;
      if (Node.isMethodDeclaration(prop)) { fn = prop; name = prop.getName(); }
      else if (Node.isPropertyAssignment(prop)) {
        name = prop.getName();
        const init = prop.getInitializer();
        fn = functionNodeOf(prop) ?? (init && Node.isIdentifier(init) ? declarationsOfSymbol(init.getSymbol()).map(functionNodeOf).find(Boolean) : undefined);
      } else if (Node.isShorthandPropertyAssignment(prop)) {
        name = prop.getName();
        fn = declarationsOfSymbol(prop.getValueSymbol()).map(functionNodeOf).find(Boolean);
      }
      if (!fn || !name || fn.getSourceFile() !== sf) continue;
      if (!(Node.isMethodDeclaration(fn) || Node.isArrowFunction(fn) || Node.isFunctionExpression(fn) || Node.isFunctionDeclaration(fn))) continue;
      const known = ctx.nodeToId.get(fn);
      if (known) { ctx.nodeToId.set(prop, known); continue; } // a function that is a symbol already
      const id = `${file}#${owner}.${name}`;
      if (ctx.model.symbols[id]) continue;
      add(ctx, {
        id, file, name, kind: 'function', signature: `${name}(${params(fn.getParameters())})`,
        isAsync: fn.isAsync(), range: range(fn === prop ? prop : fn), hash: hashText(fn.getText()),
      }, fn);
      ctx.nodeToId.set(prop, id);
    }
  }
}

export function collectSymbols(ctx: AnalysisContext, file: string, sf: SourceFile) {
  for (const fn of sf.getFunctions()) {
    const name = fn.getName() ?? 'default';
    const ret = compactType(fn.getReturnTypeNode()?.getText());
    add(ctx, {
      id: `${file}#${name}`, file, name, kind: 'function',
      signature: `${name}(${params(fn.getParameters())})${ret ? ` ${ret}` : ''}`,
      isAsync: fn.isAsync(), exported: fn.isExported() || fn.isDefaultExport(),
      range: range(fn), hash: hashText(fn.getText()),
    }, fn);
  }
  for (const cls of sf.getClasses()) collectClass(ctx, file, cls);
  for (const itf of sf.getInterfaces()) collectInterface(ctx, file, itf);
  for (const vs of sf.getVariableStatements()) {
    for (const d of vs.getDeclarations()) {
      const fn = functionNodeOf(d);
      if (!fn || !(Node.isArrowFunction(fn) || Node.isFunctionExpression(fn))) continue;
      const name = d.getName();
      const id = `${file}#${name}`;
      add(ctx, {
        id, file, name, kind: 'function', signature: `${name}(${params(fn.getParameters())})`,
        isAsync: fn.isAsync(), exported: vs.isExported(), range: range(vs), hash: hashText(d.getText()),
      }, fn);
      ctx.nodeToId.set(d, id);
    }
  }
  // export default (async) () => {} / function () {}
  for (const ea of sf.getExportAssignments()) {
    const expr = ea.getExpression();
    if ((Node.isArrowFunction(expr) || Node.isFunctionExpression(expr)) && !ctx.model.symbols[`${file}#default`]) {
      add(ctx, {
        id: `${file}#default`, file, name: 'default', kind: 'function', signature: `default(${params(expr.getParameters())})`,
        isAsync: expr.isAsync(), exported: true, range: range(ea), hash: hashText(ea.getText()),
      }, expr);
    }
  }
  collectObjectMembers(ctx, file, sf);
}
