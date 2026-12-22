import { existsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { ReviewResult } from '../review.js';
import { git } from '../git/exec.js';
import { ClaudeClient, ClaudeError, CLAUDE_MODEL } from '../ai/claude.js';
import { buildUserPrompt, type ExplainTarget } from '../ai/prompts.js';
import { RunBusyError, type LiveSession } from '../live/session.js';
import { ProposalError, validateProposal } from '../live/proposal.js';
import { parseHookPayload } from '../live/hooks.js';
import { timingSafeEqual } from 'node:crypto';
import type { LiveEvent } from '../model/live.js';
import type { Proposal } from '../model/proposal.js';
import type { ProjectModel } from '../model/types.js';
import type { CompareSelection } from '../model/compare.js';
import { fileView, flowView, type Workspace } from '../compare/workspace.js';
import { flowQuery, functionFlowView } from '../analysis/functionFlow.js';
import { describeCodeEdit } from '../analysis/codeEdit.js';
import { isSourcePath } from '../languages/nodejs/project.js';
import { diffTarget } from '../git/diff.js';
import { listPullRequests } from '../git/refs.js';
import { reviewNavigation } from '../compare/definitions.js';

export interface ServerOptions {
  /** Exactly one of the three: a finished PR review (classic UI), a repository to browse, or a live session */
  review?: ReviewResult;
  workspace?: Workspace;
  live?: LiveSession;
  port: number;
  apiKey?: string;
}

function webRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, '../web'), path.resolve(here, '../../dist/web')];
  const found = candidates.find((c) => existsSync(path.join(c, 'index.html')));
  if (!found) throw new Error('UI build not found. Run `npm run build:web` first.');
  return found;
}

function validTarget(t: unknown): t is ExplainTarget {
  if (!t || typeof t !== 'object') return false;
  const o = t as Record<string, unknown>;
  return o.kind === 'pr' || (o.kind === 'file' && typeof o.path === 'string') || (o.kind === 'flow' && typeof o.routeId === 'string');
}

type AnyRequest = FastifyRequest<{ Querystring: Record<string, string | undefined>; Body: Record<string, unknown> | undefined }>;

