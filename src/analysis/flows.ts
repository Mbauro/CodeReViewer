import type { CallBlock, ChangeStatus, CodeSymbol, Edge, HttpClientCall, ProjectModel, Route } from '../model/types.js';
import type { FlowRow } from '../model/review.js';

export const MAX_FLOW_DEPTH = 4;

export interface FlowParticipant {
  key: string;
  label: string;
  kind: 'client' | 'framework' | 'class' | 'module';
  file?: string;
}

export interface FlowStep {
  from: string; // participant key
  to: string;
  label: string;
  /** symbol id being called (or client caller for the HTTP request step) */
  entityId?: string;
  /** call edge key when the step comes from the call graph */
  edge?: string;
  file?: string;
  line?: number;
  depth: number;
  /** Blocks (branch, loop, catch) the step is drawn in, outermost first */
  blocks?: FlowBlock[];
}

export interface FlowBlock extends CallBlock {
  /** Same statement, in the same run of the same function: the branches of one `if` share it */
  group: string;
}

export interface OutgoingCall { to: string; line: number; blocks?: CallBlock[]; throws?: boolean }

/** Calls made by each function, in source order. */
export function outgoingCalls(model: ProjectModel): Map<string, OutgoingCall[]> {
  const outgoing = new Map<string, OutgoingCall[]>();
  for (const e of model.edges as Edge[]) {
    if (e.kind !== 'call' || !model.symbols[e.to]) continue;
    const call = { to: e.to, line: e.line ?? 0, blocks: e.blocks, throws: e.throws };
    const list = outgoing.get(e.from);
    if (list) list.push(call); else outgoing.set(e.from, [call]);
  }
  for (const list of outgoing.values()) list.sort((a, b) => a.line - b.line);
  return outgoing;
}

/** Blocks of a call made during run number `run` of a function, under the blocks that function was called in. */
export function stepBlocks(outer: FlowBlock[], call: OutgoingCall, run: number): FlowBlock[] | undefined {
  const own = (call.blocks ?? []).map((b) => ({ ...b, group: `${run}:${b.kind}:${b.line}` }));
  const all = [...outer, ...own];
  return all.length > 0 ? all : undefined;
}

export const stepLabel = (target: CodeSymbol, call: OutgoingCall) => `${call.throws ? 'throw ' : ''}${callLabel(target)}`;

export interface Flow {
  route: Route;
  participants: FlowParticipant[];
  steps: FlowStep[];
}

const base = (f: string) => f.split('/').pop() ?? f;

export function participantFor(sym: CodeSymbol, model: ProjectModel): FlowParticipant {
  if (sym.parent && model.symbols[sym.parent]) {
    const cls = model.symbols[sym.parent];
    return { key: cls.id, label: cls.name, kind: 'class', file: cls.file };
  }
  return { key: sym.file, label: base(sym.file), kind: 'module', file: sym.file };
}

export function callLabel(sym: CodeSymbol): string {
  if (sym.id.includes('#route:')) return 'handler';
  if (sym.kind === 'constructor') return `new ${sym.parent?.split('#').pop()}()`;
  return `${sym.name}()`;
}

export function buildFlow(route: Route, model: ProjectModel, clients: HttpClientCall[]): Flow {
  const participants = new Map<string, FlowParticipant>();
  const steps: FlowStep[] = [];
  const addP = (p: FlowParticipant) => { if (!participants.has(p.key)) participants.set(p.key, p); return p.key; };

  for (const c of clients) {
    const key = addP({ key: `client:${c.file}`, label: `Client ${base(c.file)}`, kind: 'client', file: c.file });
    const caller = model.symbols[c.from];
    steps.push({
      from: key, to: 'fastify', label: `${c.method} ${c.pathPattern}${caller ? ` (${caller.name})` : ''}`,
      entityId: caller?.id ?? c.from, file: c.file, line: c.line, depth: 0,
    });
  }
  addP({ key: 'fastify', label: `${route.framework === 'express' ? 'Express' : 'Fastify'} ${route.method} ${route.path}`, kind: 'framework', file: route.file });
  // Keep the framework participant right after clients
  const handler = route.handler ? model.symbols[route.handler] : undefined;
  if (!handler) return { route, participants: [...participants.values()], steps };

  const hp = addP(participantFor(handler, model));
  steps.push({ from: 'fastify', to: hp, label: callLabel(handler), entityId: handler.id, file: handler.file, line: handler.range.start, depth: 1 });

  const outgoing = outgoingCalls(model);
  const visiting = new Set<string>();
  let runs = 0;
  const walk = (symId: string, depth: number, outer: FlowBlock[]) => {
    if (depth > MAX_FLOW_DEPTH || visiting.has(symId)) return;
    visiting.add(symId);
    const run = runs++;
    const from = model.symbols[symId];
    const fromP = participantFor(from, model).key;
    for (const c of outgoing.get(symId) ?? []) {
      const target = model.symbols[c.to];
      const toP = addP(participantFor(target, model));
      const blocks = stepBlocks(outer, c, run);
      steps.push({
        from: fromP, to: toP, label: stepLabel(target, c), entityId: target.id, edge: `call:${symId}->${c.to}`,
        file: target.file, line: target.range.start, depth: depth + 1, blocks,
      });
      walk(c.to, depth + 1, blocks ?? []);
    }
    visiting.delete(symId);
  };
  walk(handler.id, 1, []);
  return { route, participants: [...participants.values()], steps };
}

// The text of a final `else` is already the condition negated
const blockText = (b: CallBlock) => (b.kind === 'if' ? `if ${b.text}` : b.text);

/** The steps of a flow with the full name of what is called, for showing them as a list. */
export function flowRows(flow: Flow, model: ProjectModel, statusOf: (step: FlowStep) => ChangeStatus): FlowRow[] {
  const nameOf = (step: FlowStep) => {
    const sym = step.entityId ? model.symbols[step.entityId] : undefined;
    if (!sym) return step.label;
    if (sym.id.includes('#route:')) return `${flow.route.method} handler`;
    if (sym.kind === 'constructor') return callLabel(sym);
    return `${step.label.startsWith('throw ') ? 'throw ' : ''}${sym.parent ? `${sym.parent.split('#').pop()}.` : ''}${callLabel(sym)}`;
  };
  return flow.steps.map((step) => {
    const block = step.blocks?.at(-1);
    return { name: nameOf(step), file: step.file, line: step.line, depth: step.depth, status: statusOf(step), ...(block ? { when: blockText(block) } : {}) };
  });
}
