import { beforeAll, describe, expect, it } from 'vitest';
import { resolveRefs } from '../src/git/refs';
import { buildReview, type ReviewResult } from '../src/review';
import { classDiagramForFile } from '../src/diagrams/classDiagram';
import { makeFixtureRepo } from './helpers';

let review: ReviewResult;

beforeAll(async () => {
  const repo = makeFixtureRepo();
  review = await buildReview(await resolveRefs(repo, 'main', 'feature'));
});

const status = (id: string) => review.data.symbols.find((s) => s.id === id)?.status;

describe('static analysis (Node.js / Fastify)', () => {
  it('lists changed files from git', () => {
    expect(review.data.files.map((f) => [f.path, f.status])).toEqual([
      ['client/api.ts', 'modified'],
      ['src/routes/users.ts', 'modified'],
      ['src/services/userService.ts', 'modified'],
    ]);
  });

  it('classifies symbols as added / removed / modified', () => {
    expect(status('src/services/userService.ts#UserService.updateAvatar')).toBe('added');
    expect(status('src/services/userService.ts#UserService.deleteUser')).toBe('removed');
    expect(status('src/services/userService.ts#UserService.getUser')).toBe('modified');
    expect(status('src/services/userService.ts#UserService.listUsers')).toBe('unchanged');
    expect(status('client/api.ts#setAvatar')).toBe('added');
    expect(status('client/api.ts#removeUser')).toBe('removed');
  });

  it('detects Fastify routes with plugin prefixes', () => {
    const routes = Object.fromEntries(review.data.routes.map((r) => [r.id, r.status]));
    expect(routes).toEqual({
      'DELETE /api/users/:id': 'removed',
      'GET /api/users': 'unchanged',
      'GET /api/users/:id': 'modified',
      'GET /health': 'unchanged',
      'POST /api/users/:id/avatar': 'added',
    });
    const avatar = review.data.routes.find((r) => r.id === 'POST /api/users/:id/avatar')!;
    expect(avatar.head?.handler).toBe('src/routes/users.ts#uploadAvatarHandler');
  });

  it('links HTTP clients (fetch / axios) to routes', () => {
    const avatar = review.data.routes.find((r) => r.id === 'POST /api/users/:id/avatar')!;
    expect(avatar.clients.head.map((c) => [c.from, c.library])).toEqual([['client/api.ts#setAvatar', 'axios']]);
    const del = review.data.routes.find((r) => r.id === 'DELETE /api/users/:id')!;
    expect(del.clients.base.map((c) => c.from)).toEqual(['client/api.ts#removeUser']);
  });

  it('builds the call graph across files', () => {
    const calls = review.data.edges.filter((e) => e.kind === 'call').map((e) => `${e.status} ${e.from} -> ${e.to}`);
    expect(calls).toContain('added src/routes/users.ts#uploadAvatarHandler -> src/services/userService.ts#UserService.updateAvatar');
    expect(calls).toContain('added src/services/userService.ts#UserService.updateAvatar -> src/services/db.ts#Db.update');
    expect(calls).toContain('removed src/services/userService.ts#UserService.deleteUser -> src/services/db.ts#Db.remove');
    expect(calls).toContain('unchanged src/routes/users.ts#getUserHandler -> src/services/userService.ts#UserService.getUser');
  });

  it('resolves import edges between modules', () => {
    const imports = review.data.edges.filter((e) => e.kind === 'import').map((e) => `${e.from} -> ${e.to}`);
    expect(imports).toEqual(expect.arrayContaining(['src/server.ts -> src/routes/users.ts', 'src/services/userService.ts -> src/services/db.ts']));
  });
});

describe('diagrams', () => {
  it('generates a flow for the new endpoint, highlighted as added', () => {
    const flow = review.data.diagrams.flows.find((f) => f.routeId === 'POST /api/users/:id/avatar')!;
    expect(flow.before).toBeUndefined();
    expect(flow.after!.code).toMatchSnapshot();
    const statuses = flow.after!.elements.filter((e) => e.type === 'message').map((e) => `${e.status}:${e.match}`);
    expect(statuses).toEqual([
      'added:POST /api/users/*/avatar (setAvatar)',
      'added:uploadAvatarHandler()',
      'added:updateAvatar()',
      'added:getUser()',
      'unchanged:find()',
      'added:update()',
    ]);
  });

  it('marks the modified service method in the before/after flow', () => {
    const flow = review.data.diagrams.flows.find((f) => f.routeId === 'GET /api/users/:id')!;
    expect(flow.status).toBe('modified');
    const changed = flow.after!.elements.filter((e) => e.status !== 'unchanged').map((e) => e.match);
    expect(changed).toEqual(['getUser()']);
  });

  it('generates a UML class diagram with member statuses', () => {
    // not offered in the UI for now (files are drawn as graphs of functions), the generator is kept
    const d = classDiagramForFile('src/services/userService.ts', review.data.symbols, review.data.edges);
    expect(d.code).toMatchSnapshot();
    const members = Object.fromEntries(d.elements.filter((e) => e.type === 'member').map((e) => [e.match, e.status]));
    expect(members).toMatchObject({
      '+updateAvatar(id: string, url: string)': 'added',
      '+deleteUser(id: string)': 'removed',
      '+getUser(id: string)': 'modified',
      '+listUsers()': 'unchanged',
    });
  });

  it('draws a file as the graph of its functions, with their statuses', () => {
    const d = review.data.diagrams.files['src/services/userService.ts'];
    expect(d.kind).toBe('flowchart');
    const nodes = Object.fromEntries(d.elements.filter((e) => e.file === 'src/services/userService.ts').map((e) => [e.match, e.status]));
    expect(nodes).toMatchObject({
      'UserService.updateAvatar()': 'added',
      'UserService.deleteUser()': 'removed',
      'UserService.getUser()': 'modified',
      'UserService.listUsers()': 'unchanged',
    });
  });

  it('generates module and call graphs', () => {
    expect(review.data.diagrams.moduleGraph.code).toMatchSnapshot();
    expect(review.data.diagrams.callGraph.code).toMatchSnapshot();
  });
});
