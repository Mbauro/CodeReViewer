import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GraphEdge, LiveFile } from '../../../src/model/live';
import type { ProposalOp } from '../../../src/model/proposal';
import { Icon, type IconName } from '../components/icons';
import { CodeEditor, visibleLine } from '../components/CodeEditor';
import { splitPath, Tabs } from '../components/ui';
import { overlay, useDraft } from './draft';
import { ProposalPanel } from './panels';
import { AskDialog, type Ask } from './ProposalBar';

const SOURCE_FILE = /\.(tsx?|jsx?|mts|cts|mjs|cjs)$/;
const badPath = (p: string) => !SOURCE_FILE.test(p) || p.startsWith('/') || p.split('/').some((s) => !s || s === '..' || s === '.');
const BAD_PATH = 'A path relative to the project is needed, with a source extension (.ts, .js…)';

type Tool = 'select' | 'link' | 'function';
const TOOLS: Array<[Tool, IconName, string]> = [['select', 'select', 'Select'], ['link', 'link', 'Link'], ['function', 'function', 'Function']];
const NO_OPS: ProposalOp[] = [];

/**
 * Editing of the graph on screen, the same in Live and in Review: the draft of this session drawn over the code, and
 * the tools that add to it. `pending` is what the agent has been given and has not done yet: drawn in any case.
 */
