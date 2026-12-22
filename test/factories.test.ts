import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeNode } from '../src/languages/nodejs/index';
import { IncrementalAnalyzer, canonicalModel } from '../src/languages/nodejs/incremental';
import { buildFlow } from '../src/analysis/flows';

function project(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'codereviewer-fac-'));
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), content);
  }
  return dir;
}

// Express app wired by hand, services built by factories, no types: nothing is imported where it is called
const FILES = {
  'src/app.js': `
import express from 'express';
import { createUserRepository } from './userRepository.js';
import { createAuthService } from './authService.js';
import { createAuthRouter } from './authRoutes.js';
export function createApp({ pool }) {
  const app = express();
  const userRepository = createUserRepository(pool);
  const authService = createAuthService({ userRepository });
  app.use('/api/auth', createAuthRouter({ authService }));
  return app;
}`,
  'src/authRoutes.js': `
import { Router } from 'express';
import { validate } from './validation.js';
export function createAuthRouter({ authService }) {
  const router = Router();
  router.post('/register', async (req, res) => {
    validate(req.body);
    const user = await authService.register(req.body);
    return res.status(201).json(user);
  });
  return router;
}`,
  'src/validation.js': `export function validate(body) { return !!body; }`,
  'src/authService.js': `
export function createAuthService({ userRepository }) {
  function hash(p) { return p; }
  return {
    async register(data) { return userRepository.create({ ...data, password: hash(data.password) }); },
    hash,
  };
}`,
  'src/userRepository.js': `
export function createUserRepository(pool) {
  const find = async (id) => pool.execute('select', [id]);
  return { create: async (row) => pool.execute('insert', [row]), find };
}`,
};

describe('services built by factories', () => {
  it('makes the functions of a returned object symbols', async () => {
    const model = await analyzeNode(project(FILES));
    expect(Object.keys(model.symbols)).toEqual(expect.arrayContaining([
      'src/authService.js#createAuthService.register',
      'src/authService.js#createAuthService.hash',
      'src/userRepository.js#createUserRepository.create',
      'src/userRepository.js#createUserRepository.find',
    ]));
    expect(model.symbols['src/authService.js#createAuthService.register']).toMatchObject({ name: 'register', kind: 'function', isAsync: true });
  });

  it('follows an Express endpoint through injected dependencies', async () => {
    const model = await analyzeNode(project(FILES));
    expect(model.routes.map((r) => [r.id, r.framework])).toEqual([['POST /api/auth/register', 'express']]);
    const flow = buildFlow(model.routes[0], model, []);
    expect(flow.participants[0].label).toBe('Express POST /api/auth/register');
    expect(flow.steps.map((s) => s.label)).toEqual(['handler', 'validate()', 'register()', 'create()', 'hash()']);
  });

  it('does not guess when the receiver does not name the owner, or the name is ambiguous', async () => {
    const model = await analyzeNode(project({
      'a.js': `export function createA() { return { run() {} }; }`,
      'b.js': `export function createB() { return { run() {} }; }`,
      'main.js': `export function go(thing, a) { thing.run(); a.run(); }`,
    }));
    expect(model.edges.filter((e) => e.kind === 'call')).toEqual([]);
  });

  it('gives the same model when patched after a write as when analyzed from scratch', async () => {
    const dir = project(FILES);
    const analyzer = await IncrementalAnalyzer.create(dir);
    writeFileSync(path.join(dir, 'src/authService.js'), FILES['src/authService.js'].replace('async register(', 'async signUp('));
    writeFileSync(path.join(dir, 'src/authRoutes.js'), FILES['src/authRoutes.js'].replace('authService.register(', 'authService.signUp('));
    await analyzer.update(['src/authService.js']);
    await analyzer.update(['src/authRoutes.js']);
    expect(canonicalModel(analyzer.model)).toEqual(canonicalModel(await analyzeNode(dir)));
    expect(analyzer.model.edges.some((e) => e.to === 'src/authService.js#createAuthService.signUp')).toBe(true);
  });
});

import { functionFlowView, symbolAt } from '../src/analysis/functionFlow';

