import { describe, expect, it } from 'vitest';
import { pathMatches } from '../src/analysis/linkRoutes';
import { normalizeUrl } from '../src/languages/nodejs/httpClients';
import { joinPath } from '../src/languages/nodejs/fastify';
import { parseUnifiedDiff } from '../src/git/diff';

describe('route matching', () => {
  it.each([
    ['/api/users/*', '/api/users/:id', true],
    ['/api/users/*/avatar', '/api/users/:id/avatar', true],
    ['/api/users', '/api/users/:id', false],
    ['/api/user-*', '/api/:slug', true],
    ['/files/a/b', '/files/*', true],
  ])('%s vs %s', (client, route, expected) => expect(pathMatches(client, route)).toBe(expected));

  it('normalizes client urls', () => {
    expect(normalizeUrl('http://localhost:3000/api/users/*?x=1')).toBe('/api/users/*');
    expect(normalizeUrl('*/api/users/')).toBe('/api/users');
    expect(normalizeUrl('users')).toBeNull();
  });

  it('joins prefixes', () => {
    expect(joinPath('/api/', '/users')).toBe('/api/users');
    expect(joinPath('', '/')).toBe('/');
  });
});

describe('diff parser', () => {
  it('parses renames, additions and hunks', () => {
    const files = parseUnifiedDiff(`diff --git a/a.ts b/b.ts
similarity index 90%
rename from a.ts
rename to b.ts
index 1..2 100644
--- a/a.ts
+++ b/b.ts
@@ -1,2 +1,3 @@
 x
-y
+z
+w
diff --git a/new.ts b/new.ts
new file mode 100644
--- /dev/null
+++ b/new.ts
@@ -0,0 +1 @@
+hello
`);
    expect(files.map((f) => [f.path, f.oldPath, f.status, f.additions, f.deletions])).toEqual([
      ['b.ts', 'a.ts', 'renamed', 2, 1],
      ['new.ts', null, 'added', 1, 0],
    ]);
    expect(files[0].hunks[0]).toMatchObject({ oldRange: { start: 1, end: 2 }, newRange: { start: 1, end: 3 } });
  });
});
