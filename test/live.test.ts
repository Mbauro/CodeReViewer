import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectModel } from '../src/model/types.js';
import { emptyModel } from '../src/model/types.js';
import type { LiveEvent } from '../src/model/live.js';
import { computeImpact } from '../src/analysis/impact.js';
import { parseUnifiedDiff } from '../src/git/diff.js';
import { unifiedPatch } from '../src/live/patch.js';
import { mergeHooks, parseHookPayload } from '../src/live/hooks.js';
import { LiveSession } from '../src/live/session.js';
import { startServer } from '../src/server/index.js';
import { makeFixtureRepo } from './helpers.js';

describe('computeImpact', () => {
  const unit = (file: string, uses: string[] = []) => ({ file, hash: 'h', uses, range: { start: 1, end: 9 } });
  // a <- b <- c <- a (a cycle of calls); E extends C; `load` calls the route handled by `a` over HTTP;
  // d.ts imports c.ts but uses nothing of it; `view` uses the type T
  const model: ProjectModel = {
    ...emptyModel('nodejs'),
    refs: {
      'a.ts#a': unit('a.ts', ['c.ts#c']), 'b.ts#b': unit('b.ts', ['a.ts#a']), 'c.ts#c': unit('c.ts', ['b.ts#b']),
      'c.ts#C': unit('c.ts'), 'c.ts#C.run': unit('c.ts'), 'e.ts#E': unit('e.ts', ['c.ts#C']),
      'd.ts#d': unit('d.ts'), 't.ts#T': unit('t.ts'), 'v.ts#view': unit('v.ts', ['t.ts#T']),
      'u.ts#user': unit('u.ts', ['c.ts#C']), 'client.ts#load': unit('client.ts'),
    },
    edges: [
      { kind: 'call', from: 'u.ts#user', to: 'c.ts#C.run' },
      { kind: 'import', from: 'd.ts', to: 'c.ts' },
    ],
    routes: [{ id: 'GET /x', method: 'GET', path: '/x', file: 'a.ts', line: 1, framework: 'fastify', handler: 'a.ts#a' }],
    httpCalls: [{ from: 'client.ts#load', file: 'client.ts', line: 1, method: 'GET', pathPattern: '/x', raw: '', library: 'fetch' }],
  };

  it('gives each user its distance and survives cycles', () => {
    const impact = computeImpact(model, model, { units: ['a.ts#a'], files: ['a.ts'] });
    expect(impact.symbols).toEqual({ 'a.ts#a': 0, 'b.ts#b': 1, 'client.ts#load': 1, 'c.ts#c': 2 });
    expect(impact.files).toEqual({ 'a.ts': 0, 'b.ts': 1, 'client.ts': 1, 'c.ts': 2 });
    expect(impact.routes).toEqual({ 'GET /x': 0 });
  });

  it('does not count a file that only imports the changed one', () => {
    const impact = computeImpact(model, model, { units: ['c.ts#c'], files: ['c.ts'] });
    expect(impact.files['d.ts']).toBeUndefined();
  });

  it('follows a changed method only to its callers, and a changed class to everyone using it', () => {
    expect(computeImpact(model, model, { units: ['c.ts#C.run'] }).symbols).toEqual({ 'c.ts#C.run': 0, 'u.ts#user': 1 });
    expect(computeImpact(model, model, { units: ['c.ts#C'] }).symbols).toEqual({ 'c.ts#C': 0, 'e.ts#E': 1, 'u.ts#user': 1 });
  });

  it('follows types and stops at maxDepth', () => {
    expect(computeImpact(model, model, { units: ['t.ts#T'] }).files).toEqual({ 't.ts': 0, 'v.ts': 1 });
    expect(computeImpact(model, model, { units: ['a.ts#a'] }, 1).symbols).toEqual({ 'a.ts#a': 0, 'b.ts#b': 1, 'client.ts#load': 1 });
  });

  it('finds users of code that only exists in the baseline', () => {
    const impact = computeImpact(model, emptyModel('nodejs'), { units: ['a.ts#a'] });
    expect(impact.symbols['b.ts#b']).toBe(1);
  });
});

