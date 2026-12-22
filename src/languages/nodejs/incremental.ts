import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { SourceFile } from 'ts-morph';
import type { Edge, ProjectModel } from '../../model/types.js';
import { relPath, type AnalysisContext } from './context.js';
import { createContext, runFull } from './index.js';
import { isSourcePath } from './project.js';
import { collectSymbols } from './symbols.js';
import { collectImports } from './imports.js';
import { collectCalls } from './calls.js';
import { collectDispatch } from './dispatch.js';
import { collectHeritage } from './heritage.js';
import { collectHttpCalls } from './httpClients.js';
import { FastifyCollector } from './fastify.js';
import { hashText } from './util.js';
import { collectRefs } from './refs.js';
import { findNavigation } from './definition.js';
import type { CodeNavigation } from '../../model/navigation.js';

export interface UpdateResult {
  /** Files whose text changed (repo-relative) */
  changed: string[];
  added: string[];
  removed: string[];
  /** True when the model was rebuilt from scratch instead of patched */
  full: boolean;
}

const MAX_INCREMENTAL_FILES = 50;
const FULL_REBUILD_EVERY = 200;
const MAX_FULL_CALL_SCAN = 400;

const fileOf = (id: string) => {
  const i = id.indexOf('#');
  return i < 0 ? id : id.slice(0, i);
};

/**
 * Keeps one ts-morph project alive for a directory and re-analyzes only what a set of written files can affect:
 * the files themselves, plus (for calls, inheritance and HTTP calls, which resolve names across files) every file
 * that imports them, directly or not. The result is the same model `analyzeNode` would produce for the directory.
 */
export class IncrementalAnalyzer {
  private batches = 0;

  private constructor(private ctx: AnalysisContext) {}

  static async create(root: string): Promise<IncrementalAnalyzer> {
    const ctx = await createContext(root);
    runFull(ctx);
    return new IncrementalAnalyzer(ctx);
  }

  get root(): string { return this.ctx.root; }
  get model(): ProjectModel { return this.ctx.model; }

  /** Current text of a source file, as last analyzed. */
  text(file: string): string | undefined {
    return this.ctx.project.getSourceFile(path.join(this.ctx.root, file))?.getFullText();
  }

  /** Where a click on the name at a position of a file, as it is now, leads. */
  navigation(file: string, line: number, column: number): CodeNavigation | null {
    return findNavigation(this.ctx.project, this.ctx.root, file, line, column);
  }

  /** Re-reads the given paths (repo-relative or absolute) from disk and brings the model up to date. */
  async update(paths: string[]): Promise<UpdateResult> {
    const { root, project } = this.ctx;
    const result: UpdateResult = { changed: [], added: [], removed: [], full: false };
    const refreshed: Array<{ file: string; sf: SourceFile }> = [];

    for (const p of new Set(paths.map((x) => path.resolve(root, x)))) {
      if (!p.startsWith(root + path.sep)) continue;
      const file = relPath(root, p);
      const sf = project.getSourceFile(p);
      let text: string | null = null;
      try {
        if (isSourcePath(p, statSync(p).size)) text = readFileSync(p, 'utf8');
      } catch { /* deleted or unreadable: treated as absent */ }

      if (text === null) {
        if (!sf) continue;
        project.removeSourceFile(sf);
        result.removed.push(file);
      } else if (!sf) {
        refreshed.push({ file, sf: project.addSourceFileAtPath(p) });
        result.added.push(file);
      } else if (sf.getFullText() !== text) {
        sf.refreshFromFileSystemSync();
        refreshed.push({ file, sf });
        result.changed.push(file);
      }
    }
    if (!refreshed.length && !result.removed.length) return result;

    this.batches++;
    const touched = refreshed.length + result.removed.length;
    if (touched > MAX_INCREMENTAL_FILES || this.batches % FULL_REBUILD_EVERY === 0) return this.rebuild(result);
    try {
      this.patch(refreshed, result.removed, result.added.length > 0 || result.removed.length > 0);
    } catch {
      return this.rebuild(result);
    }
    return result;
  }

  /** New project from disk: bounds memory and recovers from anything the patching got wrong. */
  private async rebuild(result: UpdateResult): Promise<UpdateResult> {
    this.ctx = await createContext(this.ctx.root);
    runFull(this.ctx);
    return { ...result, full: true };
  }

