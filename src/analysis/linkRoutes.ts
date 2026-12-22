import type { HttpClientCall, ProjectModel, Route } from '../model/types.js';

function segments(p: string) {
  return p.split('/').filter(Boolean);
}

/** Does a client path pattern (with `*` wildcards) target a route path (with `:params`)? */
export function pathMatches(clientPattern: string, routePath: string): boolean {
  const c = segments(clientPattern);
  const r = segments(routePath);
  if (r.some((s) => s === '*')) {
    // fastify wildcard route: prefix match
    const idx = r.indexOf('*');
    return c.length >= idx && r.slice(0, idx).every((s, i) => s.startsWith(':') || c[i] === '*' || c[i] === s);
  }
  if (c.length !== r.length) return false;
  return c.every((s, i) => s === r[i] || s === '*' || r[i].startsWith(':') || s.includes('*'));
}

export function clientsOf(route: Route, model: ProjectModel): HttpClientCall[] {
  return model.httpCalls.filter(
    (c) => (route.method === 'ALL' || c.method === route.method) && pathMatches(c.pathPattern, route.path),
  );
}