/** Diffs, sources and AI explanations of a comparison; `get` picks the comparison a request is about. */
function reviewRoutes(app: FastifyInstance, get: (req: AnyRequest) => ReviewResult | undefined, apiKey: string | undefined) {
  const claude = new ClaudeClient(apiKey);
  let keySource: 'env' | 'ui' | null = apiKey ? 'env' : null;
  const cache = new Map<string, string>();
  const none = (reply: FastifyReply) => reply.code(409).send({ error: 'no comparison selected' });

  app.get('/api/review', async (req: AnyRequest, reply) => get(req)?.data ?? none(reply));

  app.get('/api/diff', async (req: AnyRequest, reply) => {
    const review = get(req);
    if (!review) return none(reply);
    const file = review.diffs.find((d) => d.path === req.query.path);
    if (!file) return reply.code(404).send({ error: 'file not in diff' });
    if (req.query.full !== '1' || file.binary) return { path: file.path, patch: file.patch };
    const paths = [file.oldPath, file.newPath].filter((p): p is string => !!p);
    const { repo, baseSha, headSha, staged } = review.refs;
    const patch = await git(repo, ['diff', '-M', '--no-color', '--no-ext-diff', '-U100000', ...diffTarget(baseSha, headSha, staged), '--', ...new Set(paths)]);
    return { path: file.path, patch };
  });

  app.get('/api/source', async (req: AnyRequest, reply) => {
    const review = get(req);
    if (!review) return none(reply);
    const file = req.query.path ?? '';
    const base = req.query.side === 'base';
    if (!(base ? review.base : review.head).modules[file]) return reply.code(404).send({ error: 'unknown file' });
    const { repo, baseSha, headSha, staged } = review.refs;
    // `:path` is the staged version of a file
    const object = base ? `${baseSha}:${review.diffs.find((d) => d.newPath === file)?.oldPath ?? file}` : `${staged ? '' : headSha}:${file}`;
    return { path: file, content: await git(repo, ['show', object]) };
  });

  app.get('/api/definition', async (req: AnyRequest, reply) => {
    const review = get(req);
    if (!review) return none(reply);
    const side = req.query.side === 'base' ? 'base' : 'head';
    const found = await reviewNavigation(review, req.query.path ?? '', side, Number(req.query.line), Number(req.query.col));
    return found ? { ...found, side } : reply.code(404).send({ error: 'no definition found' });
  });

  app.get('/api/flow/function', async (req: AnyRequest, reply) => {
    const review = get(req);
    if (!review) return none(reply);
    const { at, side, opts } = flowQuery(req.query);
    return functionFlowView(side === 'base' ? review.base : review.head, review.data.symbols, side, at, opts) ?? reply.code(404).send({ error: 'no function here' });
  });

  app.get('/api/ai/status', async () => ({ configured: claude.configured, model: CLAUDE_MODEL, source: keySource }));

  app.post('/api/ai/key', async (req: FastifyRequest<{ Body: { apiKey?: string } }>, reply) => {
    const key = req.body?.apiKey?.trim();
    if (!key) return reply.code(400).send({ error: 'apiKey required' });
    const candidate = new ClaudeClient(key);
    try {
      await candidate.verify();
    } catch (err) {
      return reply.code(err instanceof ClaudeError && err.code === 'auth' ? 401 : 502).send({ error: (err as Error).message });
    }
    claude.setKey(key);
    keySource = 'ui';
    return { configured: true, model: CLAUDE_MODEL, source: keySource };
  });

  app.delete('/api/ai/key', async () => {
    claude.clearKey();
    keySource = null;
    cache.clear();
    return { configured: false, model: CLAUDE_MODEL, source: null };
  });

  app.post('/api/ai/preview', async (req: AnyRequest, reply) => {
    const review = get(req);
    if (!review) return none(reply);
    const target = req.body?.target;
    if (!validTarget(target)) return reply.code(400).send({ error: 'invalid target' });
    const prompt = buildUserPrompt(target, review.data, review.diffs, String(req.body?.language ?? 'English'));
    return { prompt, chars: prompt.length, model: CLAUDE_MODEL, destination: 'api.anthropic.com' };
  });

  app.post('/api/ai/explain', async (req: AnyRequest, reply: FastifyReply) => {
    const review = get(req);
    if (!review) return none(reply);
    const target = req.body?.target;
    if (!validTarget(target)) return reply.code(400).send({ error: 'invalid target' });
    if (!claude.configured) return reply.code(401).send({ error: 'No Anthropic API key configured' });
    const language = String(req.body?.language ?? 'English');
    const { baseSha, headSha, staged } = review.refs;
    const cacheKey = JSON.stringify([baseSha, headSha, target, language]);

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    if (!req.body?.refresh && !staged && cache.has(cacheKey)) {
      send('text', cache.get(cacheKey));
      send('done', { cached: true });
      res.end();
      return;
    }
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    let full = '';
    try {
      const prompt = buildUserPrompt(target, review.data, review.diffs, language);
      const result = await claude.explain(prompt, {
        signal: abort.signal,
        onText: (t) => { full += t; send('text', t); },
      });
      cache.set(cacheKey, full);
      send('done', result);
    } catch (err) {
      if (!abort.signal.aborted) send('error', { message: (err as Error).message, code: err instanceof ClaudeError ? err.code : 'unknown' });
    } finally {
      res.end();
    }
  });
}

/** The proposal in a request, checked against the code it is about; answers the request itself when it is not valid. */
function readProposal(req: { body: unknown }, reply: FastifyReply, model: ProjectModel): Proposal | null {
  try {
    return validateProposal(req.body, model);
  } catch (err) {
    if (!(err instanceof ProposalError)) throw err;
    void reply.code(400).send({ error: err.message });
    return null;
  }
}