describe('unifiedPatch', () => {
  it('returns null for identical text', () => expect(unifiedPatch('a.ts', 'x\n', 'x\n')).toBeNull());

  it.each([
    ['modified', 'a\nb\nc\n', 'a\nB\nc\nd\n', 2, 1],
    ['added', null, 'a\nb\n', 2, 0],
    ['removed', 'a\nb\n', null, 0, 2],
  ] as const)('produces a %s file diff the parser reads', (status, before, after, additions, deletions) => {
    const p = unifiedPatch('src/a.ts', before, after)!;
    expect(p).toMatchObject({ additions, deletions });
    const [fd] = parseUnifiedDiff(p.patch);
    expect(fd).toMatchObject({ path: 'src/a.ts', status, additions, deletions });
    expect(fd.hunks).toHaveLength(1);
    if (status === 'added') expect(fd.hunks[0]).toMatchObject({ oldRange: null, newRange: { start: 1, end: 2 } });
  });
});

describe('Claude Code hooks', () => {
  const root = '/work/app';
  const payload = (over: object) => ({ session_id: 's1', cwd: root, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: '/work/app/src/a.ts' }, ...over });

  it('reads an edit', () => {
    expect(parseHookPayload(payload({}), root, 5)).toEqual({ tool: 'Edit', sessionId: 's1', phase: 'post', paths: ['src/a.ts'], at: 5 });
  });
  it('reads a Bash call without paths', () => {
    expect(parseHookPayload(payload({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }), root)).toMatchObject({ tool: 'Bash', phase: 'pre', paths: [] });
  });
  it.each([
    ['a write outside the project', payload({ tool_input: { file_path: '/elsewhere/a.ts' } })],
    ['another event', payload({ hook_event_name: 'Stop' })],
    ['garbage', 'nope'],
  ])('ignores %s', (_name, raw) => expect(parseHookPayload(raw, root)).toBeNull());

  it('installs once, keeps foreign hooks, and uninstalls cleanly', () => {
    const foreign = { permissions: { allow: ['Bash(ls)'] }, hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo hi' }] }] } };
    const cmd = 'node "/x/hook.js" --codereviewer-hook';
    const once = mergeHooks(foreign, cmd);
    expect(mergeHooks(once, cmd)).toEqual(once);
    expect(once.hooks!.PostToolUse).toHaveLength(2);
    expect(once.hooks!.PreToolUse).toHaveLength(1);
    expect(mergeHooks(once, null)).toEqual(foreign);
    expect(mergeHooks(mergeHooks({}, cmd), null)).toEqual({});
  });
});

