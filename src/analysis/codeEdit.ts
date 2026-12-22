import { emptyModel, type ProjectModel } from '../model/types.js';
import type { LineRange } from '../model/types.js';
import { changedLines, parseUnifiedDiff } from '../git/diff.js';
import type { CodeEditSummary } from '../model/proposal.js';
import { memoryProject, MEMORY_ROOT } from '../languages/nodejs/definition.js';
import { collectSymbols } from '../languages/nodejs/symbols.js';
import { unifiedPatch } from '../live/patch.js';
import { compareSymbols } from './compare.js';

/** The declarations of one file, read on its own. */
function symbolsOf(file: string, text: string): ProjectModel {
  const project = memoryProject([[file, text]]);
  const model = emptyModel('nodejs');
  collectSymbols({ root: MEMORY_ROOT, project, model, nodeToId: new Map() }, file, project.getSourceFiles()[0]);
  return model;
}

/** What a hand-made edit of a file changes: the lines, and the functions and types they belong to. */
export function describeCodeEdit(file: string, before: string, after: string): CodeEditSummary {
  const patch = unifiedPatch(file, before, after) ?? { patch: '', additions: 0, deletions: 0 };
  const all = compareSymbols(symbolsOf(file, before), symbolsOf(file, after));
  // Comments and spacing do not count as a change of a function for the analysis, but here they are part of the edit
  const [diff] = parseUnifiedDiff(patch.patch);
  const lines = diff && changedLines(diff);
  const touched = (range: LineRange | undefined, set: Set<number> | undefined) => !!range && [...(set ?? [])].some((n) => n >= range.start && n <= range.end);
  const changed = all.flatMap((s) => {
    if (s.status !== 'unchanged') return [{ ...s, status: s.status }];
    const callable = s.head!.kind === 'function' || s.head!.kind === 'method';
    return callable && (touched(s.base?.range, lines?.old) || touched(s.head?.range, lines?.new)) ? [{ ...s, status: 'modified' as const }] : [];
  });
  // A class is worth naming on its own only when the change is not in one of its members
  const owners = new Set(changed.map((s) => (s.head ?? s.base)!.parent));
  const symbols = changed.filter((s) => !(s.status === 'modified' && owners.has(s.id))).flatMap((s) => {
    const sym = (s.head ?? s.base)!;
    return [{ name: `${s.id.slice(s.id.indexOf('#') + 1)}${sym.kind === 'function' || sym.kind === 'method' ? '()' : ''}`, status: s.status }];
  });
  return { ...patch, symbols };
}

const count = (text: string) => {
  const out = new Map<string, number>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line) out.set(line, (out.get(line) ?? 0) + 1);
  }
  return out;
};

/** Is the edit in the code by now? The rest of the file may differ, so only the lines it adds and removes count. */
export function editApplied(before: string, after: string, now: string): boolean {
  const [b, a, n] = [count(before), count(after), count(now)];
  for (const line of new Set([...b.keys(), ...a.keys()])) {
    const [was, wanted, is] = [b.get(line) ?? 0, a.get(line) ?? 0, n.get(line) ?? 0];
    if (wanted > was ? is < wanted : wanted < was ? is > wanted : false) return false;
  }
  // Only blank lines, spaces or the order of the lines change: nothing less than the same text will do
  if ([...new Set([...b.keys(), ...a.keys()])].every((l) => b.get(l) === a.get(l))) return now === after;
  return true;
}
