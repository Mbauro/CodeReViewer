import type { Diagram, DiagramElement, Side } from '../model/review.js';
import type { ChangeStatus } from '../model/types.js';
import type { Flow, FlowBlock } from '../analysis/flows.js';
import { condition, plain, STATUS_STYLE } from './mermaid.js';

export interface StepStatusFn {
  (step: Flow['steps'][number]): ChangeStatus;
}

/** Mermaid sequence diagram of a route flow; changed steps are highlighted with colored rects. */
export function sequenceDiagram(flow: Flow, side: Side, statusOf: StepStatusFn): Diagram {
  const alias = new Map<string, string>();
  flow.participants.forEach((p, i) => alias.set(p.key, `P${i}`));
  const lines = ['sequenceDiagram', '  autonumber'];
  for (const p of flow.participants) {
    const kw = p.kind === 'client' ? 'actor' : 'participant';
    lines.push(`  ${kw} ${alias.get(p.key)} as ${plain(p.label)}`);
  }
  const elements: DiagramElement[] = [];
  for (const p of flow.participants) {
    elements.push({ type: 'node', match: plain(p.label), status: 'unchanged', file: p.file, entityId: p.key.startsWith('client:') ? p.file : p.key });
  }
  if (flow.steps.length === 0) {
    lines.push(`  Note over ${alias.get('fastify')}: handler not resolved statically`);
  }
  // Calls made only in a branch, a loop or a `catch` are drawn inside a box saying when.
  const branches = new Map<string, Set<number>>();
  for (const step of flow.steps) for (const b of step.blocks ?? []) {
    if (b.kind === 'if') branches.set(b.group, (branches.get(b.group) ?? new Set()).add(b.branch ?? 0));
  }
  const open: FlowBlock[] = [];
  const same = (a: FlowBlock, b: FlowBlock) => a.group === b.group && a.branch === b.branch;
  const opener = (b: FlowBlock) => {
    if (b.kind === 'loop') return `loop ${condition(b.text)}`;
    if (b.kind === 'catch') return `opt ${condition(b.text)}`;
    return `${(branches.get(b.group)?.size ?? 1) > 1 ? 'alt' : 'opt'} if ${condition(b.text)}`;
  };
  const enter = (path: FlowBlock[]) => {
    let keep = 0;
    while (keep < open.length && keep < path.length && same(open[keep], path[keep])) keep++;
    const next = path[keep];
    const other = open[keep];
    const sibling = next && other && next.kind === 'if' && other.group === next.group;
    while (open.length > keep + (sibling ? 1 : 0)) { open.pop(); lines.push('  end'); }
    if (sibling) {
      lines.push(`  else ${next.last ? 'else' : `else if ${condition(next.text)}`}`);
      open[keep] = next;
      keep++;
    }
    for (const b of path.slice(keep)) { lines.push(`  ${opener(b)}`); open.push(b); }
  };
  for (const step of flow.steps) {
    enter(step.blocks ?? []);
    const status = statusOf(step);
    const text = plain(step.label);
    const arrow = `  ${alias.get(step.from)}->>${alias.get(step.to)}: ${text}`;
    if (status !== 'unchanged') {
      lines.push(`  rect ${STATUS_STYLE[status].rect}`, `  ${arrow}`, '  end');
    } else {
      lines.push(arrow);
    }
    elements.push({ type: 'message', match: text, status, entityId: step.entityId, file: step.file, line: step.line, side });
  }
  enter([]);
  return { kind: 'sequenceDiagram', code: lines.join('\n'), elements };
}
