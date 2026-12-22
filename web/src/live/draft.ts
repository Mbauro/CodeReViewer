import { useCallback, useEffect, useState } from 'react';
import type { GraphEdge, LiveFile } from '../../../src/model/live';
import type { ProposalOp } from '../../../src/model/proposal';

export interface Draft {
  ops: ProposalOp[];
  note: string;
}

/** An operation as the UI creates it: the id is added by the draft. */
export type NewOp = ProposalOp extends infer O ? (O extends ProposalOp ? Omit<O, 'id'> : never) : never;

const EMPTY: Draft = { ops: [], note: '' };
const key = (root: string) => `codereviewer.live.draft:${root}`;

function load(root: string): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(key(root)) ?? 'null') as Draft | null;
    return d && Array.isArray(d.ops) ? { ops: d.ops, note: typeof d.note === 'string' ? d.note : '' } : EMPTY;
  } catch {
    return EMPTY;
  }
}

/** Adds an operation; one that says the same thing again (same file renamed, same link) replaces the earlier one. */
export function withOp(ops: ProposalOp[], op: ProposalOp): ProposalOp[] {
  const same = (o: ProposalOp) =>
    (op.kind === 'renameFile' && o.kind === 'renameFile' && o.path === op.path)
    || (op.kind === 'renameSymbol' && o.kind === 'renameSymbol' && o.symbolId === op.symbolId)
    || (op.kind === 'addFile' && o.kind === 'addFile' && o.path === op.path)
    || (op.kind === 'addEdge' && o.kind === 'addEdge' && o.from === op.from && o.to === op.to)
    || (op.kind === 'addSymbol' && o.kind === 'addSymbol' && o.file === op.file && o.name === op.name && o.parent === op.parent);
  return [...ops.filter((o) => !same(o)), op];
}

/** Removes an operation and, with a proposed file, everything that was attached to it. */
export function withoutOp(ops: ProposalOp[], id: string): ProposalOp[] {
  const gone = ops.find((o) => o.id === id);
  const rest = ops.filter((o) => o.id !== id);
  if (gone?.kind !== 'addFile') return rest;
  return rest.filter((o) => !((o.kind === 'addEdge' && (o.from === gone.path || o.to === gone.path)) || (o.kind === 'addSymbol' && o.file === gone.path)));
}

/** The changes being drawn, kept across reloads (localStorage of the local UI only) until confirmed or discarded. */
export function useDraft(root: string | undefined) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  useEffect(() => { if (root) setDraft(load(root)); }, [root]);
  const update = useCallback((fn: (d: Draft) => Draft) => {
    setDraft((d) => {
      const next = fn(d);
      if (root) {
        if (next.ops.length || next.note) localStorage.setItem(key(root), JSON.stringify(next));
        else localStorage.removeItem(key(root));
      }
      return next;
    });
  }, [root]);
  return {
    draft,
    add: useCallback((op: NewOp) => update((d) => ({ ...d, ops: withOp(d.ops, { ...op, id: crypto.randomUUID() } as ProposalOp) })), [update]),
    remove: useCallback((id: string) => update((d) => ({ ...d, ops: withoutOp(d.ops, id) })), [update]),
    setNote: useCallback((note: string) => update((d) => ({ ...d, note })), [update]),
    restore: useCallback((ops: ProposalOp[]) => update((d) => ({ ...d, ops: ops.reduce(withOp, d.ops) })), [update]),
    clear: useCallback(() => update(() => EMPTY), [update]),
  };
}

export function opLabel(op: ProposalOp): string {
  const tail = (id: string) => id.slice(id.indexOf('#') + 1);
  switch (op.kind) {
    case 'renameFile': return `Rename file ${op.path} → ${op.to}`;
    case 'renameSymbol': return `Rename ${tail(op.symbolId)} → ${op.to} (${op.symbolId.slice(0, op.symbolId.indexOf('#'))})`;
    case 'addFile': return `New file ${op.path}`;
    case 'addSymbol': return `${op.symbolKind === 'class' ? 'New class' : op.symbolKind === 'method' ? 'New method' : 'New function'} ${op.parent ? `${op.parent}.` : ''}${op.name} in ${op.file}`;
    case 'addEdge': return `Link ${op.from} → ${op.to}`;
  }
}

