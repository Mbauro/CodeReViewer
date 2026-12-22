import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeNode } from '../src/languages/nodejs/index.js';
import { canonicalModel, IncrementalAnalyzer } from '../src/languages/nodejs/incremental.js';
import { makeFixtureRepo } from './helpers.js';

describe('incremental analysis', () => {
  let repo: string;
  let analyzer: IncrementalAnalyzer;
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  };
  const sameAsFull = async () => expect(canonicalModel(analyzer.model)).toEqual(canonicalModel(await analyzeNode(repo)));

  beforeAll(async () => {
    repo = makeFixtureRepo();
    analyzer = await IncrementalAnalyzer.create(repo);
  });

  it('starts equal to a full analysis', sameAsFull);

  it('records what each declaration and method uses', () => {
    const refs = analyzer.model.refs;
    expect(refs['src/services/userService.ts#UserService.getUser'].uses).toEqual([]);
    expect(refs['src/services/userService.ts#UserService.constructor'].uses).toEqual(['src/services/db.ts#Db']);
    expect(refs['src/routes/users.ts#service'].uses).toEqual(['src/services/db.ts#Db', 'src/services/userService.ts#UserService']);
    expect(refs['src/routes/users.ts#getUserHandler'].uses).toEqual(['src/routes/users.ts#service']);
    expect(refs['src/routes/users.ts#usersRoutes'].uses).toEqual(['src/routes/users.ts#getUserHandler', 'src/routes/users.ts#service']);
    expect(refs['src/server.ts#buildServer'].uses).toEqual(['src/routes/users.ts#usersRoutes']);
    expect(refs['client/api.ts#fetchUser'].uses).toEqual(['client/api.ts#BASE']);
  });

  it('ignores a write that changes nothing', async () => {
    expect(await analyzer.update(['src/services/db.ts'])).toEqual({ changed: [], added: [], removed: [], full: false });
  });

  it('follows a modified file and its dependants', async () => {
    const file = 'src/services/userService.ts';
    write(file, readFileSync(path.join(repo, file), 'utf8')
      .replace("return this.db.find('users', id);", "const user = this.db.find('users', id);\n    this.db.update('users', id, {});\n    return user;")
      .replace(/\n  deleteUser[\s\S]*?\n  }\n/, '\n'));
    const res = await analyzer.update([file]);
    expect(res).toMatchObject({ changed: [file], full: false });
    expect(analyzer.model.symbols[`${file}#UserService.deleteUser`]).toBeUndefined();
    expect(analyzer.model.edges).toContainEqual(expect.objectContaining({ kind: 'call', from: `${file}#UserService.getUser`, to: 'src/services/db.ts#Db.update' }));
    await sameAsFull();
  });

  it('follows a route change in a file that was not the one written first', async () => {
    const file = 'src/routes/users.ts';
    write(file, readFileSync(path.join(repo, file), 'utf8')
      .replace("  fastify.delete('/users/:id', async (req: any) => service.deleteUser(req.params.id));\n", "  fastify.post('/users', async () => service.listUsers());\n"));
    await analyzer.update([file]);
    expect(analyzer.model.routes.map((r) => r.id).sort()).toEqual(['GET /api/users', 'GET /api/users/:id', 'GET /health', 'POST /api/users']);
    await sameAsFull();
  });

  it('follows an added file that others start importing', async () => {
    write('src/services/audit.ts', "import { Db } from './db.js';\nexport function audit(db: Db, what: string) {\n  return db.update('audit', what, {});\n}\n");
    write('src/services/userService.ts', readFileSync(path.join(repo, 'src/services/userService.ts'), 'utf8')
      .replace("import { Db } from './db.js';", "import { Db } from './db.js';\nimport { audit } from './audit.js';")
      .replace("return this.db.all('users');", "audit(this.db, 'list');\n    return this.db.all('users');"));
    const res = await analyzer.update(['src/services/audit.ts', 'src/services/userService.ts']);
    expect(res.added).toEqual(['src/services/audit.ts']);
    expect(analyzer.model.edges).toContainEqual(expect.objectContaining({ kind: 'import', from: 'src/services/userService.ts', to: 'src/services/audit.ts' }));
    await sameAsFull();
  });

  it('follows a deleted file', async () => {
    rmSync(path.join(repo, 'client/api.ts'));
    const res = await analyzer.update(['client/api.ts']);
    expect(res.removed).toEqual(['client/api.ts']);
    expect(analyzer.model.httpCalls).toEqual([]);
    await sameAsFull();
  });

  it('follows a file deleted while others still import it', async () => {
    rmSync(path.join(repo, 'src/services/audit.ts'));
    await analyzer.update(['src/services/audit.ts']);
    expect(analyzer.model.edges.some((e) => e.to.startsWith('src/services/audit.ts'))).toBe(false);
    await sameAsFull();
  });
});
