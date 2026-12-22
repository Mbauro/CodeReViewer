import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ComparisonView } from '../src/model/compare.js';
import type { AgentRun, RunLine } from '../src/model/proposal.js';
import { Workspace } from '../src/compare/workspace.js';
import { LiveSession, RunBusyError } from '../src/live/session.js';
import { startServer } from '../src/server/index.js';
import { makeFixtureRepo } from './helpers.js';

const audit = 'src/services/audit.ts';
const proposal = { ops: [{ id: 'a', kind: 'addFile' as const, path: audit }] };

/** Stands in for Claude Code: writes the new file, and waits if the prompt says so. */
const FAKE_AGENT = `#!/usr/bin/env node
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }));
fs.writeFileSync('${audit}', 'export const audit = 1;\\n');
fs.writeFileSync('prompt-seen.txt', prompt);
const finish = () => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false }));
if (prompt.includes('SLOW')) setTimeout(finish, 30000); else finish();
`;

describe('editing the graph of a review', () => {
  let repo: string;
  let url: string;
  let close: () => Promise<unknown>;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString();
  const post = async <T>(route: string, body: object) => {
    const res = await fetch(`${url}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as T & { error?: string } };
  };
  const select = async (body: object) => (await post<ComparisonView>('/api/compare/select', { kind: 'branch', base: 'main', ...body })).body;
  const runOf = async (c: string) => (await (await fetch(`${url}/api/live/run?c=${c}`)).json()) as { run?: AgentRun; log: RunLine[] };
  const ended = async (c: string) => {
    for (let i = 0; i < 500 && (await runOf(c)).run?.status === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    return (await runOf(c)).run!;
  };
  const changed = (v: ComparisonView) => v.files.filter((f) => f.status !== 'unchanged').map((f) => `${f.status} ${f.path}`);

  beforeAll(async () => {
    repo = makeFixtureRepo(); // on `main`, with a `feature` branch
    const bin = path.join(mkdtempSync(path.join(tmpdir(), 'codereviewer-agent-')), 'claude');
    writeFileSync(bin, FAKE_AGENT);
    chmodSync(bin, 0o755);
    process.env.CODEREVIEWER_CLAUDE_BIN = bin;
    const server = await startServer({ workspace: new Workspace(repo, { kind: 'branch', head: 'main', base: 'main' }), port: 0 });
    url = server.url;
    close = () => server.app.close();
  });
  afterAll(async () => {
    delete process.env.CODEREVIEWER_CLAUDE_BIN;
    await close();
  });

  it('shows the prompt of any branch, but sends only what is checked out', async () => {
    const view = await select({ head: 'feature' });
    expect(view.meta).toMatchObject({ checkedOut: false, uncommitted: false });
    const preview = await post<{ prompt: string }>('/api/live/proposal/preview', { ...proposal, c: view.id });
    expect(preview.body.prompt).toContain('review of `feature`, checked out here, compared with `main`');
    const refused = await post('/api/live/proposal', { ...proposal, c: view.id });
    expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining('feature is not checked out') } });
    // checked against the code of the branch, not against the one on disk
    expect((await post('/api/live/proposal/preview', { ops: [{ kind: 'renameSymbol', symbolId: 'src/services/userService.ts#UserService.updateAvatar', to: 'setAvatar' }], c: view.id })).status).toBe(200);
  });

  it('sees every change on disk without touching the staging area', async () => {
    git('checkout', '-q', 'feature');
    writeFileSync(path.join(repo, 'src/services/db.ts'), `${readFileSync(path.join(repo, 'src/services/db.ts'), 'utf8')}export const extra = 1;\n`);
    writeFileSync(path.join(repo, 'src/fresh.ts'), 'export const fresh = 1;\n');
    writeFileSync(path.join(repo, '.env'), 'SECRET=1\n'); // not source: left out
    const before = git('status', '--porcelain');
    const view = await select({ head: 'feature', uncommitted: true });
    expect(view.meta).toMatchObject({ checkedOut: true, uncommitted: true, headSha: git('rev-parse', 'HEAD').trim() });
    expect(changed(view)).toEqual(expect.arrayContaining(['added src/fresh.ts', 'modified src/services/db.ts', 'modified src/services/userService.ts']));
    expect(view.others).toEqual([]);
    expect(git('status', '--porcelain')).toBe(before);
    const source = (await (await fetch(`${url}/api/source?path=src/fresh.ts&side=head&c=${view.id}`)).json()) as { content: string };
    expect(source.content).toBe('export const fresh = 1;\n');
    // a branch that is not on disk has no local changes
    expect((await select({ head: 'main', uncommitted: true })).meta.uncommitted).toBe(false);
  });

  it('runs the agent for this review only, and then finds its work on disk', async () => {
    const view = await select({ head: 'feature' });
    expect((await post<AgentRun>('/api/live/proposal', { ...proposal, c: view.id })).body).toMatchObject({ status: 'running', ops: proposal.ops });
    expect(await ended(view.id)).toMatchObject({ status: 'done', done: [] });
    expect(readFileSync(path.join(repo, 'prompt-seen.txt'), 'utf8')).toContain(audit);

    const after = await select({ head: 'feature', uncommitted: true });
    expect(changed(after)).toContain(`added ${audit}`);
    expect((await runOf(after.id)).run!.done).toEqual(['a']);
    // still done when the comparison goes back to the commits
    expect((await runOf(view.id)).run!.done).toEqual(['a']);
    expect((await runOf((await select({ head: 'feature', base: 'feature' })).id)).run).toBeUndefined();
  });

  it('never has two agents on the same files, from Live and from Review', async () => {
    const live = await LiveSession.start(repo, { watch: false });
    const view = await select({ head: 'feature' });
    const slow = { ops: [{ id: 'm', kind: 'addFile' as const, path: 'src/mailer.ts' }], note: 'SLOW' };
    expect((await post('/api/live/proposal', { ...slow, c: view.id })).status).toBe(200);
    expect(() => live.startRun(slow)).toThrow(RunBusyError);
    expect((await post('/api/live/run/stop', { c: view.id })).status).toBe(200);
    expect(await ended(view.id)).toMatchObject({ status: 'stopped' });
    live.startRun(slow);
    expect((await post('/api/live/proposal', { ...slow, c: view.id })).status).toBe(409);
    await live.close();
  });
});
