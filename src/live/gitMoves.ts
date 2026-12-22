import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { git } from '../git/exec.js';

/** Files that git itself rewrote in the working tree (checkout, pull, merge, rebase, reset...), not an editor or agent. */
export interface GitMove {
  /** Reflog subject of the latest such operation, e.g. `checkout: moving from main to feature` */
  label: string;
  /** Paths (relative to the watched directory) that differ between the commits git moved across */
  files: Set<string>;
}

const lines = (s: string) => s.split('\n').filter(Boolean);

export async function gitHead(root: string): Promise<string | null> {
  try {
    return (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).trim() || null;
  } catch {
    return null; // not a git repository, or no commits yet
  }
}

/**
 * What git changed in the tree since HEAD was `lastHead`. A commit moves HEAD without touching files, so commits are
 * skipped: work an agent committed stays visible as its own.
 */
export async function gitMoveSince(root: string, lastHead: string, head: string): Promise<GitMove | null> {
  const reflog = lines(await git(root, ['reflog', '-n', '100', '--format=%H%x09%gs'])).map((l) => {
    const tab = l.indexOf('\t');
    return { hash: l.slice(0, tab), subject: l.slice(tab + 1) };
  });
  let label: string | null = null;
  const files = new Set<string>();
  const addDiff = async (from: string, to: string) => {
    for (const f of lines(await git(root, ['diff', '--name-only', '--relative', '--no-renames', from, to]))) files.add(f);
  };
  let reached = false;
  for (let i = 0; i < reflog.length; i++) {
    if (reflog[i].hash === lastHead) { reached = true; break; }
    const prev = reflog[i + 1]?.hash;
    if (!prev || /^commit\b/.test(reflog[i].subject)) continue;
    label ??= reflog[i].subject;
    await addDiff(prev, reflog[i].hash);
  }
  if (!reached) {
    // The reflog does not lead back to where we were (pruned, or another worktree): compare the two commits directly
    files.clear();
    label ??= 'git';
    await addDiff(lastHead, head);
  }
  return label ? { label, files } : null;
}

/** Tracked files (relative to the watched directory) whose content differs from HEAD. */
export async function dirtyFiles(root: string): Promise<Set<string>> {
  return new Set(lines(await git(root, ['diff', '--name-only', '--relative', '--no-renames', 'HEAD'])));
}

/** Calls back when HEAD moves (the working tree watcher does not look inside `.git`). */
export async function watchGitHead(root: string, onMove: () => void): Promise<() => void> {
  let watcher: FSWatcher | null = null;
  try {
    const log = path.resolve(root, (await git(root, ['rev-parse', '--git-path', 'logs/HEAD'])).trim());
    watcher = watch(path.dirname(log), (_event, name) => { if (!name || name === path.basename(log)) onMove(); });
    watcher.on('error', () => {});
  } catch { /* not a git repository: nothing to watch */ }
  return () => watcher?.close();
}
