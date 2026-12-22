import type { ChangeStatus, HttpClientCall, ProjectModel } from '../model/types.js';
import type { FlowView, RouteChange, SymbolChange } from '../model/review.js';
import { edgeKey } from './compare.js';
import { clientsOf } from './linkRoutes.js';
import { buildFlow, flowRows, type FlowStep } from './flows.js';
import { sequenceDiagram } from '../diagrams/sequence.js';

const clientKey = (c: HttpClientCall) => `${c.from}|${c.method}|${c.pathPattern}`;

/** Route changes and before/after sequence diagrams for two models of the same project. */
export function buildRouteViews(base: ProjectModel, head: ProjectModel, symbols: SymbolChange[]): { routes: RouteChange[]; flows: FlowView[] } {
  const symStatus = new Map(symbols.map((s) => [s.id, s.status]));
  const routeIds = new Set([...base.routes.map((r) => r.id), ...head.routes.map((r) => r.id)]);
  const baseEdgeKeys = new Set(base.edges.map(edgeKey));
  const headEdgeKeys = new Set(head.edges.map(edgeKey));
  const routes: RouteChange[] = [];
  const flows: FlowView[] = [];
  for (const id of [...routeIds].sort()) {
    const b = base.routes.find((r) => r.id === id);
    const h = head.routes.find((r) => r.id === id);
    const bClients = b ? clientsOf(b, base) : [];
    const hClients = h ? clientsOf(h, head) : [];
    const bClientKeys = new Set(bClients.map(clientKey));
    const hClientKeys = new Set(hClients.map(clientKey));

    const stepStatus = (side: 'base' | 'head') => (step: FlowStep): ChangeStatus => {
      const other = side === 'head' ? baseEdgeKeys : headEdgeKeys;
      const gone: ChangeStatus = side === 'head' ? 'added' : 'removed';
      if (step.edge && !other.has(step.edge)) return gone;
      if (step.depth === 0) {
        const clients = side === 'head' ? hClients : bClients;
        const otherKeys = side === 'head' ? bClientKeys : hClientKeys;
        const c = clients.find((x) => x.line === step.line && x.file === step.file);
        if (c && !otherKeys.has(clientKey(c))) return gone;
      }
      if (step.depth === 1 && !(side === 'head' ? b : h)) return gone;
      const s = step.entityId ? symStatus.get(step.entityId) : undefined;
      if (s === 'modified') return 'modified';
      if (s === 'added' && side === 'head') return 'added';
      if (s === 'removed' && side === 'base') return 'removed';
      return 'unchanged';
    };

    const view: FlowView = { routeId: id, status: 'unchanged', rows: {} };
    let changed = false;
    if (b) {
      const flow = buildFlow(b, base, bClients);
      const fn = stepStatus('base');
      view.before = sequenceDiagram(flow, 'base', fn);
      view.rows.before = flowRows(flow, base, fn);
      changed ||= flow.steps.some((s) => fn(s) !== 'unchanged');
    }
    if (h) {
      const flow = buildFlow(h, head, hClients);
      const fn = stepStatus('head');
      view.after = sequenceDiagram(flow, 'head', fn);
      view.rows.after = flowRows(flow, head, fn);
      changed ||= flow.steps.some((s) => fn(s) !== 'unchanged');
    }
    if (b && h && b.handler !== h.handler) changed = true;
    const status: ChangeStatus = !b ? 'added' : !h ? 'removed' : changed ? 'modified' : 'unchanged';
    view.status = status;
    flows.push(view);
    routes.push({ id, status, base: b, head: h, clients: { base: bClients, head: hClients } });
  }
  return { routes, flows };
}
