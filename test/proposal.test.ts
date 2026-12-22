import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LiveEvent } from '../src/model/live.js';
import type { AgentRun, Proposal, ProposalOp } from '../src/model/proposal.js';
import { fulfilled, ProposalError, proposalPrompt, validateProposal } from '../src/live/proposal.js';
import { LiveSession, RunBusyError } from '../src/live/session.js';
import { startServer } from '../src/server/index.js';
import { reduce, type LiveStore } from '../web/src/live/store.js';
import { overlay, withOp, withoutOp } from '../web/src/live/draft.js';
import { makeFixtureRepo } from './helpers.js';

const service = 'src/services/userService.ts';
const routes = 'src/routes/users.ts';

/** One operation of each kind, on the fixture app. */
const ops: ProposalOp[] = [
  { id: 'a', kind: 'renameFile', path: 'src/services/db.ts', to: 'src/services/database.ts' },
  { id: 'b', kind: 'addFile', path: 'src/services/audit.ts', description: 'Registra chi ha fatto cosa' },
  { id: 'c', kind: 'renameSymbol', symbolId: `${service}#UserService.getUser`, to: 'findUser' },
  { id: 'd', kind: 'addSymbol', file: 'src/services/audit.ts', symbolKind: 'function', name: 'recordAccess', signature: 'recordAccess(userId: string): void', description: 'Scrive una riga di log con l’utente letto' },
  { id: 'e', kind: 'addSymbol', file: service, symbolKind: 'method', parent: 'UserService', name: 'countUsers', description: 'Restituisce quanti utenti ci sono' },
  { id: 'f', kind: 'addEdge', from: routes, to: 'src/services/audit.ts', note: 'chiama recordAccess in getUserHandler' },
];

/** Stands in for Claude Code: implements part of the proposal, slowly if the prompt says so. */
const FAKE_AGENT = `#!/usr/bin/env node
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
const out = (o) => console.log(JSON.stringify(o));
const resumed = process.argv.includes('--resume') ? process.argv[process.argv.indexOf('--resume') + 1] : null;
out({ type: 'system', subtype: 'init', session_id: resumed || 'sess-1' });
fs.writeFileSync('prompt-seen.txt', (resumed ? 'resume=' + resumed + '\\n' : '') + prompt);
out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Creo il file.' }, { type: 'tool_use', name: 'Write', input: { file_path: 'src/services/audit.ts' } }] } });
fs.writeFileSync('src/services/audit.ts', 'export function recordAccess(userId: string): void {}\\n');
const finish = () => out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.25, result: 'ok' });
if (prompt.includes('SLOW')) setTimeout(finish, 30000); else finish();
`;

