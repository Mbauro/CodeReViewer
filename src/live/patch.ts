import { structuredPatch } from 'diff';

export interface TextPatch {
  patch: string;
  additions: number;
  deletions: number;
}

/**
 * Git-style unified diff between two versions of a file held in memory (null = the file does not exist),
 * readable by `parseUnifiedDiff` and diff2html. Returns null when the two are identical.
 */
export function unifiedPatch(file: string, before: string | null, after: string | null, context = 3): TextPatch | null {
  if (before === after) return null;
  const sp = structuredPatch(file, file, before ?? '', after ?? '', undefined, undefined, { context });
  let additions = 0;
  let deletions = 0;
  const out = [`diff --git a/${file} b/${file}`];
  if (before === null) out.push('new file mode 100644');
  if (after === null) out.push('deleted file mode 100644');
  out.push(`--- ${before === null ? '/dev/null' : `a/${file}`}`, `+++ ${after === null ? '/dev/null' : `b/${file}`}`);
  for (const h of sp.hunks) {
    // An empty side is addressed by the line before it, as git does (`-0,0` for a new file)
    const oldStart = h.oldLines === 0 ? h.oldStart - 1 : h.oldStart;
    const newStart = h.newLines === 0 ? h.newStart - 1 : h.newStart;
    out.push(`@@ -${oldStart},${h.oldLines} +${newStart},${h.newLines} @@`);
    for (const line of h.lines) {
      if (line.startsWith('+')) additions++;
      else if (line.startsWith('-')) deletions++;
      out.push(line);
    }
  }
  return { patch: out.join('\n') + '\n', additions, deletions };
}
