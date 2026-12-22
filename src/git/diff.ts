import { git } from './exec.js';
import type { ChangeStatus, LineRange } from '../model/types.js';

export interface Hunk {
  oldRange: LineRange | null;
  newRange: LineRange | null;
  header: string;
}

export interface FileDiff {
  /** Path in head (or base path when removed) */
  path: string;
  oldPath: string | null;
  newPath: string | null;
  status: Exclude<ChangeStatus, 'unchanged'> | 'renamed';
  additions: number;
  deletions: number;
  hunks: Hunk[];
  /** Unified diff text for this file only (fed to diff2html) */
  patch: string;
  binary: boolean;
}

function range(start: number, count: number): LineRange | null {
  if (count === 0) return null;
  return { start, end: start + count - 1 };
}

export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  const chunks = text.split(/^(?=diff --git )/m).filter((c) => c.startsWith('diff --git '));
  for (const chunk of chunks) {
    const lines = chunk.split('\n');
    const header = lines[0].match(/^diff --git a\/(.+) b\/(.+)$/);
    let oldPath: string | null = header ? header[1] : null;
    let newPath: string | null = header ? header[2] : null;
    let status: FileDiff['status'] = 'modified';
    let binary = false;
    const hunks: Hunk[] = [];
    let additions = 0;
    let deletions = 0;
    let inHunk = false;
    for (const line of lines.slice(1)) {
      if (!inHunk) {
        if (line.startsWith('new file mode')) status = 'added';
        else if (line.startsWith('deleted file mode')) status = 'removed';
        else if (line.startsWith('rename from ')) { oldPath = line.slice(12); status = 'renamed'; }
        else if (line.startsWith('rename to ')) newPath = line.slice(10);
        else if (line.startsWith('Binary files')) binary = true;
        else if (line.startsWith('--- ')) { if (line === '--- /dev/null') oldPath = null; }
        else if (line.startsWith('+++ ')) { if (line === '+++ /dev/null') newPath = null; }
      }
      const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (h) {
        inHunk = true;
        hunks.push({
          oldRange: range(Number(h[1]), h[2] === undefined ? 1 : Number(h[2])),
          newRange: range(Number(h[3]), h[4] === undefined ? 1 : Number(h[4])),
          header: h[5].trim(),
        });
        continue;
      }
      if (inHunk) {
        if (line.startsWith('+')) additions++;
        else if (line.startsWith('-')) deletions++;
      }
    }
    if (status === 'added') oldPath = null;
    if (status === 'removed') newPath = null;
    files.push({
      path: (newPath ?? oldPath)!,
      oldPath,
      newPath,
      status,
      additions,
      deletions,
      hunks,
      patch: chunk.endsWith('\n') ? chunk : chunk + '\n',
      binary,
    });
  }
  return files;
}

/** `git diff` arguments for base -> head, where head is a commit or (staged) the index. */
export function diffTarget(baseSha: string, headSha: string, staged = false): string[] {
  return staged ? ['--cached', baseSha] : [baseSha, headSha];
}

export async function diffRefs(repo: string, baseSha: string, headSha: string, staged = false): Promise<FileDiff[]> {
  const text = await git(repo, ['diff', '-M', '--no-color', '--no-ext-diff', '--unified=3', ...diffTarget(baseSha, headSha, staged)]);
  return parseUnifiedDiff(text);
}

/** Which lines changed in each side, for mapping hunks onto symbols. */
export function changedLines(fd: FileDiff): { old: Set<number>; new: Set<number> } {
  const old = new Set<number>();
  const neu = new Set<number>();
  const lines = fd.patch.split('\n');
  let o = 0;
  let n = 0;
  let inHunk = false;
  for (const line of lines) {
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { o = Number(h[1]); n = Number(h[2]); inHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith('+')) { neu.add(n); n++; }
    else if (line.startsWith('-')) { old.add(o); o++; }
    else if (line.startsWith(' ')) { o++; n++; }
  }
  return { old, new: neu };
}
