import { Node, SyntaxKind } from 'ts-morph';
import type { CallBlock } from '../../model/types.js';

const MAX_TEXT = 48;

function short(node: Node): string {
  const text = node.getText().replace(/\s+/g, ' ').trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

const not = (node: Node) => `not (${short(node)})`;

/** The first `if` of an `if … else if … else` chain, and the position of `node` in it. */
function chainOf(node: Node): { root: Node; index: number } {
  let root = node;
  let index = 0;
  for (;;) {
    const parent = root.getParent();
    if (parent && Node.isIfStatement(parent) && parent.getElseStatement() === root) { root = parent; index++; } else break;
  }
  return { root, index };
}

/**
 * The conditions under which a call runs, outermost first: the branches, loops and `catch` blocks written around it
 * inside the function `root`. Empty for a call the function always makes.
 */
export function callBlocks(call: Node, root: Node): CallBlock[] {
  const blocks: CallBlock[] = [];
  let child: Node = call;
  for (let parent = child.getParent(); parent && child !== root; child = parent, parent = parent.getParent()) {
    const line = parent.getStartLineNumber();
    if (Node.isIfStatement(parent)) {
      if (child === parent.getExpression()) continue;
      const { root: first, index } = chainOf(parent);
      const at = first.getStartLineNumber();
      if (child === parent.getThenStatement()) blocks.push({ kind: 'if', line: at, branch: index, text: short(parent.getExpression()) });
      // an `else if` is reported by the inner `if`
      else if (!Node.isIfStatement(child)) blocks.push({ kind: 'if', line: at, branch: index + 1, text: not(parent.getExpression()), last: true });
    } else if (Node.isConditionalExpression(parent)) {
      if (child === parent.getWhenTrue()) blocks.push({ kind: 'if', line, branch: 0, text: short(parent.getCondition()) });
      else if (child === parent.getWhenFalse()) blocks.push({ kind: 'if', line, branch: 1, text: not(parent.getCondition()), last: true });
    } else if (Node.isBinaryExpression(parent) && child === parent.getRight()) {
      const op = parent.getOperatorToken().getKind();
      if (op === SyntaxKind.AmpersandAmpersandToken) blocks.push({ kind: 'if', line, branch: 0, text: short(parent.getLeft()) });
      else if (op === SyntaxKind.BarBarToken || op === SyntaxKind.QuestionQuestionToken) blocks.push({ kind: 'if', line, branch: 0, text: not(parent.getLeft()) });
    } else if (Node.isCaseClause(parent) || Node.isDefaultClause(parent)) {
      if (Node.isCaseClause(parent) && child === parent.getExpression()) continue;
      const sw = parent.getFirstAncestorByKind(SyntaxKind.SwitchStatement);
      if (!sw) continue;
      const subject = short(sw.getExpression());
      blocks.push(Node.isCaseClause(parent)
        ? { kind: 'if', line: sw.getStartLineNumber(), branch: sw.getClauses().indexOf(parent), text: `${subject} is ${short(parent.getExpression())}` }
        : { kind: 'if', line: sw.getStartLineNumber(), branch: sw.getClauses().indexOf(parent), text: `${subject} is any other value`, last: true });
    } else if (Node.isCatchClause(parent)) {
      blocks.push({ kind: 'catch', line, text: 'on error' });
    } else if (Node.isForOfStatement(parent) || Node.isForInStatement(parent)) {
      if (child !== parent.getStatement()) continue;
      const init = parent.getInitializer().getText().replace(/^(const|let|var)\s+/, '');
      blocks.push({ kind: 'loop', line, text: `for each ${init} ${Node.isForOfStatement(parent) ? 'of' : 'in'} ${short(parent.getExpression())}` });
    } else if (Node.isWhileStatement(parent) || Node.isDoStatement(parent)) {
      if (child !== parent.getStatement()) continue;
      blocks.push({ kind: 'loop', line, text: `while ${short(parent.getExpression())}` });
    } else if (Node.isForStatement(parent)) {
      if (child !== parent.getStatement()) continue;
      const cond = parent.getCondition();
      blocks.push({ kind: 'loop', line, text: cond ? `while ${short(cond)}` : 'loop' });
    }
  }
  return blocks.reverse();
}

export const sameBlock = (a: CallBlock, b: CallBlock) => a.kind === b.kind && a.line === b.line && a.branch === b.branch;

/** What two calls to the same function have in common: the blocks around both. */
export function commonBlocks(a: CallBlock[], b: CallBlock[]): CallBlock[] {
  let i = 0;
  while (i < a.length && i < b.length && sameBlock(a[i], b[i])) i++;
  return a.slice(0, i);
}
