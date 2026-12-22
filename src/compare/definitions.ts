import type { Project } from 'ts-morph';
import { extractIndex, extractSnapshot, removeSnapshot } from '../git/snapshot.js';
import { findNavigation, MEMORY_ROOT, memoryProjectFromDir } from '../languages/nodejs/definition.js';
import type { CodeNavigation } from '../model/navigation.js';
import type { ReviewResult } from '../review.js';

type Side = 'base' | 'head';

/** One project per side of a comparison, built the first time a definition is asked for and dropped with the comparison. */
const projects = new WeakMap<ReviewResult, Partial<Record<Side, Promise<Project>>>>();

async function build(review: ReviewResult, side: Side): Promise<Project> {
  const { repo, baseSha, headSha, staged } = review.refs;
  const dir = side === 'head' && staged ? await extractIndex(repo, 'def') : await extractSnapshot(repo, side === 'base' ? baseSha : headSha, 'def');
  try {
    return await memoryProjectFromDir(dir);
  } finally {
    await removeSnapshot(dir);
  }
}

/** Where a click on a name leads, inside one side of a comparison. Paths are the ones the comparison shows (after renames). */
export async function reviewNavigation(review: ReviewResult, file: string, side: Side, line: number, column: number): Promise<CodeNavigation | null> {
  if (review.data.meta.language !== 'nodejs') return null;
  const cached = projects.get(review) ?? {};
  projects.set(review, cached);
  const pending = (cached[side] ??= build(review, side));
  pending.catch(() => { if (cached[side] === pending) delete cached[side]; }); // a failed build is retried next time
  const project = await pending;
  // The base side is the tree before renames; the comparison names files as they are called now
  const renamed = side === 'base' ? review.diffs.filter((d) => d.oldPath && d.newPath && d.oldPath !== d.newPath) : [];
  const actual = renamed.find((d) => d.newPath === file)?.oldPath ?? file;
  const found = findNavigation(project, MEMORY_ROOT, actual, line, column);
  return found && { ...found, targets: found.targets.map((t) => ({ ...t, path: renamed.find((d) => d.oldPath === t.path)?.newPath ?? t.path })) };
}