describe('flow diagram of any function', () => {
  const CHAIN = {
    'a.js': `import { b1, b2 } from './b.js';\nexport function start() {\n  b1();\n  b2();\n}`,
    'b.js': `import { c } from './c.js';\nexport function b1() { c(); }\nexport function b2() { c(); }`,
    'c.js': `import { d } from './d.js';\nexport function c() { d(); }`,
    'd.js': `export function d() { return 1; }`,
  };
  const labels = (v: ReturnType<typeof functionFlowView>) => v!.diagram.elements.filter((e) => e.type === 'message').map((e) => e.match);

  it('finds the innermost function around a line', async () => {
    const model = await analyzeNode(project(FILES));
    expect(symbolAt(model, 'src/authService.js', 5)?.id).toBe('src/authService.js#createAuthService.register');
    expect(symbolAt(model, 'src/authRoutes.js', 7)?.id).toBe('src/authRoutes.js#route:POST /register');
    expect(symbolAt(model, 'src/authRoutes.js', 2)).toBeUndefined();
  });

  it('follows two levels and leaves deeper calls closed until asked', async () => {
    const model = await analyzeNode(project(CHAIN));
    const view = functionFlowView(model, [], 'head', { file: 'a.js', line: 3 });
    expect(view!.symbol).toMatchObject({ id: 'a.js#start', name: 'start' });
    expect(labels(view)).toEqual(['start()', 'b1()', 'c() ▸', 'b2()', 'c() ▸']);
    const closed = view!.diagram.elements.find((e) => e.toggle);
    expect(closed!.toggle).toEqual({ id: 'c.js#c', open: false });

    // opened on request, and only once: the second call to c() does not repeat what is inside it
    expect(labels(functionFlowView(model, [], 'head', { id: 'a.js#start' }, { expanded: ['c.js#c'] }))).toEqual(['start()', 'b1()', 'c() ▾', 'd()', 'b2()', 'c()']);
    expect(labels(functionFlowView(model, [], 'head', { id: 'a.js#start' }, { depth: 1 }))).toEqual(['start()', 'b1() ▸', 'b2() ▸']);
  });

  it('stops at the cap and says how much is left out', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `f${i}`);
    const model = await analyzeNode(project({
      'lib.js': names.map((n) => `export function ${n}() {}`).join('\n'),
      'main.js': `import { ${names.join(', ')} } from './lib.js';\nexport function all() {\n${names.map((n) => `  ${n}();`).join('\n')}\n}`,
    }));
    const view = functionFlowView(model, [], 'head', { id: 'main.js#all' })!;
    expect(view.calls).toBe(24);
    expect(view.omitted).toBe(6);
    expect(view.diagram.code).toContain('6 more calls not shown');
  });

  it('answers nothing outside a function', async () => {
    const model = await analyzeNode(project(CHAIN));
    expect(functionFlowView(model, [], 'head', { file: 'a.js', line: 1 })).toBeNull();
  });
});

import { compareEdges, compareSymbols } from '../src/analysis/compare';
import { fileDiagram } from '../src/diagrams/functionGraph';

describe('diagram of a file', () => {
  it('draws the functions of a file without classes, and who calls what', async () => {
    const model = await analyzeNode(project(FILES));
    const d = fileDiagram('src/authRoutes.js', compareSymbols(model, model), compareEdges(model, model));
    expect(d.kind).toBe('flowchart');
    const name = (id: string) => d.code.match(new RegExp(`(n\\d+)\\["${id.replace(/[()]/g, '\\$&')}"\\]`))?.[1];
    expect(d.code).toContain('subgraph gown["src/authRoutes.js"]');
    expect(d.code).toContain(`${name('createApp()')} --> ${name('createAuthRouter()')}`);
    expect(d.code).toContain(`${name('POST /register (handler)')} --> ${name('validate()')}`);
    expect(d.code).toContain(`${name('POST /register (handler)')} --> ${name('register()')}`);
    // the caller's file is drawn before this one, what is called after
    expect(d.code.indexOf('"src/app.js"')).toBeLessThan(d.code.indexOf('gown['));
    expect(d.code.indexOf('gown[')).toBeLessThan(d.code.indexOf('"src/authService.js"'));
    expect(d.elements.find((e) => e.match === 'register()')).toMatchObject({ file: 'src/authService.js', line: 5 });
  });

  it('draws the methods of classes as functions too, without a class diagram', async () => {
    const model = await analyzeNode(project({ 'a.ts': `export class A { run() {} }\nexport function make() { return new A().run(); }` }));
    const d = fileDiagram('a.ts', compareSymbols(model, model), compareEdges(model, model));
    expect(d.kind).toBe('flowchart');
    expect(d.code).toMatch(/(n\d+)\["make\(\)"\]/);
    expect(d.code).toContain('["A.run()"]');
  });
});

