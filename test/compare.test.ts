import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ComparisonView, CompareRefs } from '../src/model/compare.js';
import { parsePullRequests } from '../src/git/refs.js';
import { Workspace } from '../src/compare/workspace.js';
import { startServer } from '../src/server/index.js';
import { makeFixtureRepo } from './helpers.js';

describe('browsing a repository', () => {
  let repo: string;
  let url: string;
  let close: () => Promise<unknown>;
  const service = 'src/services/userService.ts';
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString();
  const get = async (p: string) => fetch(`${url}${p}`);
  const select = async (body: object) => {
    const res = await fetch(`${url}/api/compare/select`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, view: (await res.json()) as ComparisonView & { error?: string } };
  };
  const changed = (v: ComparisonView) => v.files.filter((f) => f.status !== 'unchanged').map((f) => `${f.status} ${f.path}`);

  beforeAll(async () => {
    repo = makeFixtureRepo(); // on `main`, with a `feature` branch
    git('update-ref', 'refs/remotes/origin/feature', 'feature'); // stands for a branch that only exists on the remote
    writeFileSync(path.join(repo, 'README.md'), '# fixture\n');
    git('add', 'README.md');
    git('commit', '-qm', 'docs');
    const ws = new Workspace(repo, { kind: 'branch', head: 'main', base: 'main', staged: true });
    const server = await startServer({ workspace: ws, port: 0 });
    url = server.url;
    close = () => server.app.close();
  });
  afterAll(() => close());

  it('lists local and remote branches and what to open first', async () => {
    expect(await (await get('/api/mode')).json()).toEqual({ mode: 'compare' });
    const refs = (await (await get('/api/compare/refs')).json()) as CompareRefs;
    expect(refs).toMatchObject({ current: 'main', defaultBase: 'main', initial: { kind: 'branch', head: 'main', base: 'main', staged: true } });
    expect(refs.branches.map((b) => `${b.kind} ${b.name}`).sort()).toEqual(['local feature', 'local main', 'remote origin/feature']);
  });

  it('refuses diffs before anything is selected', async () => {
    expect((await get(`/api/diff?path=${service}`)).status).toBe(409);
  });

  it('shows a branch against its base as a graph with impact', async () => {
    const { view } = await select({ kind: 'branch', head: 'feature', base: 'main' });
    expect(view.meta).toMatchObject({ baseRef: 'main', headRef: 'feature', staged: false });
    expect(changed(view)).toEqual(['modified client/api.ts', 'modified src/routes/users.ts', `modified ${service}`]);
    expect(view.files).toHaveLength(5);
    expect(view.files.find((f) => f.path === service)).toMatchObject({ additions: 6, deletions: 3, folder: 'src/services' });
    expect(view.edges).toContainEqual(expect.objectContaining({ from: 'src/routes/users.ts', to: service }));
    expect(view.routes.find((r) => r.id === 'POST /api/users/:id/avatar')).toMatchObject({ status: 'added' });
    // server.ts registers the routes plugin, which changed; db.ts is used but did not change
    expect(view.impact.files).toMatchObject({ [service]: 0, 'src/server.ts': 1 });
    expect(view.impact.files['src/services/db.ts']).toBeUndefined();
    // main moved on after the branch point: the comparison is against the merge-base, so the README is not there
    expect(view.others).toEqual([]);

    expect(((await (await get(`/api/diff?path=${service}&c=${view.id}`)).json()) as { patch: string }).patch).toContain('+  updateAvatar');
    const file = (await (await get(`/api/live/file?path=${service}&c=${view.id}`)).json()) as { symbols: { id: string }[]; uml: { kind: string } };
    expect(file.symbols.map((s) => s.id)).toContain(`${service}#UserService.updateAvatar`);
    expect(file.uml.kind).toBe('flowchart');
    expect((await get(`/api/live/flow?routeId=${encodeURIComponent('GET /api/users/:id')}&c=${view.id}`)).status).toBe(200);
    expect((await get('/api/ai/status')).status).toBe(200);
  });

  it('gives the same result for a remote branch', async () => {
    const local = (await select({ kind: 'branch', head: 'feature', base: 'main' })).view;
    const remote = (await select({ kind: 'branch', head: 'origin/feature', base: 'main' })).view;
    expect(changed(remote)).toEqual(changed(local));
    expect(remote.meta.headRef).toBe('origin/feature');
  });

  it('includes the staging area of the checked-out branch, and only what is staged', async () => {
    const edit = (file: string, from: string, to: string) => writeFileSync(path.join(repo, file), readFileSync(path.join(repo, file), 'utf8').replace(from, to));
    edit('src/services/db.ts', 'return true;', 'return false;');
    git('add', 'src/services/db.ts');
    edit('src/server.ts', 'ok: true', 'ok: false'); // not staged
    writeFileSync(path.join(repo, 'notes.md'), 'staged doc\n');
    git('add', 'notes.md');

    const { view } = await select({ kind: 'branch', head: 'main', base: 'main', staged: true });
    expect(view.meta.staged).toBe(true);
    expect(changed(view)).toEqual(['modified src/services/db.ts']);
    expect(view.others.map((f) => `${f.status} ${f.path}`)).toEqual(['added notes.md']);
    expect(view.impact.symbols).toMatchObject({ 'src/services/db.ts#Db.remove': 0, [`${service}#UserService.deleteUser`]: 1 });
    const head = (await (await get(`/api/source?path=src/services/db.ts&side=head&c=${view.id}`)).json()) as { content: string };
    expect(head.content).toContain('return false;');
    const base = (await (await get(`/api/source?path=src/services/db.ts&side=base&c=${view.id}`)).json()) as { content: string };
    expect(base.content).toContain('return true;');
    expect(((await (await get(`/api/diff?path=src/services/db.ts&full=1&c=${view.id}`)).json()) as { patch: string }).patch).toContain('+  remove(table: string, id: string) { return false; }');

    // Without the checkbox, or for a branch that is not checked out, the staging area is left out
    expect(changed((await select({ kind: 'branch', head: 'main', base: 'main' })).view)).toEqual([]);
    expect((await select({ kind: 'branch', head: 'feature', base: 'main', staged: true })).view.meta.staged).toBe(false);
  });

  it('reports a branch that does not exist', async () => {
    const { status, view } = await select({ kind: 'branch', head: 'nope', base: 'main' });
    expect(status).toBe(400);
    expect(view.error).toBeTruthy();
    expect((await select({ kind: 'weird' })).status).toBe(400);
  });

  it('reads the pull request list of the gh CLI', () => {
    const json = JSON.stringify([{ number: 7, title: 'Add avatar', author: { login: 'ann' }, headRefName: 'feature', baseRefName: 'main', isDraft: true, updatedAt: '2026-12-01T10:00:00Z', url: 'https://example.test/pr/7' }]);
    expect(parsePullRequests(json)).toEqual([{ number: 7, title: 'Add avatar', author: 'ann', headRef: 'feature', baseRef: 'main', draft: true, updatedAt: '2026-12-01T10:00:00Z', url: 'https://example.test/pr/7' }]);
  });
});