/** An operation as the plan lists it: what to do, then the detail. */
export function opText(op: ProposalOp): { title: string; detail?: string } {
  const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  const file = (id: string) => id.slice(0, id.indexOf('#'));
  switch (op.kind) {
    case 'renameFile': return { title: `Rename ${name(op.path)} to ${name(op.to)}`, detail: `${op.path} → ${op.to}` };
    case 'renameSymbol': return { title: `Rename ${op.symbolId.slice(op.symbolId.indexOf('#') + 1)} to ${op.to}`, detail: file(op.symbolId) };
    case 'addFile': return { title: `Create ${name(op.path)}`, detail: op.description ?? op.path };
    case 'addSymbol': return { title: `Add ${op.parent ? `${op.parent}.` : ''}${op.name}${op.symbolKind === 'class' ? '' : '()'} to ${name(op.file)}`, detail: op.description };
    case 'addEdge': return { title: `Make ${name(op.from)} use ${name(op.to)}`, detail: op.note };
  }
}

/** What a file node shows about the proposals that concern it. */
export interface FileMark {
  /** The file does not exist yet */
  isNew?: boolean;
  renameTo?: string;
  /** Symbols proposed (added or renamed) in it */
  symbols: number;
}

export interface Overlay {
  /** Real files plus one for each proposed file that does not exist yet */
  files: LiveFile[];
  edges: GraphEdge[];
  marks: Record<string, FileMark>;
  /** Ids of the edges that are proposed and not in the code */
  proposedEdges: Set<string>;
}

/** Draws proposed operations over the real graph: ghost files, ghost links and marks on the files they concern. */
export function overlay(files: LiveFile[], edges: GraphEdge[], ops: ProposalOp[]): Overlay {
  const marks: Record<string, FileMark> = {};
  const mark = (path: string) => (marks[path] ??= { symbols: 0 });
  const have = new Set(files.map((f) => f.path));
  const edgeIds = new Set(edges.map((e) => e.id));
  const ghosts: LiveFile[] = [];
  const links: GraphEdge[] = [];
  const proposedEdges = new Set<string>();
  for (const op of ops) {
    if (op.kind === 'addFile') {
      if (have.has(op.path)) continue;
      have.add(op.path);
      mark(op.path).isNew = true;
      const slash = op.path.lastIndexOf('/');
      ghosts.push({ path: op.path, folder: slash < 0 ? '.' : op.path.slice(0, slash), status: 'unchanged', additions: 0, deletions: 0, symbols: [] });
    } else if (op.kind === 'renameFile') mark(op.path).renameTo = op.to;
    else if (op.kind === 'addSymbol') mark(op.file).symbols++;
    else if (op.kind === 'renameSymbol') mark(op.symbolId.slice(0, op.symbolId.indexOf('#'))).symbols++;
  }
  for (const op of ops) {
    if (op.kind !== 'addEdge' || !have.has(op.from) || !have.has(op.to)) continue;
    const id = `${op.from}->${op.to}`;
    if (edgeIds.has(id)) continue;
    proposedEdges.add(id);
    links.push({ id, from: op.from, to: op.to, kinds: [], status: 'unchanged' });
  }
  return { files: ghosts.length ? [...files, ...ghosts] : files, edges: links.length ? [...edges, ...links] : edges, marks, proposedEdges };
}

/** Every file an operation is about. */
export function opFiles(op: ProposalOp): string[] {
  switch (op.kind) {
    case 'renameFile': case 'addFile': return [op.path];
    case 'renameSymbol': return [op.symbolId.slice(0, op.symbolId.indexOf('#'))];
    case 'addSymbol': return [op.file];
    case 'addEdge': return [op.from, op.to];
  }
}
