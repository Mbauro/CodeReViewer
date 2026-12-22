import { describe, expect, it } from 'vitest';
import { graphEdges } from '../src/analysis/fileGraph.js';
import { LiveSession } from '../src/live/session.js';
import type { ProjectModel } from '../src/model/types.js';
import { Workspace } from '../src/compare/workspace.js';
import { CARD_H, CARD_W, computeImpactLayout } from '../web/src/live/layout.js';
import { describeFile, type FileContext } from '../web/src/live/describe.js';
import { makeFixtureRepo } from './helpers.js';

const service = 'src/services/userService.ts';

describe('links between files across HTTP', () => {
  const model = (calls: Array<{ method: string; pathPattern: string }>): ProjectModel => ({
    language: 'nodejs', root: '/', modules: {}, symbols: {}, edges: [], refs: {},
    routes: [{ id: 'GET /users/:id', method: 'GET', path: '/users/:id', file: 'routes.ts', line: 1, handler: 'handlers.ts#getUser' }],
    httpCalls: calls.map((c) => ({ ...c, from: 'client.ts#load', file: 'client.ts', line: 1 })),
  }) as unknown as ProjectModel;
  const call = { method: 'GET', pathPattern: '/users/*' };
  const link = { id: 'client.ts->handlers.ts', from: 'client.ts', to: 'handlers.ts', kinds: ['http'] };

  it('go from who calls the endpoint to who handles it, with their status', () => {
    expect(graphEdges([], model([call]), model([call]))).toEqual([{ ...link, status: 'unchanged' }]);
    expect(graphEdges([], model([]), model([call]))).toEqual([{ ...link, status: 'added' }]);
    expect(graphEdges([], model([call]), model([]))).toEqual([{ ...link, status: 'removed' }]);
    expect(graphEdges([], model([]), model([{ method: 'POST', pathPattern: '/users/*' }]))).toEqual([]);
  });

  it('are in the graph of a live session', async () => {
    const live = await LiveSession.start(makeFixtureRepo(), { watch: false });
    expect(live.state().edges).toContainEqual({ id: 'client/api.ts->src/routes/users.ts', from: 'client/api.ts', to: 'src/routes/users.ts', kinds: ['http'], status: 'unchanged' });
    await live.close();
  });
});

describe('steps of an endpoint as a list', () => {
  it('says before and after which steps are new, modified or gone', async () => {
    const repo = makeFixtureRepo();
    const ws = new Workspace(repo, { kind: 'branch', head: 'feature', base: 'main', staged: false });
    const { id } = await ws.select({ kind: 'branch', head: 'feature', base: 'main', staged: false });
    const rows = (route: string) => ws.get(id)!.data.diagrams.flows.find((f) => f.routeId === route)!.rows;

    const get = rows('GET /api/users/:id');
    expect(get.after!.map((r) => `${r.depth} ${r.status} ${r.name}`)).toEqual([
      '0 unchanged fetchUser()', '1 unchanged getUserHandler()', '2 modified UserService.getUser()', '3 unchanged Db.find()',
    ]);
    expect(get.after![2]).toMatchObject({ file: service, line: expect.any(Number) });

    expect(rows('POST /api/users/:id/avatar').before).toBeUndefined();
    const gone = rows('DELETE /api/users/:id');
    expect(gone.after).toBeUndefined();
    expect(gone.before!.every((r) => r.status === 'removed')).toBe(true);
    expect(gone.before![1].name).toBe('DELETE handler');
  });
});

describe('impact layout', () => {
  const distances: Record<string, number> = { a: 0, b: 0, c: 1, d: 2, e: 3 };
  const edges = [{ from: 'c', to: 'b' }, { from: 'd', to: 'c' }, { from: 'e', to: 'd' }];

  it('puts files in columns by distance, what most files use first', () => {
    const at = computeImpactLayout(Object.keys(distances), edges, (f) => distances[f]);
    expect(at.a.x).toBe(at.b.x);
    expect([at.b.x, at.c.x, at.d.x, at.e.x]).toEqual([at.b.x, at.c.x, at.d.x, at.e.x].sort((x, y) => x - y));
    expect(at.c.x).toBeGreaterThanOrEqual(at.b.x + CARD_W);
    expect(at.b.y).toBeLessThan(at.a.y);
  });

  it('never overlaps cards, even in long columns', () => {
    const files = Array.from({ length: 37 }, (_, i) => `f${i}`);
    const at = Object.values(computeImpactLayout(files, [], (f) => (Number(f.slice(1)) < 25 ? 0 : 1)));
    expect(at).toHaveLength(37);
    for (const [i, p] of at.entries()) {
      for (const q of at.slice(i + 1)) expect(Math.abs(p.x - q.x) >= CARD_W || Math.abs(p.y - q.y) >= CARD_H).toBe(true);
    }
  });
});

describe('what the panel says about a file', () => {
  const file = (path: string, symbols: unknown[] = []) => ({ path, folder: '.', status: 'unchanged', additions: 0, deletions: 0, symbols });
  const ctx = {
    files: [file('a.ts', [{ id: 'a.ts#f', name: 'f', kind: 'function', status: 'modified' }]), file('b.ts'), file('c.ts'), file('d.ts')],
    edges: [{ id: 'b.ts->a.ts', from: 'b.ts', to: 'a.ts', kinds: ['call'], status: 'unchanged' }, { id: 'c.ts->b.ts', from: 'c.ts', to: 'b.ts', kinds: ['call'], status: 'unchanged' }],
    statuses: { 'a.ts': 'modified' }, distances: { 'a.ts': 0, 'b.ts': 1, 'c.ts': 2 }, symbolDistances: {},
  } as unknown as FileContext;

  it('explains why it is there', () => {
    expect(describeFile('a.ts', ctx)).toBe('1 function or type changed. 1 file that did not change uses what changed here.');
    expect(describeFile('b.ts', ctx)).toBe('It has not changed, but it uses a.ts, which has changed.');
    expect(describeFile('c.ts', ctx)).toBe('It has not changed, but it uses b.ts, which is affected.');
    expect(describeFile('d.ts', ctx)).toBe('It has not changed and nothing it uses has.');
  });
});