  private patch(refreshed: Array<{ file: string; sf: SourceFile }>, removed: string[], fileSetChanged: boolean) {
    const ctx = this.ctx;
    const model = ctx.model;
    const dirty = new Set([...refreshed.map((r) => r.file), ...removed]);
    const importsBefore = model.edges.filter((e) => e.kind === 'import');

    // 1. Symbols and modules of the written files
    for (const id of Object.keys(model.symbols)) if (dirty.has(model.symbols[id].file)) delete model.symbols[id];
    for (const [node, id] of ctx.nodeToId) if (dirty.has(fileOf(id))) ctx.nodeToId.delete(node);
    for (const f of removed) delete model.modules[f];
    for (const { file, sf } of refreshed) model.modules[file] = { file, language: 'nodejs', hash: hashText(sf.getFullText()) };
    for (const { file, sf } of refreshed) collectSymbols(ctx, file, sf);

    // 2. Imports: of the written files, or of every file when one appeared or disappeared (resolution may change)
    const sources = ctx.project.getSourceFiles().map((sf) => ({ sf, file: relPath(ctx.root, sf.getFilePath()) }));
    const importScope = fileSetChanged ? sources : refreshed;
    const importFiles = new Set(importScope.map((s) => s.file));
    model.edges = model.edges.filter((e) => e.kind !== 'import' || !(importFiles.has(e.from) || dirty.has(e.from)));
    for (const { file, sf } of importScope) collectImports(ctx, file, sf);

    // 3. Everything that can see the written files through imports, before or after the change
    const reverse = new Map<string, string[]>();
    for (const e of [...importsBefore, ...model.edges.filter((x) => x.kind === 'import')]) {
      const list = reverse.get(e.to);
      if (list) list.push(e.from); else reverse.set(e.to, [e.from]);
    }
    const affected = new Set(dirty);
    const queue = [...dirty];
    for (let f = queue.pop(); f !== undefined; f = queue.pop()) {
      for (const importer of reverse.get(f) ?? []) if (!affected.has(importer)) { affected.add(importer); queue.push(importer); }
    }

    // Calls also reach code that is not imported (a dependency passed in as a parameter): the callers of the written
    // files are re-read as well, and in a project of ordinary size every file is
    const callers = new Set(affected);
    if (sources.length <= MAX_FULL_CALL_SCAN) for (const s of sources) callers.add(s.file);
    else for (const e of model.edges) if (e.kind === 'call' && dirty.has(fileOf(e.to))) callers.add(fileOf(e.from));
    model.edges = model.edges.filter((e) => e.kind === 'import' || (e.kind === 'call' ? !callers.has(fileOf(e.from)) : !affected.has(fileOf(e.from))));
    model.httpCalls = model.httpCalls.filter((h) => !affected.has(h.file));
    const affectedSources = sources.filter((s) => affected.has(s.file));
    for (const { sf } of affectedSources) collectHeritage(ctx, sf);

    // 4. Routes depend on plugin registrations anywhere, so they are always recollected (this also restores
    //    the synthesized symbols of inline handlers in the written files, which the call scan needs)
    const fastify = new FastifyCollector(ctx);
    for (const { sf, file } of sources) fastify.scanFile(file, sf);
    model.routes = fastify.finalize();

    collectCalls(ctx, callers);
    collectDispatch(ctx);
    for (const { sf, file } of affectedSources) collectHttpCalls(ctx, file, sf);

    // What a unit refers to is resolved through imports too
    for (const id of Object.keys(model.refs)) if (affected.has(model.refs[id].file)) delete model.refs[id];
    for (const { sf, file } of affectedSources) collectRefs(ctx, file, sf);
  }
}

/** Order-independent form of a model, for comparing two analyses of the same tree. */
export function canonicalModel(model: ProjectModel): ProjectModel {
  const key = (e: Edge) => `${e.kind}|${e.from}|${e.to}|${e.line ?? ''}`;
  const sortKeys = <T>(rec: Record<string, T>) => Object.fromEntries(Object.entries(rec).sort(([a], [b]) => a.localeCompare(b)));
  return {
    language: model.language,
    modules: sortKeys(model.modules),
    symbols: sortKeys(model.symbols),
    refs: sortKeys(model.refs),
    edges: [...model.edges].sort((a, b) => key(a).localeCompare(key(b))),
    routes: [...model.routes].sort((a, b) => a.id.localeCompare(b.id)),
    httpCalls: [...model.httpCalls].sort((a, b) => `${a.file}|${a.line}|${a.method}`.localeCompare(`${b.file}|${b.line}|${b.method}`)),
  };
}
