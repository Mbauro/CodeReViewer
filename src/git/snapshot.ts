import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { git } from './exec.js';

/**
 * Extract a commit into a temporary directory with `git archive`.
 * Does not touch the user's working tree, index or worktree list.
 */
export async function extractSnapshot(repo: string, sha: string, label: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `codereviewer-${label}-`));
  const archive = execa('git', ['archive', '--format=tar', sha], { cwd: repo, encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 * 1024 });
  const tar = execa('tar', ['-x', '-C', dir]);
  archive.stdout!.pipe(tar.stdin!);
  await Promise.all([archive, tar]);
  return dir;
}

/**
 * Copy the staging area (index) into a temporary directory: the tree the next commit would contain.
 * Only reads the index; nothing is written to the repository.
 */
export async function extractIndex(repo: string, label: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), `codereviewer-${label}-`));
  await execa('git', ['checkout-index', '--all', '--force', `--prefix=${dir}${path.sep}`], { cwd: repo });
  return dir;
}

/**
 * The working tree as a git tree: tracked files as they are on disk, plus the new files `include` accepts among those
 * git does not ignore. Built in a copy of the index, so the staging area is not touched; the only trace in the
 * repository are unreferenced objects, which `git gc` removes.
 */
export async function workingTree(repo: string, include: (file: string) => boolean): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'codereviewer-index-'));
  const index = path.join(dir, 'index');
  const run = async (args: string[], input?: string) =>
    (await execa('git', args, { cwd: repo, input, env: { GIT_INDEX_FILE: index }, maxBuffer: 512 * 1024 * 1024 })).stdout;
  try {
    await copyFile(path.resolve(repo, (await git(repo, ['rev-parse', '--git-path', 'index'])).trim()), index);
    await run(['add', '--update', '--', '.']);
    const added = (await run(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter((f) => f && include(f));
    if (added.length) await run(['update-index', '--add', '-z', '--stdin'], added.map((f) => `${f}\0`).join(''));
    return (await run(['write-tree'])).trim();
  } finally {
    await removeSnapshot(dir);
  }
}

export async function removeSnapshot(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
