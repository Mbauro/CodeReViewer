import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeCodeEdit, editApplied } from '../src/analysis/codeEdit.js';
import { fulfilled, ProposalError, proposalPrompt, validateProposal } from '../src/live/proposal.js';
import { LiveSession } from '../src/live/session.js';
import { startServer } from '../src/server/index.js';
import { overlay, withOp } from '../web/src/live/draft.js';
import { makeFixtureRepo } from './helpers.js';

const service = 'src/services/userService.ts';

describe('code typed in a file', () => {
  let repo: string;
  let live: LiveSession;
  let original: string;
  let content: string;
  const op = () => ({ id: 'e', kind: 'editFile' as const, path: service, original, content });

  beforeAll(async () => {
    repo = makeFixtureRepo();
    live = await LiveSession.start(repo, { watch: false });
    original = readFileSync(path.join(repo, service), 'utf8');
    content = `${original.replace(/getUser\(id: string\) \{/, '$&\n    if (!id) throw new Error("missing id");')}\nexport function audit() {\n  return 1;\n}\n`;
    expect(content.split('\n').length).toBe(original.split('\n').length + 5);
  });
  afterAll(() => live.close());

  it('is recognized as changes to functions, not to the class around them', () => {
    const found = describeCodeEdit(service, original, content);
    expect(found).toMatchObject({ additions: 5, deletions: 0 });
    expect(found.symbols).toEqual([{ name: 'audit()', status: 'added' }, { name: 'UserService.getUser()', status: 'modified' }]);
    // a comment is part of the edit too
    expect(describeCodeEdit(service, original, original.replace(/getUser\(id: string\) \{/, '$&\n    // why')).symbols).toEqual([{ name: 'UserService.getUser()', status: 'modified' }]);
    // half-written code still has an answer
    expect(describeCodeEdit(service, original, `${original}\nfunction (`).additions).toBeGreaterThan(0);
  });

  it('reaches the agent as an exact diff', () => {
    const clean = validateProposal({ ops: [op()] }, live.model);
    expect(clean.ops).toEqual([op()]);
    const prompt = proposalPrompt(clean, live.model);
    expect(prompt).toContain('## Code to change');
    expect(prompt).toContain('+    if (!id) throw new Error("missing id");');
    const fenced = proposalPrompt({ ops: [{ ...op(), content: `${original}// \`\`\`\n` }] }, live.model);
    expect(fenced).toContain('````diff');
    const refuse = (o: object) => { try { validateProposal({ ops: [o] }, live.model); return ''; } catch (e) { if (e instanceof ProposalError) return e.message; throw e; } };
    expect(refuse({ ...op(), content: original })).toContain('has not been changed');
    expect(refuse({ ...op(), path: 'src/nope.ts' })).toContain('does not exist');
    expect(refuse({ ...op(), path: '../x.ts' })).toContain('not a relative path');
  });

  it('is done once its lines are in the file, whatever else changed', async () => {
    const done = () => fulfilled(op(), live.model, [op()], (f) => live.source(f, 'head'));
    expect(done()).toBe(false);
    writeFileSync(path.join(repo, service), `// another change\n${content}`);
    live.notify([service]);
    await live.flush();
    expect(done()).toBe(true);
    expect(editApplied('a\nb\n', 'a\n', 'a\nb\nc\n')).toBe(false);
    expect(editApplied('a\nb\n', 'a\n', 'a\nc\n')).toBe(true);
    expect(editApplied('a\nb\n', 'b\na\n', 'a\nb\n')).toBe(false);
  });

  it('replaces the previous version in the draft and marks the file', () => {
    expect(withOp([op()], { ...op(), id: 'f', content: 'x' })).toEqual([{ ...op(), id: 'f', content: 'x' }]);
    expect(overlay(live.state().files, live.state().edges, [op()]).marks[service]).toEqual({ edited: true, symbols: 0 });
  });

  it('is described over HTTP', async () => {
    const { app, url } = await startServer({ live, port: 0 });
    const post = (body: object) => fetch(`${url}/api/edit/describe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(await (await post({ path: service, original, content })).json()).toMatchObject({ additions: 5 });
    expect((await post({ path: service, original })).status).toBe(400);
    await app.close();
  });
});