describe('calls made only under a condition', () => {
  const SRC = {
    'lib.js': `
export function load() {}
export function save() {}
export function warn() {}
export function retry() {}
export function each() {}
export function always() {}
export function inner() {}
export function nested() { if (globalThis.x) inner(); }
export class Failure extends Error { constructor(m) { super(m); } }`,
    'main.js': `
import { load, save, warn, retry, each, always, nested, Failure } from './lib.js';
export function run(items, mode) {
  always();
  if (items.length > 0) {
    save();
  } else if (mode === 'strict') {
    warn();
  } else {
    retry();
  }
  for (const item of items) each(item);
  try {
    load();
  } catch (err) {
    if (err.code === 'A') throw new Failure('a');
    throw new Failure('b');
  }
  mode && nested();
}`,
  };
  const body = (code: string) => code.split('\n').slice(2).filter((l) => !/^\s+(participant|actor) /.test(l)).map((l) => l.trim());

  it('records the blocks around each call, and what several calls to one function share', async () => {
    const model = await analyzeNode(project(SRC));
    const edge = (to: string) => model.edges.find((e) => e.kind === 'call' && e.from === 'main.js#run' && e.to === to)!;
    expect(edge('lib.js#always').blocks).toBeUndefined();
    expect(edge('lib.js#load').blocks).toBeUndefined();
    expect(edge('lib.js#save').blocks).toEqual([{ kind: 'if', line: 5, branch: 0, text: 'items.length > 0' }]);
    expect(edge('lib.js#warn').blocks).toEqual([{ kind: 'if', line: 5, branch: 1, text: "mode === 'strict'" }]);
    expect(edge('lib.js#retry').blocks).toEqual([{ kind: 'if', line: 5, branch: 2, text: "not (mode === 'strict')", last: true }]);
    expect(edge('lib.js#each').blocks).toEqual([{ kind: 'loop', line: 12, text: 'for each item of items' }]);
    // thrown twice, once inside a further `if`: only the `catch` is true of both
    expect(edge('lib.js#Failure.constructor')).toMatchObject({ throws: true, blocks: [{ kind: 'catch', text: 'on error' }] });
  });

  it('draws them inside boxes saying when they run', async () => {
    const model = await analyzeNode(project(SRC));
    const view = functionFlowView(model, [], 'head', { id: 'main.js#run' })!;
    expect(body(view.diagram.code)).toEqual([
      'P0->>P1: run()',
      'P1->>P2: always()',
      'alt if items.length #gt; 0',
      'P1->>P2: save()',
      "else else if mode === 'strict'",
      'P1->>P2: warn()',
      'else else',
      'P1->>P2: retry()',
      'end',
      'loop for each item of items',
      'P1->>P2: each()',
      'end',
      'P1->>P2: load()',
      'opt on error',
      'P1->>P3: throw new Failure()',
      'end',
      'opt if mode',
      'P1->>P2: nested()',
      'opt if globalThis.x',
      'P2->>P2: inner()',
      'end',
      'end',
    ]);
    expect(view.diagram.elements.filter((e) => e.type === 'message').map((e) => e.match)).toContain('throw new Failure()');
  });

  it('keeps the model of a patched project equal to a fresh analysis', async () => {
    const dir = project(SRC);
    const analyzer = await IncrementalAnalyzer.create(dir);
    writeFileSync(path.join(dir, 'main.js'), SRC['main.js'].replace('always();', 'if (mode) always();'));
    await analyzer.update(['main.js']);
    expect(canonicalModel(analyzer.model)).toEqual(canonicalModel(await analyzeNode(dir)));
    expect(analyzer.model.edges.find((e) => e.to === 'lib.js#always')!.blocks).toEqual([{ kind: 'if', line: 4, branch: 0, text: 'mode' }]);
  });
});