describe('live session', () => {
  let repo: string;
  let live: LiveSession;
  const events: LiveEvent[] = [];
  const service = 'src/services/userService.ts';
  const edit = (file: string, fn: (text: string) => string) => writeFileSync(path.join(repo, file), fn(readFileSync(path.join(repo, file), 'utf8')));
  const nextDelta = (from: number) => new Promise<Extract<LiveEvent, { type: 'delta' }>>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('no delta within 10s')), 10_000);
    const poll = setInterval(() => {
      const d = events.slice(from).find((e) => e.type === 'delta');
      if (d) { clearTimeout(timeout); clearInterval(poll); resolve(d as Extract<LiveEvent, { type: 'delta' }>); }
    }, 20);
  });

  beforeAll(async () => {
    repo = makeFixtureRepo();
    // The baseline is the tree as found, including work that was never committed
    edit('client/api.ts', (t) => t + '\nexport const UNCOMMITTED = 1;\n');
    live = await LiveSession.start(repo);
    live.subscribe((e) => events.push(e));
  });
  afterAll(() => live.close());

  it('starts with every file unchanged, whatever git thinks', () => {
    const state = live.state();
    expect(state.files.map((f) => f.path)).toEqual(['client/api.ts', 'src/routes/users.ts', 'src/server.ts', 'src/services/db.ts', 'src/services/userService.ts']);
    expect(state.files.every((f) => f.status === 'unchanged')).toBe(true);
    expect(state.edges).toContainEqual({ id: 'src/routes/users.ts->src/services/userService.ts', from: 'src/routes/users.ts', to: service, kinds: ['call', 'import'], status: 'unchanged' });
    expect(live.diff('client/api.ts')).toBeNull();
  });

  it('publishes a step when a watched file is written', async () => {
    const from = events.length;
    edit(service, (t) => t.replace("return this.db.find('users', id);", "const user = this.db.find('users', id);\n    if (!user) throw new Error('User not found');\n    return user;"));
    const delta = await nextDelta(from);

    expect(events.slice(from).find((e) => e.type === 'touch')).toMatchObject({ path: service });
    expect(delta.rev).toBe(1);
    expect(delta.files).toEqual([expect.objectContaining({ path: service, status: 'modified', additions: 3, deletions: 1 })]);
    expect(delta.files[0].symbols).toContainEqual({ id: `${service}#UserService.getUser`, name: 'UserService.getUser', kind: 'method', status: 'modified' });
    expect(delta.entry).toMatchObject({ touched: [service], changed: { [service]: 'modified' } });
    // getUser <- getUserHandler (route handler) <- fetchUser (HTTP client)
    expect(delta.impact.symbols).toMatchObject({ [`${service}#UserService.getUser`]: 0, 'src/routes/users.ts#getUserHandler': 1, 'client/api.ts#fetchUser': 2 });
    // usersRoutes registers getUserHandler, buildServer registers usersRoutes; db.ts is imported by both but untouched
    expect(delta.impact.files).toEqual({ [service]: 0, 'src/routes/users.ts': 1, 'client/api.ts': 2, 'src/server.ts': 3 });
    expect(delta.impact.routes).toEqual({ 'GET /api/users/:id': 1 });
    expect(delta.routes.find((r) => r.id === 'GET /api/users/:id')).toMatchObject({ status: 'modified' });
    expect(live.state().rev).toBe(1);
  });

  it('serves the diff, sources, UML and flow of the change', () => {
    const [fd] = parseUnifiedDiff(live.diff(service)!);
    expect(fd).toMatchObject({ path: service, status: 'modified', additions: 3, deletions: 1 });
    expect(live.source(service, 'base')).toContain("return this.db.find('users', id);");
    expect(live.source(service, 'head')).toContain('User not found');
    const view = live.fileView(service)!;
    expect(view.symbols.map((s) => s.id)).toContain(`${service}#UserService.getUser`);
    expect(view.uml.kind).toBe('flowchart');
    expect(live.flow('GET /api/users/:id')).toMatchObject({ status: 'modified' });
    expect(live.fileView('nope.ts')).toBeNull();
  });

  it('labels a step with the Claude Code tool call that made it', async () => {
    const from = events.length;
    live.hook(parseHookPayload({ session_id: 'abc', cwd: repo, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(repo, 'src/services/db.ts') } }, repo)!);
    expect(events.slice(from)).toContainEqual(expect.objectContaining({ type: 'touch', path: 'src/services/db.ts', agent: { tool: 'Write', sessionId: 'abc', phase: 'pre' } }));
    edit('src/services/db.ts', (t) => t.replace('return true;', 'return false;'));
    const delta = await nextDelta(from);
    expect(delta.entry.agent).toMatchObject({ tool: 'Write', sessionId: 'abc' });

    live.hook(parseHookPayload({ session_id: 'abc', cwd: repo, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(repo, 'src/services/db.ts') } }, repo)!);
    expect(events.at(-1)).toEqual({ type: 'agent', rev: delta.rev, agent: { tool: 'Write', sessionId: 'abc', phase: 'post' } });
    expect(live.state().timeline.at(-1)!.agent!.phase).toBe('post');
  });

  it('tracks added and deleted files, and goes back to unchanged when an edit is reverted', async () => {
    let from = events.length;
    writeFileSync(path.join(repo, 'src/services/extra.ts'), 'export const extra = () => 1;\n');
    rmSync(path.join(repo, 'client/api.ts'));
    live.notify(['src/services/extra.ts', 'client/api.ts']);
    await live.flush();
    const state = live.state();
    expect(state.files.find((f) => f.path === 'src/services/extra.ts')).toMatchObject({ status: 'added', additions: 1 });
    expect(state.files.find((f) => f.path === 'client/api.ts')).toMatchObject({ status: 'removed' });

    from = events.length;
    edit('src/services/db.ts', (t) => t.replace('return false;', 'return true;'));
    const delta = await nextDelta(from);
    expect(delta.files.find((f) => f.path === 'src/services/db.ts')).toMatchObject({ status: 'unchanged', additions: 0, symbols: [] });
  });

  it('streams the state over HTTP and accepts hooks only with the token', async () => {
    const { app, url } = await startServer({ live, port: 0 });
    try {
      expect(await (await fetch(`${url}/api/mode`)).json()).toEqual({ mode: 'live' });
      const res = await fetch(`${url}/api/live/events`);
      const reader = res.body!.getReader();
      const { value } = await reader.read();
      const first = JSON.parse(new TextDecoder().decode(value).replace(/^data: /, '').trim());
      expect(first).toMatchObject({ type: 'snapshot', state: { rev: live.state().rev } });

      expect((await fetch(`${url}/api/diff?path=${encodeURIComponent(service)}`)).status).toBe(200);
      expect((await fetch(`${url}/api/diff?path=src/server.ts`)).status).toBe(404);
      const hook = (token: string) => fetch(`${url}/api/live/hook`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-codereviewer-token': token },
        body: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }),
      });
      expect((await hook('wrong')).status).toBe(403);
      expect(await (await hook(live.token)).json()).toEqual({ ok: true });
      await app.close();
      expect((await reader.read()).done).toBe(true); // closing the server ends open streams
    } finally {
      await app.close();
    }
  });
});


