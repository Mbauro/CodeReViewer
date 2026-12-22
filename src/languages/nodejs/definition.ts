import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Node, Project } from 'ts-morph';
import type { CodeLocation, CodeNavigation } from '../../model/navigation.js';
import { relPath } from './context.js';
import { COMPILER_OPTIONS, listSourceFiles } from './project.js';

/** Root of the projects built by `memoryProject`. */
export const MEMORY_ROOT = '/repo';

/** A project that exists only in memory, for a version of the code that is not on disk (repo-relative path -> text). */
export function memoryProject(files: Iterable<[string, string]>): Project {
  const project = new Project({
    compilerOptions: COMPILER_OPTIONS, useInMemoryFileSystem: true, skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true,
  });
  for (const [file, text] of files) project.createSourceFile(`${MEMORY_ROOT}/${file}`, text, { overwrite: true });
  return project;
}

/** In-memory project of the source files under a directory; the directory is not needed afterwards. */
export async function memoryProjectFromDir(dir: string): Promise<Project> {
  const root = path.resolve(dir);
  const files = await listSourceFiles(root);
  const texts = await Promise.all(files.map(async (abs) => [relPath(root, abs), await readFile(abs, 'utf8')] as [string, string]));
  return memoryProject(texts);
}

const MAX_TARGETS = 200;

/**
 * Where a click on a name leads, as in an editor (TypeScript language service):
 * - on a use of the name: its declaration;
 * - on the declaration itself: what implements it (classes of an interface, overrides of a method...), or, when
 *   nothing does, the places that use it.
 * Several targets are a choice for the user. Null when there is no name there, or when it is declared outside the
 * project (a library, a global).
 */
export function findNavigation(project: Project, root: string, file: string, line: number, column: number): CodeNavigation | null {
  const sf = project.getSourceFile(path.join(root, file));
  if (!sf || !Number.isInteger(line) || !Number.isInteger(column)) return null;
  const starts = sf.compilerNode.getLineStarts();
  if (line < 1 || line > starts.length) return null;
  const lineEnd = line < starts.length ? starts[line] - 1 : sf.getFullText().length;
  const pos = Math.min(starts[line - 1] + Math.max(0, column), lineEnd);
  const service = project.getLanguageService().compilerObject;
  const name = sf.getFilePath();

  type Span = { fileName: string; textSpan: { start: number; length: number } };
  const key = (s: Span) => `${s.fileName}:${s.textSpan.start}`;
  const locate = (spans: readonly Span[], skip = new Set<string>()): CodeLocation[] => {
    const seen = new Set<string>();
    const out: CodeLocation[] = [];
    for (const s of spans) {
      const target = project.getSourceFile(s.fileName);
      const rel = relPath(root, s.fileName);
      if (!target || rel.startsWith('..') || skip.has(key(s))) continue;
      const at = target.compilerNode.getLineAndCharacterOfPosition(s.textSpan.start);
      if (seen.has(`${rel}:${at.line}`)) continue;
      seen.add(`${rel}:${at.line}`);
      const lines = target.compilerNode.getLineStarts();
      const text = target.getFullText().slice(lines[at.line], at.line + 1 < lines.length ? lines[at.line + 1] : undefined);
      out.push({ path: rel, line: at.line + 1, column: at.character, preview: text.trim().slice(0, 160) });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line).slice(0, MAX_TARGETS);
  };

  const defs: readonly Span[] = service.getDefinitionAtPosition(name, pos) ?? [];
  const onDeclaration = defs.some((d) => d.fileName === name && d.textSpan.start <= pos && pos <= d.textSpan.start + d.textSpan.length);
  if (!onDeclaration) {
    const targets = locate(defs);
    return targets.length ? { kind: 'definition', targets } : null;
  }

  const own = new Set(defs.map(key));
  const implementations = locate(service.getImplementationAtPosition(name, pos) ?? [], own);
  if (implementations.length) return { kind: 'implementation', targets: implementations };

  // Nothing implements it: show where it is used, leaving out the imports that only bring the name in
  const uses = (service.getReferencesAtPosition(name, pos) ?? []).filter((r) => {
    const node = project.getSourceFile(r.fileName)?.getDescendantAtPos(r.textSpan.start);
    return !node?.getFirstAncestor((a) => Node.isImportDeclaration(a) || Node.isExportDeclaration(a));
  });
  return { kind: 'usage', targets: locate(uses, own) };
}
