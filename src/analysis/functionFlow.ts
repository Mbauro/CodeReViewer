import type { ChangeStatus, CodeSymbol, ProjectModel } from '../model/types.js';
import type { DiagramElement, FunctionFlowView, Side, SymbolChange } from '../model/review.js';
import { sequenceDiagram } from '../diagrams/sequence.js';
import { plain } from '../diagrams/mermaid.js';
import { callLabel, outgoingCalls, participantFor, stepBlocks, stepLabel, type Flow, type FlowBlock, type FlowParticipant, type FlowStep } from './flows.js';

export const DEFAULT_FLOW_DEPTH = 2;
export const MAX_FUNCTION_FLOW_DEPTH = 6;
export const MAX_FLOW_STEPS = 25;
const OPEN = '▾';
const CLOSED = '▸';

const CALLABLE = new Set(['function', 'method', 'constructor']);

/** The innermost function, method or constructor written around a line of a file. */
export function symbolAt(model: ProjectModel, file: string, line: number): CodeSymbol | undefined {
  let best: CodeSymbol | undefined;
  for (const sym of Object.values(model.symbols)) {
    if (sym.file !== file || !CALLABLE.has(sym.kind) || sym.range.start > line || sym.range.end < line) continue;
    if (!best || sym.range.end - sym.range.start <= best.range.end - best.range.start) best = sym;
  }
  return best;
}

export interface FunctionFlowOptions {
  /** How many levels of calls are followed from the starting function */
  depth?: number;
  /** Functions whose calls are shown although they are deeper than `depth` */
  expanded?: string[];
  maxSteps?: number;
}

interface Built {
  flow: Flow;
  /** For each step, the function whose calls it hides or shows on request */
  toggles: Array<{ id: string; open: boolean } | undefined>;
  /** Calls left out because the diagram was full */
  omitted: number;
}

/**
 * The calls a function makes, as a sequence, kept readable: only code of the project, followed `depth` levels down
 * (deeper calls stay closed until asked for), each function opened once, and no more than `maxSteps` arrows.
 */
export function buildFunctionFlow(model: ProjectModel, entry: CodeSymbol, opts: FunctionFlowOptions = {}): Built {
  const depth = Math.max(1, Math.min(MAX_FUNCTION_FLOW_DEPTH, opts.depth ?? DEFAULT_FLOW_DEPTH));
  const expanded = new Set(opts.expanded ?? []);
  const maxSteps = opts.maxSteps ?? MAX_FLOW_STEPS;
  const participants = new Map<string, FlowParticipant>();
  const addP = (p: FlowParticipant) => { if (!participants.has(p.key)) participants.set(p.key, p); return p.key; };
  const steps: FlowStep[] = [];
  const toggles: Built['toggles'] = [];
  let omitted = 0;

  const outgoing = outgoingCalls(model);

  const caller = addP({ key: 'fastify', label: 'Caller', kind: 'client' });
  steps.push({ from: caller, to: addP(participantFor(entry, model)), label: callLabel(entry), entityId: entry.id, file: entry.file, line: entry.range.start, depth: 1 });
  toggles.push(undefined);

  const opened = new Set<string>([entry.id]);
  let runs = 0;
  const walk = (symId: string, level: number, outer: FlowBlock[]) => {
    const fromP = participantFor(model.symbols[symId], model).key;
    const run = runs++;
    for (const c of outgoing.get(symId) ?? []) {
      if (steps.length >= maxSteps) { omitted++; continue; }
      const target = model.symbols[c.to];
      const hasCalls = (outgoing.get(c.to) ?? []).length > 0 && !opened.has(c.to);
      const asked = expanded.has(c.to);
      const open = hasCalls && (level < depth || asked);
      const mark = !hasCalls ? '' : open ? (asked && level >= depth ? ` ${OPEN}` : '') : ` ${CLOSED}`;
      const blocks = stepBlocks(outer, c, run);
      steps.push({
        from: fromP, to: addP(participantFor(target, model)), label: `${stepLabel(target, c)}${mark}`, entityId: target.id,
        edge: `call:${symId}->${c.to}`, file: target.file, line: target.range.start, depth: level + 1, blocks,
      });
      toggles.push(mark ? { id: c.to, open } : undefined);
      if (open) { opened.add(c.to); walk(c.to, level + 1, blocks ?? []); }
    }
  };
  walk(entry.id, 1, []);
  return { flow: { route: { id: entry.id, method: '', path: '', file: entry.file, line: entry.range.start, framework: '' }, participants: [...participants.values()], steps }, toggles, omitted };
}

/** Diagram of the calls made from the function around a line (or with a given id), for one version of the code. */
export function functionFlowView(
  model: ProjectModel, changes: SymbolChange[], side: Side,
  at: { id?: string; file?: string; line?: number }, opts: FunctionFlowOptions = {},
): FunctionFlowView | null {
  const entry = at.id ? model.symbols[at.id] : at.file && at.line ? symbolAt(model, at.file, at.line) : undefined;
  if (!entry || !CALLABLE.has(entry.kind)) return null;
  const { flow, toggles, omitted } = buildFunctionFlow(model, entry, opts);
  const status = new Map(changes.map((s) => [s.id, s.status]));
  const diagram = sequenceDiagram(flow, side, (step): ChangeStatus => {
    const s = step.entityId ? status.get(step.entityId) : undefined;
    return s === 'modified' || (s === 'added' && side === 'head') || (s === 'removed' && side === 'base') ? s : 'unchanged';
  });
  const messages = diagram.elements.filter((e: DiagramElement) => e.type === 'message');
  messages.forEach((el, i) => { if (toggles[i]) el.toggle = toggles[i]; });
  if (omitted > 0 && flow.participants.length > 1) {
    diagram.code += `\n  Note over P0,P${flow.participants.length - 1}: ${plain(`${omitted} more calls not shown`)}`;
  }
  const owner = entry.parent ? `${entry.parent.split('#').pop()}.` : '';
  return {
    symbol: { id: entry.id, name: entry.id.includes('#route:') ? entry.name : `${owner}${entry.name}`, file: entry.file, line: entry.range.start },
    side, diagram, depth: Math.max(1, Math.min(MAX_FUNCTION_FLOW_DEPTH, opts.depth ?? DEFAULT_FLOW_DEPTH)), omitted,
    calls: flow.steps.length - 1,
  };
}

/** Reads the options of a flow request from a query string. */
export function flowQuery(q: Record<string, string | undefined>): { at: { id?: string; file?: string; line?: number }; side: Side; opts: FunctionFlowOptions } {
  let expanded: string[] = [];
  try {
    const parsed: unknown = JSON.parse(q.expand ?? '[]');
    if (Array.isArray(parsed)) expanded = parsed.filter((x): x is string => typeof x === 'string').slice(0, 200);
  } catch { /* no expansions */ }
  const depth = Number(q.depth);
  return {
    at: { id: q.id || undefined, file: q.path || undefined, line: Number(q.line) || undefined },
    side: q.side === 'base' ? 'base' : 'head',
    opts: { depth: Number.isInteger(depth) ? depth : undefined, expanded },
  };
}