describe('calls through an interface', () => {
  const SRC = {
    'port.ts': `
export interface Identity {
  resolve: (id: string) => Promise<string | undefined>
  forget(id: string): void
}`,
    'repo.ts': `
import { type Identity } from './port.js'
import { lookup } from './lookup.js'
export class Repo implements Identity {
  async resolve(id: string) { return lookup(id) }
  forget(id: string) { void id }
}`,
    'lookup.ts': `export function lookup(id: string) { return id }`,
    'memory.ts': `
import { type Identity } from './port.js'
export function createMemoryIdentity(): Identity {
  return { resolve: async (id) => id, forget() {} }
}`,
    'repo.test.ts': `
import { type Identity } from './port.js'
export const fake: Identity = { resolve: async () => undefined, forget: () => undefined }`,
    'use.ts': `
import { type Identity } from './port.js'
export async function identityOf(identity: Identity, id: string) { return identity.resolve(id) }`,
  };
  const dispatch = (model: Awaited<ReturnType<typeof analyzeNode>>, member: string) =>
    model.edges.filter((e) => e.dispatch && e.from === `port.ts#Identity.${member}`).map((e) => e.to).sort();

  it('carries a member on to what implements it: classes and typed objects, not test doubles', async () => {
    const model = await analyzeNode(project(SRC));
    expect(dispatch(model, 'resolve')).toEqual(['memory.ts#createMemoryIdentity.resolve', 'repo.ts#Repo.resolve']);
    expect(dispatch(model, 'forget')).toEqual(['memory.ts#createMemoryIdentity.forget', 'repo.ts#Repo.forget']);
    const view = functionFlowView(model, [], 'head', { id: 'use.ts#identityOf' }, { depth: 3 })!;
    expect(view.diagram.code.split('\n').slice(-8).map((l) => l.trim())).toEqual([
      'P0->>P1: identityOf()',
      'P1->>P2: resolve()',
      'alt if the implementation is createMemoryIdentity',
      'P2->>P3: resolve()',
      'else else if the implementation is Repo',
      'P2->>P4: resolve()',
      'P4->>P5: lookup()',
      'end',
    ]);
  });

  it('shows in the graph of a file who calls its functions through the interface', async () => {
    const model = await analyzeNode(project(SRC));
    const symbols = Object.values(model.symbols).map((s) => ({ id: s.id, status: 'unchanged' as const, base: s, head: s }));
    const edges = model.edges.map((e) => ({ ...e, status: 'unchanged' as const }));
    const impl = fileDiagram('repo.ts', symbols, edges);
    expect(impl.elements.map((e) => e.match)).toEqual(expect.arrayContaining(['identityOf()', 'Identity.resolve()', 'Repo.resolve()', 'lookup()']));
    expect(impl.code).toContain('-. implemented by .->');
    const port = fileDiagram('port.ts', symbols, edges);
    expect(port.elements.map((e) => e.match)).toEqual(expect.arrayContaining(['identityOf()', 'Identity.resolve()', 'Repo.resolve()']));
  });

  it('follows a new implementation after a write like a fresh analysis', async () => {
    const dir = project(SRC);
    const analyzer = await IncrementalAnalyzer.create(dir);
    writeFileSync(path.join(dir, 'other.ts'), `import { type Identity } from './port.js'\nexport class Other implements Identity { async resolve() { return undefined } forget() {} }`);
    await analyzer.update(['other.ts']);
    expect(dispatch(analyzer.model, 'resolve')).toContain('other.ts#Other.resolve');
    expect(canonicalModel(analyzer.model)).toEqual(canonicalModel(await analyzeNode(dir)));
  });
});
