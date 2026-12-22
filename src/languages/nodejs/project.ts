import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { Project, ts } from 'ts-morph';

export const NODE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
export const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.git', '.next', '.nuxt', 'out', '.turbo', '.cache', 'vendor']);
const MAX_FILE_BYTES = 1024 * 1024;

/** Is this a file the analyzer reads? Shared by the tree walk and the live watcher. */
export function isSourcePath(file: string, size = 0): boolean {
  const name = path.basename(file);
  if (!NODE_EXTENSIONS.includes(path.extname(name))) return false;
  if (name.endsWith('.d.ts') || /\.min\.(c|m)?js$/.test(name)) return false;
  return size <= MAX_FILE_BYTES;
}

export async function listSourceFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name)) await walk(abs);
      } else if (e.isFile()) {
        if (isSourcePath(abs) && isSourcePath(abs, (await stat(abs)).size)) out.push(abs);
      }
    }
  }
  await walk(root);
  return out.sort();
}

export const COMPILER_OPTIONS = {
  allowJs: true,
  checkJs: false,
  noEmit: true,
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  esModuleInterop: true,
  allowArbitraryExtensions: true,
  resolveJsonModule: false,
  types: [],
  skipLibCheck: true,
};

export function createProject(files: string[]): Project {
  const project = new Project({
    compilerOptions: COMPILER_OPTIONS,
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
  });
  for (const f of files) project.addSourceFileAtPath(f);
  return project;
}
