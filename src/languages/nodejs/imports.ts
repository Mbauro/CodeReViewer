import path from 'node:path';
import { ts, type SourceFile } from 'ts-morph';
import type { AnalysisContext } from './context.js';
import { relPath } from './context.js';

export function collectImports(ctx: AnalysisContext, file: string, sf: SourceFile) {
  const options = ctx.project.getCompilerOptions();
  const host = ctx.project.getModuleResolutionHost();
  const seen = new Set<string>();
  // Includes static imports, re-exports, dynamic import() and, in JS files, require().
  for (const lit of sf.getImportStringLiterals()) {
    const spec = lit.getLiteralValue();
    if (!spec.startsWith('.') && !spec.startsWith('/') && !options.paths) continue;
    const res = ts.resolveModuleName(spec, sf.getFilePath(), options, host).resolvedModule;
    if (!res || res.isExternalLibraryImport) continue;
    const target = path.resolve(res.resolvedFileName);
    if (!target.startsWith(ctx.root + path.sep)) continue;
    const to = relPath(ctx.root, target);
    if (to === file || seen.has(to) || !ctx.model.modules[to]) continue;
    seen.add(to);
    ctx.model.edges.push({ kind: 'import', from: file, to, line: lit.getStartLineNumber() });
  }
}
