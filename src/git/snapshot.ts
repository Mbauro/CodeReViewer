import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execa } from 'execa';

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

export async function removeSnapshot(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
