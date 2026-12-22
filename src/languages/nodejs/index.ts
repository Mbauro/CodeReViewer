import { readFile } from 'node:fs/promises';
import type { LanguageAdapter } from '../adapter.js';
import { emptyModel, type ProjectModel } from '../../model/types.js';
import { relPath, type AnalysisContext } from './context.js';
import { createProject, listSourceFiles, NODE_EXTENSIONS } from './project.js';
import { collectSymbols } from './symbols.js';
import { collectImports } from './imports.js';
import { collectCalls } from './calls.js';
import { collectDispatch } from './dispatch.js';
import { FastifyCollector } from './fastify.js';
import { collectHttpCalls } from './httpClients.js';
import { collectHeritage } from './heritage.js';
import { hashText } from './util.js';
import { collectRefs } from './refs.js';
import path from 'node:path';

export async function createContext(root: string): Promise<AnalysisContext> {
  const absRoot = path.resolve(root);
  const files = await listSourceFiles(absRoot);
  return { root: absRoot, project: createProject(files), model: emptyModel('nodejs'), nodeToId: new Map() };
}

/** Runs every collector over the whole project, replacing the context's model. */
export function runFull(ctx: AnalysisContext): ProjectModel {
  ctx.model = emptyModel('nodejs');
  ctx.nodeToId.clear();
  const sources = ctx.project.getSourceFiles().map((sf) => ({ sf, file: relPath(ctx.root, sf.getFilePath()) }));

  for (const { sf, file } of sources) {
    ctx.model.modules[file] = { file, language: 'nodejs', hash: hashText(sf.getFullText()) };
  }
  for (const { sf, file } of sources) collectSymbols(ctx, file, sf);
  for (const { sf, file } of sources) collectImports(ctx, file, sf);
  for (const { sf } of sources) collectHeritage(ctx, sf);

  const fastify = new FastifyCollector(ctx);
  for (const { sf, file } of sources) fastify.scanFile(file, sf); // also synthesizes inline handlers
  ctx.model.routes = fastify.finalize();

  collectCalls(ctx);
  collectDispatch(ctx);
  for (const { sf, file } of sources) collectHttpCalls(ctx, file, sf);
  for (const { sf, file } of sources) collectRefs(ctx, file, sf);
  return ctx.model;
}

export async function analyzeNode(root: string): Promise<ProjectModel> {
  return runFull(await createContext(root));
}

export const nodejsAdapter: LanguageAdapter = {
  id: 'nodejs',
  displayName: 'Node.js (JavaScript / TypeScript)',
  extensions: NODE_EXTENSIONS,
  async detect(root) {
    try {
      await readFile(path.join(root, 'package.json'));
      return true;
    } catch {
      return (await listSourceFiles(root)).length > 0;
    }
  },
  analyze: analyzeNode,
};