/** Browsing a repository: pick a branch or a pull request, get its comparison as a project graph. */
function compareRoutes(app: FastifyInstance, ws: Workspace) {
  const of = (req: AnyRequest) => ws.get(req.query?.c ?? (typeof req.body?.c === 'string' ? req.body.c : undefined));
  const none = (reply: FastifyReply) => reply.code(409).send({ error: 'no comparison selected' });

  app.get('/api/compare/refs', async () => ws.refs());

  app.get('/api/compare/prs', async (_req, reply) => {
    try {
      return await listPullRequests(ws.repo);
    } catch (err) {
      const e = err as { code?: string; stderr?: string; message: string };
      const message = e.code === 'ENOENT' ? 'GitHub CLI (`gh`) not found: install it and run `gh auth login` to list the PRs.' : (e.stderr || e.message).trim();
      return reply.code(502).send({ error: message });
    }
  });

  app.post('/api/compare/select', async (req: AnyRequest, reply) => {
    const b = req.body ?? {};
    let sel: CompareSelection;
    if (b.kind === 'pr' && Number.isInteger(b.number)) sel = { kind: 'pr', number: b.number as number, uncommitted: b.uncommitted === true };
    else if (b.kind === 'branch' && typeof b.head === 'string' && typeof b.base === 'string') sel = { kind: 'branch', head: b.head, base: b.base, staged: b.staged === true, uncommitted: b.uncommitted === true };
    else return reply.code(400).send({ error: 'invalid selection' });
    try {
      return await ws.select(sel);
    } catch (err) {
      const e = err as { stderr?: string; message: string };
      return reply.code(400).send({ error: (e.stderr || e.message).trim() });
    }
  });

  app.get('/api/live/file', async (req: AnyRequest, reply) => {
    const review = of(req);
    if (!review) return none(reply);
    return fileView(review, req.query.path ?? '') ?? reply.code(404).send({ error: 'unknown file' });
  });

  app.get('/api/live/flow', async (req: AnyRequest, reply) => {
    const review = of(req);
    if (!review) return none(reply);
    return flowView(review, req.query.routeId ?? '') ?? reply.code(404).send({ error: 'unknown route' });
  });

  // Changes drawn on the graph of a comparison, as in a live session
  app.post('/api/live/proposal/preview', async (req: AnyRequest, reply) => {
    const review = of(req);
    if (!review) return none(reply);
    const proposal = readProposal(req, reply, review.head);
    if (!proposal) return reply;
    const prompt = ws.prompt(review, proposal);
    return { prompt, chars: prompt.length };
  });

  app.post('/api/live/proposal', async (req: AnyRequest, reply) => {
    const review = of(req);
    if (!review) return none(reply);
    const proposal = readProposal(req, reply, review.head);
    if (!proposal) return reply;
    try {
      return await ws.startRun(review, proposal);
    } catch (err) {
      if (err instanceof RunBusyError || err instanceof ProposalError) return reply.code(409).send({ error: err.message });
      throw err;
    }
  });

  app.get('/api/live/run', async (req: AnyRequest, reply) => {
    const review = of(req);
    return review ? ws.runOf(review) : none(reply);
  });

  app.post('/api/live/run/stop', async (req: AnyRequest, reply) => {
    const review = of(req);
    if (!review) return none(reply);
    ws.stopRun(review);
    return { ok: true };
  });

  app.addHook('onClose', async () => ws.close());

  return of;
}