describe('proposals', () => {
  let repo: string;
  let live: LiveSession;
  const events: LiveEvent[] = [];
  const invalid = (p: unknown) => {
    try { validateProposal(p, live.model); } catch (err) { if (err instanceof ProposalError) return err.message; throw err; }
    return null;
  };
  const runEnded = async (): Promise<AgentRun> => {
    for (let i = 0; i < 500 && live.state().run?.status === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    return live.state().run!;
  };

  beforeAll(async () => {
    repo = makeFixtureRepo();
    const bin = path.join(mkdtempSync(path.join(tmpdir(), 'codereviewer-agent-')), 'claude');
    writeFileSync(bin, FAKE_AGENT);
    chmodSync(bin, 0o755);
    process.env.CODEREVIEWER_CLAUDE_BIN = bin;
    live = await LiveSession.start(repo, { watch: false });
    live.subscribe((e) => events.push(e));
  });
  afterAll(async () => {
    delete process.env.CODEREVIEWER_CLAUDE_BIN;
    await live.close();
  });

  it('accepts a proposal with every kind of operation and drops what it does not know', () => {
    const clean = validateProposal({ ops: ops.map((o) => ({ ...o, extra: 1 })), note: '  usa i log esistenti ' }, live.model);
    expect(clean).toEqual({ ops, note: 'usa i log esistenti' });
  });

  it.each([
    ['an empty proposal', { ops: [] }, 'No change'],
    ['a path outside the project', { ops: [{ kind: 'addFile', path: '../evil.ts' }] }, 'is not a relative path'],
    ['an absolute path', { ops: [{ kind: 'addFile', path: '/etc/x.ts' }] }, 'is not a relative path'],
    ['a file that is not source', { ops: [{ kind: 'addFile', path: 'notes.md' }] }, 'is not a supported source file'],
    ['a file that exists', { ops: [{ kind: 'addFile', path: service }] }, 'already exists'],
    ['renaming a file that does not exist', { ops: [{ kind: 'renameFile', path: 'src/nope.ts', to: 'src/x.ts' }] }, 'does not exist'],
    ['two files with the same new name', { ops: [{ kind: 'addFile', path: 'src/x.ts' }, { kind: 'renameFile', path: service, to: 'src/x.ts' }] }, 'appears twice'],
    ['an unknown symbol', { ops: [{ kind: 'renameSymbol', symbolId: `${service}#Nope`, to: 'x' }] }, 'does not exist'],
    ['a name that is taken', { ops: [{ kind: 'renameSymbol', symbolId: `${service}#UserService.getUser`, to: 'listUsers' }] }, 'already exists'],
    ['a name that is not an identifier', { ops: [{ kind: 'renameSymbol', symbolId: `${service}#UserService.getUser`, to: 'get user' }] }, 'is not a valid name'],
    ['a method without description', { ops: [{ kind: 'addSymbol', file: service, symbolKind: 'method', parent: 'UserService', name: 'x' }] }, 'missing value'],
    ['a method of a class that is not there', { ops: [{ kind: 'addSymbol', file: service, symbolKind: 'method', parent: 'Nope', name: 'x', description: 'd' }] }, 'The class “Nope”'],
    ['a link to an unknown file', { ops: [{ kind: 'addEdge', from: service, to: 'src/ghost.ts' }] }, 'exists neither'],
    ['a link from a file to itself', { ops: [{ kind: 'addEdge', from: service, to: service }] }, 'to itself'],
    ['an unknown operation', { ops: [{ kind: 'deleteEverything' }] }, 'Unknown kind'],
  ])('refuses %s', (_name, proposal, message) => expect(invalid(proposal)).toContain(message));

  it('writes the prompt the agent receives', () => {
    expect(proposalPrompt({ ops, note: 'Usa i log esistenti.' }, live.model)).toMatchSnapshot();
  });

  it('draws the draft over the graph and keeps it tidy', () => {
    const state = live.state();
    const drawn = overlay(state.files, state.edges, ops);
    expect(drawn.files.map((f) => f.path)).toContain('src/services/audit.ts');
    expect(drawn.marks).toMatchObject({
      'src/services/audit.ts': { isNew: true, symbols: 1 }, 'src/services/db.ts': { renameTo: 'src/services/database.ts' }, [service]: { symbols: 2 },
    });
    expect([...drawn.proposedEdges]).toEqual([`${routes}->src/services/audit.ts`]);
    // an existing dependency is not drawn again as proposed
    expect(overlay(state.files, state.edges, [{ id: 'x', kind: 'addEdge', from: routes, to: service }]).proposedEdges.size).toBe(0);

    expect(withOp(ops, { id: 'z', kind: 'renameFile', path: 'src/services/db.ts', to: 'src/services/store.ts' }).filter((o) => o.kind === 'renameFile')).toEqual([expect.objectContaining({ id: 'z' })]);
    // removing a proposed file removes what was attached to it
    expect(withoutOp(ops, 'b').map((o) => o.id)).toEqual(['a', 'c', 'e']);
  });

  it('draws again what the changes on screen removed', () => {
    const { files, edges } = live.state();
    const edge = edges.find((e) => e.from === routes && e.to === service)!;
    const drawn = overlay(
      files.map((f) => (f.path === 'src/services/db.ts' ? { ...f, status: 'removed' } : f)), edges.map((e) => (e === edge ? { ...e, status: 'removed' } : e)),
      [{ id: 'x', kind: 'addFile', path: 'src/services/db.ts' }, { id: 'y', kind: 'addEdge', from: routes, to: service }],
    );
    expect(drawn.files).toHaveLength(files.length);
    expect(drawn.marks['src/services/db.ts'].isNew).toBe(true);
    expect([...drawn.proposedEdges]).toEqual([edge.id]);
    expect(drawn.edges.filter((e) => e.id === edge.id)).toEqual([expect.objectContaining({ status: 'unchanged' })]);
  });

  it('runs the agent, follows what it writes and reports which operations are done', async () => {
    const from = events.length;
    const run = live.startRun({ ops, note: 'Usa i log esistenti.' });
    expect(run).toMatchObject({ status: 'running', done: [], fromRev: 0 });
    expect(() => live.startRun({ ops })).toThrow(RunBusyError);

    const ended = await runEnded();
    // without a watcher the session is told about the write, as chokidar would
    live.notify(['src/services/audit.ts']);
    await live.flush();

    expect(ended).toMatchObject({ status: 'done', sessionId: 'sess-1', costUsd: 0.25 });
    expect(readFileSync(path.join(repo, 'prompt-seen.txt'), 'utf8')).toBe(live.prompt({ ops, note: 'Usa i log esistenti.' }));
    expect(live.state().runLog).toEqual([{ kind: 'text', text: 'Creo il file.' }, { kind: 'tool', text: 'Write src/services/audit.ts' }]);
    expect(events.slice(from).filter((e) => e.type === 'runOutput')).toHaveLength(2);
    expect(live.state().run!.done).toEqual(['b', 'd']);
    expect(live.state().files.find((f) => f.path === 'src/services/audit.ts')).toMatchObject({ status: 'added' });
  });

  it('sees a rename, a renamed method and a new link once they are in the code', async () => {
    const edit = (file: string, fn: (t: string) => string) => writeFileSync(path.join(repo, file), fn(readFileSync(path.join(repo, file), 'utf8')));
    renameSync(path.join(repo, 'src/services/db.ts'), path.join(repo, 'src/services/database.ts'));
    edit(service, (t) => t.replace('./db.js', './database.js').replace('getUser(id: string)', 'findUser(id: string)').replace('listUsers() {', 'countUsers() {\n    return this.listUsers().length;\n  }\n\n  listUsers() {'));
    edit(routes, (t) => `import { recordAccess } from '../services/audit.js';\n${t.replace(/\.getUser\(/g, '.findUser(')}\nexport const audited = () => recordAccess('x');\n`);
    live.notify(['src/services/db.ts', 'src/services/database.ts', service, routes]);
    await live.flush();
    const model = live.model;
    expect(ops.filter((op) => !fulfilled(op, model, ops, () => null)).map((o) => o.id)).toEqual([]);
    expect(live.state().run!.done).toEqual(ops.map((o) => o.id));
  });

  it('continues the same conversation on the next round, and can be stopped', async () => {
    const next: Proposal = { ops: [{ id: 'n', kind: 'addFile', path: 'src/services/mailer.ts' }], note: 'SLOW' };
    const run = live.startRun(next);
    expect(run.fromRev).toBe(live.state().rev);
    for (let i = 0; i < 500 && !existsSync(path.join(repo, 'prompt-seen.txt')) || !readFileSync(path.join(repo, 'prompt-seen.txt'), 'utf8').includes('SLOW'); i++) await new Promise((r) => setTimeout(r, 20));
    expect(readFileSync(path.join(repo, 'prompt-seen.txt'), 'utf8')).toMatch(/^resume=sess-1\n/);
    live.stopRun();
    expect(await runEnded()).toMatchObject({ status: 'stopped', done: [] });
    expect(live.state().runLog).toHaveLength(2);
  });

  it('reports a missing Claude Code', async () => {
    const bin = process.env.CODEREVIEWER_CLAUDE_BIN;
    process.env.CODEREVIEWER_CLAUDE_BIN = '/nonexistent/claude';
    try {
      live.startRun({ ops: [{ id: 'n', kind: 'addFile', path: 'src/services/mailer.ts' }] });
      expect(await runEnded()).toMatchObject({ status: 'failed', error: expect.stringContaining('Claude Code not found') });
    } finally {
      process.env.CODEREVIEWER_CLAUDE_BIN = bin;
    }
  });

  it('serves preview, confirmation and stop over HTTP', async () => {
    const { app, url } = await startServer({ live, port: 0 });
    const post = (route: string, body: unknown) => fetch(`${url}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const proposal = { ops: [{ id: 'n', kind: 'addFile', path: 'src/services/mailer.ts' }], note: 'SLOW' };
    try {
      const preview = await post('/api/live/proposal/preview', proposal);
      expect(await preview.json()).toMatchObject({ prompt: expect.stringContaining('`src/services/mailer.ts`') });
      const bad = await post('/api/live/proposal', { ops: [{ kind: 'addFile', path: '../x.ts' }] });
      expect(bad.status).toBe(400);
      expect((await bad.json()).error).toContain('is not a relative path');

      const started = await post('/api/live/proposal', proposal);
      expect(await started.json()).toMatchObject({ status: 'running', ops: proposal.ops });
      expect((await post('/api/live/proposal', proposal)).status).toBe(409);
      const file = await (await fetch(`${url}/api/live/file?path=${encodeURIComponent(service)}`)).json();
      expect(file.all.map((s: { name: string }) => s.name)).toEqual(expect.arrayContaining(['UserService', 'findUser', 'countUsers']));
      expect(await (await post('/api/live/run/stop', {})).json()).toEqual({ ok: true });
      expect(await runEnded()).toMatchObject({ status: 'stopped' });
    } finally {
      await app.close();
    }
  });

  it('keeps the run and its output in the UI store', () => {
    const run: AgentRun = { id: 'r1', status: 'running', startedAt: '', ops, done: [], fromRev: 0 };
    let store: LiveStore = { state: { ...live.state(), run: undefined, runLog: undefined }, connected: true, analyzing: false, pulses: {}, lastTouch: null };
    store = reduce(store, { type: 'run', run });
    store = reduce(store, { type: 'runOutput', runId: 'r1', line: { kind: 'text', text: 'ciao' } });
    store = reduce(store, { type: 'runOutput', runId: 'other', line: { kind: 'text', text: 'no' } });
    store = reduce(store, { type: 'run', run: { ...run, done: ['a'] } });
    expect(store.state).toMatchObject({ run: { done: ['a'] }, runLog: [{ kind: 'text', text: 'ciao' }] });
    store = reduce(store, { type: 'run', run: { ...run, id: 'r2' } });
    expect(store.state!.runLog).toEqual([]);
  });
});
