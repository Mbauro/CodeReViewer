import { Node, type ExpressionWithTypeArguments, type SourceFile } from 'ts-morph';
import type { EdgeKind } from '../../model/types.js';
import type { AnalysisContext } from './context.js';
import { declarationsOf } from './util.js';

/** `class A extends B implements C`, `interface I extends J` -> type edges between project types. */
export function collectHeritage(ctx: AnalysisContext, sf: SourceFile) {
  const link = (fromNode: Node, clause: ExpressionWithTypeArguments, kind: EdgeKind) => {
    const from = ctx.nodeToId.get(fromNode);
    if (!from) return;
    const expr = clause.getExpression();
    const nameNode = Node.isPropertyAccessExpression(expr) ? expr.getNameNode() : expr;
    for (const d of declarationsOf(nameNode)) {
      const to = ctx.nodeToId.get(d);
      if (to && to !== from) {
        ctx.model.edges.push({ kind, from, to, line: clause.getStartLineNumber() });
        return;
      }
    }
  };
  for (const cls of sf.getClasses()) {
    const ext = cls.getExtends();
    if (ext) link(cls, ext, 'extends');
    for (const impl of cls.getImplements()) link(cls, impl, 'implements');
  }
  for (const itf of sf.getInterfaces()) {
    for (const ext of itf.getExtends()) link(itf, ext, 'extends');
  }
}