function liveRoutes(app: FastifyInstance, live: LiveSession) {
  const token = Buffer.from(live.token);
  const streams = new Set<ServerResponse>();

  app.get('/api/live/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (e: LiveEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    // Every (re)connection starts from the full state, so a client can never miss a step
    send({ type: 'snapshot', state: live.state() });
    const unsubscribe = live.subscribe(send);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
    streams.add(res);
    res.on('close', () => { clearInterval(heartbeat); unsubscribe(); streams.delete(res); });
  });
  // Open streams would otherwise keep the server from closing
  app.addHook('preClose', async () => { for (const res of streams) res.end(); });

  app.get('/api/diff', async (req: FastifyRequest<{ Querystring: { path?: string; full?: string } }>, reply) => {
    const file = req.query.path ?? '';
    const patch = live.diff(file, req.query.full === '1');
    if (patch === null) return reply.code(404).send({ error: 'file unchanged since the session started' });
    return { path: file, patch };
  });

  app.get('/api/source', async (req: FastifyRequest<{ Querystring: { path?: string; side?: string } }>, reply) => {
    const file = req.query.path ?? '';
    const content = live.source(file, req.query.side === 'base' ? 'base' : 'head');
    if (content === null) return reply.code(404).send({ error: 'unknown file' });
    return { path: file, content };
  });

  app.get('/api/definition', async (req: FastifyRequest<{ Querystring: { path?: string; side?: string; line?: string; col?: string } }>, reply) => {
    const side = req.query.side === 'base' ? 'base' : 'head';
    const found = live.navigation(req.query.path ?? '', side, Number(req.query.line), Number(req.query.col));
    return found ? { ...found, side } : reply.code(404).send({ error: 'no definition found' });
  });

  app.get('/api/flow/function', async (req: FastifyRequest<{ Querystring: Record<string, string | undefined> }>, reply) => {
    const { at, side, opts } = flowQuery(req.query);
    return live.functionFlow(side, at, opts) ?? reply.code(404).send({ error: 'no function here' });
  });

  app.get('/api/live/file', async (req: FastifyRequest<{ Querystring: { path?: string } }>, reply) => {
    return live.fileView(req.query.path ?? '') ?? reply.code(404).send({ error: 'unknown file' });
  });

  app.get('/api/live/flow', async (req: FastifyRequest<{ Querystring: { routeId?: string } }>, reply) => {
    return live.flow(req.query.routeId ?? '') ?? reply.code(404).send({ error: 'unknown route' });
  });

  // Changes drawn on the graph: `preview` shows the exact prompt, `proposal` starts Claude Code on it
  const proposalOf = (req: FastifyRequest, reply: FastifyReply) => readProposal(req, reply, live.model);

  app.post('/api/live/proposal/preview', async (req, reply) => {
    const proposal = proposalOf(req, reply);
    if (!proposal) return reply;
    const prompt = live.prompt(proposal);
    return { prompt, chars: prompt.length };
  });

  app.post('/api/live/proposal', async (req, reply) => {
    const proposal = proposalOf(req, reply);
    if (!proposal) return reply;
    try {
      return live.startRun(proposal);
    } catch (err) {
      if (err instanceof RunBusyError) return reply.code(409).send({ error: err.message });
      throw err;
    }
  });

  app.post('/api/live/run/stop', async () => {
    live.stopRun();
    return { ok: true };
  });

  // Called by the Claude Code hook command, which reads the token from a user-private file
  app.post('/api/live/hook', async (req, reply) => {
    const given = Buffer.from(String(req.headers['x-codereviewer-token'] ?? ''));
    if (given.length !== token.length || !timingSafeEqual(given, token)) return reply.code(403).send({ error: 'bad token' });
    const ev = parseHookPayload(req.body, live.root);
    if (ev) live.hook(ev);
    return { ok: !!ev };
  });
}

export async function startServer(opts: ServerOptions) {
  const app = Fastify({ logger: false, bodyLimit: 16 * 1024 * 1024 });

  // Loopback only + Host check against DNS rebinding; JSON bodies only (forces CORS preflight, which we never grant).
  app.addHook('onRequest', async (req, reply) => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return reply.code(403).send({ error: 'forbidden host' });
    if (req.method !== 'GET' && req.method !== 'HEAD' && !(req.headers['content-type'] ?? '').startsWith('application/json')) {
      return reply.code(415).send({ error: 'application/json required' });
    }
  });

  app.get('/api/mode', async () => ({ mode: opts.live ? 'live' : opts.workspace ? 'compare' : 'review' }));
  // What the code typed in a file changes, compared with what it was
  app.post('/api/edit/describe', async (req: AnyRequest, reply) => {
    const { path: file, original, content } = req.body ?? {};
    if (typeof file !== 'string' || !isSourcePath(file) || typeof original !== 'string' || typeof content !== 'string') return reply.code(400).send({ error: 'invalid edit' });
    return describeCodeEdit(file, original, content);
  });
  const { review, workspace } = opts;
  if (opts.live) liveRoutes(app, opts.live);
  else if (workspace) reviewRoutes(app, compareRoutes(app, workspace), opts.apiKey);
  else if (review) reviewRoutes(app, () => review, opts.apiKey);
  else throw new Error('startServer needs a review, a workspace or a live session');

  // Static UI (prebuilt by Vite): small handler instead of a plugin, all assets are local.
  const root = webRoot();
  const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png', '.json': 'application/json',
  };
  app.get('/*', async (req, reply) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep)) return reply.code(403).send();
    try {
      const body = await readFile(abs);
      return reply.type(TYPES[path.extname(abs)] ?? 'application/octet-stream').send(body);
    } catch {
      return reply.code(404).send({ error: 'not found' });
    }
  });

  const address = await app.listen({ host: '127.0.0.1', port: opts.port });
  return { app, url: address.replace('127.0.0.1', 'localhost').replace('[::1]', 'localhost') };
}
