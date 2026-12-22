import { describe, expect, it } from 'vitest';
import { findNavigation, MEMORY_ROOT, memoryProject } from '../src/languages/nodejs/definition.js';

const FILES: Array<[string, string]> = [
  ['src/db.ts', [
    'export class Db {',
    '  all(table: string) { return [table]; }',
    '}',
    'export const LIMIT = 10;',
    'export const UNUSED = 1;',
  ].join('\n')],
  ['src/service.ts', [
    "import { Db, LIMIT } from './db.js';",
    '',
    'export class UserService {',
    '  constructor(private db: Db) {}',
    '  list(max = LIMIT) {',
    '    const rows = this.db.all("users");',
    '    return rows.slice(0, max);',
    '  }',
    '}',
    'console.log(JSON.stringify(1));',
  ].join('\n')],
  ['src/store.ts', [
    'export interface Store {',
    '  save(v: string): void;',
    '}',
    'export class MemoryStore implements Store {',
    '  save(v: string) { void v; }',
    '}',
    'export function persist(s: Store) { s.save("x"); }',
  ].join('\n')],
  ['src/fileStore.ts', [
    "import type { Store } from './store.js';",
    'export class FileStore implements Store {',
    '  save(v: string) { void v; }',
    '}',
  ].join('\n')],
];
const project = memoryProject(FILES);
/** Where a click on the first occurrence of `name` on a line (1-based) of a file leads. */
const at = (file: string, line: number, name: string, inside = 1) => {
  const text = FILES.find(([f]) => f === file)![1].split('\n')[line - 1];
  return findNavigation(project, MEMORY_ROOT, file, line, text.indexOf(name) + inside);
};
const places = (nav: ReturnType<typeof at>) => nav?.targets.map((t) => `${t.path}:${t.line}`);

describe('findNavigation', () => {
  it('follows a method call into another file', () => {
    const nav = at('src/service.ts', 6, 'all');
    expect(nav?.kind).toBe('definition');
    expect(nav?.targets).toEqual([{ path: 'src/db.ts', line: 2, column: 2, preview: 'all(table: string) { return [table]; }' }]);
  });

  it('follows an imported class and constant to their declaration, through the `.js` import', () => {
    expect(places(at('src/service.ts', 4, 'Db'))).toEqual(['src/db.ts:1']);
    expect(places(at('src/service.ts', 5, 'LIMIT'))).toEqual(['src/db.ts:4']);
  });

  it('finds local variables, parameters and properties in the same file', () => {
    expect(places(at('src/service.ts', 7, 'rows'))).toEqual(['src/service.ts:6']);
    expect(places(at('src/service.ts', 7, 'max'))).toEqual(['src/service.ts:5']);
    expect(places(at('src/service.ts', 6, 'db'))).toEqual(['src/service.ts:4']);
  });

  it('accepts a click right after the last letter of a name', () => {
    expect(places(at('src/service.ts', 6, 'all', 3))).toEqual(['src/db.ts:2']);
  });

  it('goes from an interface method to every implementation, to choose from', () => {
    const nav = at('src/store.ts', 2, 'save');
    expect(nav?.kind).toBe('implementation');
    expect(places(nav)).toEqual(['src/fileStore.ts:3', 'src/store.ts:5']);
  });

  it('goes from an interface to the classes that implement it', () => {
    const nav = at('src/store.ts', 1, 'Store');
    expect([nav?.kind, places(nav)]).toEqual(['implementation', ['src/fileStore.ts:2', 'src/store.ts:4']]);
  });

  it('goes from a use of an interface method to its declaration', () => {
    expect(places(at('src/store.ts', 7, 'save'))).toEqual(['src/store.ts:2']);
  });

  it('goes from a declaration nothing implements to where it is used, without the imports', () => {
    const method = at('src/db.ts', 2, 'all');
    expect([method?.kind, places(method)]).toEqual(['usage', ['src/service.ts:6']]);
    const constant = at('src/db.ts', 4, 'LIMIT');
    expect([constant?.kind, places(constant)]).toEqual(['usage', ['src/service.ts:5']]);
    expect(places(at('src/db.ts', 1, 'Db'))).toEqual(['src/service.ts:4']);
    expect(places(at('src/service.ts', 6, 'rows'))).toEqual(['src/service.ts:7']);
  });

  it('gives no target for a declaration that is never used', () => {
    expect(at('src/db.ts', 5, 'UNUSED')).toEqual({ kind: 'usage', targets: [] });
  });

  it('gives null for globals, blank space and positions that do not exist', () => {
    expect(at('src/service.ts', 10, 'stringify')).toBeNull();
    expect(findNavigation(project, MEMORY_ROOT, 'src/service.ts', 2, 0)).toBeNull();
    expect(findNavigation(project, MEMORY_ROOT, 'src/service.ts', 999, 0)).toBeNull();
    expect(findNavigation(project, MEMORY_ROOT, 'src/service.ts', 6, Number.NaN)).toBeNull();
    expect(findNavigation(project, MEMORY_ROOT, 'src/missing.ts', 1, 0)).toBeNull();
  });
});