describe('live session across git operations', () => {
  let repo: string;
  let live: LiveSession;
  const events: LiveEvent[] = [];
  const service = 'src/services/userService.ts';
  const gitCmd = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const edit = (file: string, fn: (text: string) => string) => writeFileSync(path.join(repo, file), fn(readFileSync(path.join(repo, file), 'utf8')));
  const status = (file: string) => live.state().files.find((f) => f.path === file)?.status;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
    await live.flush();
    expect(ok()).toBe(true);
  };

  beforeAll(async () => {
    repo = makeFixtureRepo(); // on `main`; `feature` rewrites userService.ts, routes/users.ts and client/api.ts
    live = await LiveSession.start(repo);
    live.subscribe((e) => events.push(e));
  });
  afterAll(() => live.close());

  it('does not show what a branch switch brought in, and keeps the edits made before it', async () => {
    edit('src/services/db.ts', (t) => t.replace('return true;', 'return false;'));
    await until(() => status('src/services/db.ts') === 'modified');

    gitCmd('checkout', '-q', 'feature');
    await until(() => live.state().timeline.some((t) => t.git));

    const state = live.state();
    expect(state.files.filter((f) => f.status !== 'unchanged').map((f) => f.path)).toEqual(['src/services/db.ts']);
    expect(state.routes.every((r) => r.status === 'unchanged')).toBe(true);
    expect(state.routes.map((r) => r.id)).toContain('POST /api/users/:id/avatar');
    expect(live.diff(service)).toBeNull();
    const step = state.timeline.findLast((t) => t.git)!;
    expect(step.git).toBe('checkout: moving from main to feature');
    expect(step.touched).toEqual(expect.arrayContaining([service, 'src/routes/users.ts', 'client/api.ts']));
    expect(step.changed).toEqual({ 'src/services/db.ts': 'modified' });
    expect(step.impact.files).toEqual({});
  });

  it('shows an edit made after the switch against the new branch', async () => {
    edit(service, (t) => t.replace("this.getUser(id);", "this.getUser(id);\n    this.listUsers();"));
    await until(() => status(service) === 'modified');
    const file = live.state().files.find((f) => f.path === service)!;
    expect(file).toMatchObject({ additions: 1, deletions: 0 });
    expect(file.symbols.map((s) => s.name)).toEqual(['UserService', 'UserService.updateAvatar']);
    expect(live.state().impact.routes).toEqual({ 'POST /api/users/:id/avatar': 1 });
  });

  it('keeps showing work after it is committed', async () => {
    const before = live.state().timeline.length;
    gitCmd('commit', '-qam', 'agent work');
    live.notifyGit();
    await live.flush();
    expect(status(service)).toBe('modified');
    expect(status('src/services/db.ts')).toBe('modified');
    expect(live.state().timeline).toHaveLength(before);
  });

  it('absorbs a switch back, leaving nothing changed that git did not leave changed', async () => {
    gitCmd('checkout', '-q', 'main');
    await until(() => live.state().timeline.filter((t) => t.git).length === 2);
    expect(live.state().files.filter((f) => f.status !== 'unchanged')).toEqual([]);
    expect(live.state().routes.map((r) => r.id)).not.toContain('POST /api/users/:id/avatar');
  });
});