export function useGraphEditor({ draftKey, files, edges, pending = NO_OPS }: { draftKey: string | undefined; files: LiveFile[]; edges: GraphEdge[]; pending?: ProposalOp[] }) {
  const [editing, setEditingState] = useState(false);
  const [tool, setTool] = useState<Tool>('select');
  /** First end of the link being drawn with the Link tool */
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  /** Why the last action was not possible */
  const [note, setNote] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [fileTab, setFileTab] = useState<'code' | 'structure'>('code');
  /** After Done: what was changed is on screen, ready to be sent */
  const [proposing, setProposing] = useState(false);
  /** Where the code on screen was when editing started */
  const startLine = useRef<number | undefined>(undefined);
  const drafting = useDraft(draftKey);
  const opsRef = useRef<ProposalOp[]>([]);
  opsRef.current = drafting.draft.ops;
  const { draft, add, remove } = drafting;

  const pickTool = useCallback((t: Tool) => { setTool(t); setLinkFrom(null); setNote(null); setFileTab(t === 'function' ? 'structure' : 'code'); }, []);
  const setEditing = useCallback((on: boolean) => {
    startLine.current = on ? visibleLine() : undefined;
    setEditingState(on);
    setProposing(!on);
    pickTool('select');
  }, [pickTool]);

  const ops = useMemo(() => (editing ? [...pending, ...draft.ops] : pending), [pending, editing, draft.ops]);
  const drawn = useMemo(() => overlay(files, edges, ops), [files, edges, ops]);
  /** Files that can be edited: not those the changes under review removed */
  const usable = useMemo(() => new Set(drawn.files.filter((f) => f.status !== 'removed' || drawn.marks[f.path]?.isNew).map((f) => f.path)), [drawn]);
  const refuse = useCallback((path: string) => {
    if (usable.has(path)) return false;
    setNote(`${splitPath(path).name} has been removed: it cannot be edited`);
    return true;
  }, [usable]);

  const connect = useCallback((from: string, to: string) => {
    setNote(null);
    if (from === to || refuse(from) || refuse(to)) return;
    if (edges.some((e) => e.from === from && e.to === to && e.status !== 'removed')) setNote(`${splitPath(from).name} already uses ${splitPath(to).name}`);
    else add({ kind: 'addEdge', from, to });
  }, [edges, add, refuse]);
  const askRename = useCallback((path: string) => {
    if (drawn.marks[path]?.isNew || refuse(path)) return; // a proposed file is renamed by proposing it again
    const current = draft.ops.find((o) => o.kind === 'renameFile' && o.path === path);
    setAsk({
      title: `Rename ${path}`, submit: 'Rename',
      fields: [{ key: 'to', label: 'New path', value: current?.kind === 'renameFile' ? current.to : path }],
      onSubmit: ({ to }) => {
        if (to === path) { if (current) remove(current.id); return; }
        if (badPath(to)) return BAD_PATH;
        if (usable.has(to)) return `“${to}” already exists`;
        add({ kind: 'renameFile', path, to });
      },
    });
  }, [drawn, draft.ops, add, remove, usable, refuse]);
  const askNewFile = useCallback((folder: string) => {
    setAsk({
      title: 'New file', submit: 'Add file',
      fields: [
        { key: 'path', label: 'Path', value: folder === '.' ? '' : `${folder}/`, placeholder: 'src/services/audit.ts' },
        { key: 'description', label: 'What it is for', multiline: true, optional: true },
      ],
      onSubmit: ({ path, description }) => {
        if (badPath(path)) return BAD_PATH;
        if (usable.has(path)) return `“${path}” already exists`;
        add({ kind: 'addFile', path, description: description || undefined });
      },
    });
  }, [add, usable]);

  /** A click on a file while editing; true when it was used to draw a link */
  const pick = (path: string): boolean => {
    setNote(null);
    if (tool !== 'link') return false;
    if (refuse(path)) return true;
    if (!linkFrom) setLinkFrom(path);
    else { connect(linkFrom, path); setLinkFrom(null); }
    return true;
  };

  const hint = note ?? (tool === 'link'
    ? (linkFrom ? `Now select the file that ${splitPath(linkFrom).name} must use` : 'Select the file that must use another one')
    : tool === 'function' ? 'Select the file that gets the new function' : 'Double-click a file to rename it, or drag from its right edge to the file it must use');

  /** Shown when there are changes to send and their list is not on screen */
  const changesButton = (onOpen?: () => void): ReactNode => !editing && !proposing && draft.ops.length > 0 && (
    <button type="button" className="btn outlined" onClick={() => { setProposing(true); onOpen?.(); }}>{draft.ops.length} {draft.ops.length === 1 ? 'change' : 'changes'} to send</button>
  );

  const button = (onToggle: (on: boolean) => void): ReactNode => (editing
    ? <button type="button" className="btn filled" onClick={() => onToggle(false)}>Done</button>
    : <button type="button" className="btn tonal" title="Change the code or the diagram, and have Claude Code write the code" onClick={() => onToggle(true)}><Icon name="edit" size={18} />Edit</button>);

  const toolbar = editing && (
    <div className="toolbar" role="group" aria-label="Tools">
      {TOOLS.map(([id, icon, label]) => (
        <button key={id} type="button" aria-pressed={tool === id} onClick={() => pickTool(id)}><Icon name={icon} />{label}</button>
      ))}
      <button type="button" onClick={() => askNewFile('.')}><Icon name="plus" />New file</button>
    </div>
  );

  /** The code of a file, to be changed by typing */
  const codeEditor = (path: string, rev: number): ReactNode => {
    if (!usable.has(path)) return <p className="lead">This file has been removed: it cannot be edited.</p>;
    if (drawn.marks[path]?.isNew) return <p className="lead">This file does not exist yet: Claude Code will write it.</p>;
    const find = () => opsRef.current.find((o) => o.kind === 'editFile' && o.path === path);
    return (
      <CodeEditor key={`${draftKey}:${path}`} path={path} version={rev} line={startLine.current}
        saved={() => { startLine.current = undefined; const op = find(); return op?.kind === 'editFile' ? op : undefined; }}
        onChange={(d) => { if (d) add({ kind: 'editFile', path, ...d }); else { const op = find(); if (op) remove(op.id); } }} />
    );
  };

  /** Everything that can be changed in one file: its code, or its name and its functions */
  const filePanel = (path: string, rev: number): ReactNode => (
    <>
      {usable.has(path) && !drawn.marks[path]?.isNew && <Tabs label="What to edit" value={fileTab} onChange={setFileTab} tabs={[{ id: 'code', label: 'Code' }, { id: 'structure', label: 'Structure' }]} />}
      <div className={`details-body${fileTab === 'code' && usable.has(path) && !drawn.marks[path]?.isNew ? ' flush' : ''}`}>{fileTab === 'code' && !drawn.marks[path]?.isNew ? codeEditor(path, rev) : structure(path, rev)}</div>
    </>
  );
  const structure = (path: string, rev: number): ReactNode => (usable.has(path)
    ? <ProposalPanel key={`${path}:${tool}`} addFirst={tool === 'function'} path={path} rev={rev} isNew={!!drawn.marks[path]?.isNew} ops={draft.ops} onAdd={add} onRemove={remove} onRenameFile={() => askRename(path)} />
    : <p className="lead">This file has been removed: it cannot be edited.</p>);

  return {
    editing, setEditing, drafting, drawn, ops, linkFrom, hint, pick, button, changesButton, toolbar, filePanel, codeEditor,
    proposing: proposing && !editing, setProposing,
    graph: { editing, marks: drawn.marks, proposedEdges: drawn.proposedEdges, onConnect: connect, onRename: askRename, onAddFile: askNewFile },
    dialog: ask && <AskDialog ask={ask} onClose={() => setAsk(null)} />,
  };
}
