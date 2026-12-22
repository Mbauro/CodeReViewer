import { useEffect, useState } from 'react';
import type { Diagram, DiagramElement, FunctionFlowView } from '../../../src/model/review';
import type { CodeSymbol } from '../../../src/model/types';
import type { ProposalOp } from '../../../src/model/proposal';
import { opLabel, type NewOp } from './draft';
import { api } from '../api';
import { MermaidView } from '../components/MermaidView';

/** The functions of a file as a graph: who calls them and what they call in other files. */
export function FileDiagram({ path, rev, onSelect }: { path: string; rev: number; onSelect: (el: DiagramElement) => void }) {
  const [view, setView] = useState<{ path: string; uml: Diagram } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    api.liveFile(path).then((v) => !cancelled && setView({ path, uml: v.uml })).catch((e: Error) => !cancelled && setError(e.message));
    return () => { cancelled = true; };
  }, [path, rev]);
  if (error) return <div className="error">{error}</div>;
  if (!view || view.path !== path) return <p className="muted">Loading…</p>;
  return (
    <div className="stack">
      <p className="muted">Who calls these functions, and what they call in other files. Click one to open its code. For the flow of a single function, right-click inside it in the Code tab.</p>
      <MermaidView diagram={view.uml} onSelect={onSelect} />
    </div>
  );
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
type NewKind = 'function' | 'method' | 'class';

/** Proposals about one file: rename it, rename its symbols, add methods, functions and classes with what they must do. */
export function ProposalPanel({ path, rev, isNew, ops, addFirst, onAdd, onRemove, onRenameFile }: {
  path: string; rev: number;
  /** The file is itself a proposal: it has no symbols yet */
  isNew: boolean;
  /** Operations in the draft */
  ops: ProposalOp[];
  /** Opened to add a function: start from its name */
  addFirst?: boolean;
  onAdd: (op: NewOp) => void; onRemove: (id: string) => void; onRenameFile: () => void;
}) {
  const [symbols, setSymbols] = useState<{ path: string; all: CodeSymbol[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; to: string } | null>(null);
  const [form, setForm] = useState({ kind: 'function' as NewKind, parent: '', name: '', signature: '', description: '' });
  const [formError, setFormError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    if (isNew) { setSymbols({ path, all: [] }); return; }
    api.liveFile(path).then((v) => !cancelled && setSymbols({ path, all: v.all ?? [] })).catch((e: Error) => !cancelled && setError(e.message));
    return () => { cancelled = true; };
  }, [path, rev, isNew]);
  useEffect(() => { setRenaming(null); setFormError(null); }, [path]);

  if (error) return <div className="error">{error}</div>;
  if (!symbols || symbols.path !== path) return <p className="muted">Loading…</p>;

  const mine = ops.filter((o) => (o.kind === 'addSymbol' && o.file === path) || (o.kind === 'renameSymbol' && o.symbolId.startsWith(`${path}#`)));
  const renames = new Map(mine.flatMap((o) => (o.kind === 'renameSymbol' ? [[o.symbolId, o] as const] : [])));
  const added = mine.filter((o): o is Extract<ProposalOp, { kind: 'addSymbol' }> => o.kind === 'addSymbol');
  const fileRename = ops.find((o) => o.kind === 'renameFile' && o.path === path);
  const listed = symbols.all.filter((s) => s.kind !== 'property' && s.kind !== 'constructor');
  const classes = [...new Set([...symbols.all.filter((s) => s.kind === 'class').map((s) => s.name), ...added.filter((o) => o.symbolKind === 'class').map((o) => o.name)])];
  const parent = form.kind === 'method' ? (classes.includes(form.parent) ? form.parent : classes[0] ?? '') : '';

  const commitRename = () => {
    if (!renaming) return;
    const to = renaming.to.trim();
    const sym = symbols.all.find((s) => s.id === renaming.id);
    if (!to || to === sym?.name) { setRenaming(null); return; }
    if (!IDENT.test(to)) return;
    onAdd({ kind: 'renameSymbol', symbolId: renaming.id, to });
    setRenaming(null);
  };
  const addSymbol = () => {
    const name = form.name.trim();
    const description = form.description.trim();
    if (!IDENT.test(name)) return setFormError('The name is not valid');
    if (form.kind === 'method' && !parent) return setFormError('There is no class in this file: add one before the method');
    if (!description) return setFormError('Describe what it must do');
    if (symbols.all.some((s) => s.name === name && (s.parent?.split('#').pop() ?? '') === parent)) return setFormError(`“${name}” already exists`);
    onAdd({ kind: 'addSymbol', file: path, symbolKind: form.kind, parent: parent || undefined, name, signature: form.signature.trim() || undefined, description });
    setForm({ ...form, name: '', signature: '', description: '' });
    setFormError(null);
  };

  return (
    <div className="proposal-panel stack">
      {isNew ? <p className="muted">This file will exist once Claude Code creates it. Describe here what it must contain.</p> : <div><button type="button" className="btn outlined" onClick={onRenameFile}>Rename file…</button></div>}
      {fileRename?.kind === 'renameFile' && (
        <p><span className="badge proposed">rename</span> <span className="mono">→ {fileRename.to}</span> <button className="x" title="Remove this proposal" onClick={() => onRemove(fileRename.id)}>×</button></p>
      )}

      <section>
      <h3>Add a function</h3>
      <ul className="ops">
        {added.map((o) => (
          <li key={o.id}>
            <button className="x" title="Remove this proposal" onClick={() => onRemove(o.id)}>×</button>
            <span className="mono">{o.signature ?? opLabel(o).replace(` in ${o.file}`, '')}</span>
            <div className="muted">{o.description}</div>
          </li>
        ))}
      </ul>
      <form className="add-symbol" onSubmit={(e) => { e.preventDefault(); addSymbol(); }}>
        <div className="row">
          <select aria-label="Kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as NewKind })}>
            <option value="function">Function</option>
            <option value="method">Method</option>
            <option value="class">Class</option>
          </select>
          {form.kind === 'method' && (
            <select value={parent} onChange={(e) => setForm({ ...form, parent: e.target.value })} title="Class it belongs to">
              {classes.length === 0 && <option value="">(no class)</option>}
              {classes.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          )}
          <input className="mono" autoFocus={addFirst} value={form.name} placeholder="name" aria-label="Name" spellCheck={false} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        {form.kind !== 'class' && <input className="mono" value={form.signature} placeholder="signature (optional)" aria-label="Signature" title="For example sendEmail(to: string): Promise<void>" spellCheck={false} onChange={(e) => setForm({ ...form, signature: e.target.value })} />}
        <textarea rows={3} value={form.description} placeholder="What it must do" aria-label="What it must do" onChange={(e) => setForm({ ...form, description: e.target.value })} />
        {formError && <div className="error">{formError}</div>}
        <div className="row"><span className="spacer" /><button type="submit" className="btn tonal">Add to the plan</button></div>
      </form>
      </section>
      {!isNew && (
        <section>
          <h3>Rename a function</h3>
          {listed.length === 0 && <p className="muted">No symbol in this file.</p>}
          <table>
            <tbody>
              {listed.map((s) => {
                const op = renames.get(s.id);
                return (
                  <tr key={s.id}>
                    <td className="muted small">{s.kind}</td>
                    <td className="mono">
                      {s.parent ? `${s.parent.split('#').pop()}.` : ''}{s.name}
                      {op && <span className="grename"> → {op.to}</span>}
                    </td>
                    <td className="actions">
                      {renaming?.id === s.id ? (
                        <input className="mono" autoFocus value={renaming.to} spellCheck={false}
                          onChange={(e) => setRenaming({ id: s.id, to: e.target.value })} onBlur={commitRename}
                          onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRenaming(null); }} />
                      ) : op ? <button className="x" title="Remove the rename" onClick={() => onRemove(op.id)}>×</button>
                        : <button type="button" className="btn text" onClick={() => setRenaming({ id: s.id, to: s.name })}>Rename</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

export interface FlowOrigin {
  path: string;
  line: number;
  side: 'base' | 'head';
  /** Changes with every request, so asking again for the same line starts over */
  n: number;
}

const MAX_DEPTH = 6;

/** Sequence of the calls made from the function chosen in the code, with deeper calls opened on request. */
export function FunctionFlowPanel({ origin, rev, onSelect }: { origin: FlowOrigin; rev: number; onSelect: (el: DiagramElement) => void }) {
  const [view, setView] = useState<{ n: number; flow: FunctionFlowView } | null>(null);
  const [depth, setDepth] = useState(2);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setDepth(2); setExpanded([]); setView(null); }, [origin.n]);
  const known = view?.n === origin.n ? view.flow.symbol.id : null;
  useEffect(() => {
    let cancelled = false;
    setError(null);
    // Once found, the function is followed by its id: its line moves as the code is written
    api.functionFlow(known ? { id: known } : { path: origin.path, line: origin.line }, origin.side, depth, expanded)
      .then((flow) => !cancelled && setView({ n: origin.n, flow }))
      .catch(() => !cancelled && setError(known ? 'The function no longer exists.' : 'No function or method at this point of the code.'));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [origin.n, rev, depth, expanded]);
  if (error) return <p className="muted">{error}</p>;
  if (!view || view.n !== origin.n) return <p className="muted">Loading…</p>;
  const { flow } = view;
  const select = (el: DiagramElement) => {
    if (!el.toggle) return onSelect(el);
    const id = el.toggle.id;
    setExpanded((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  };
  return (
    <div className="stack">
      <div className="row">
        <h3 className="mono">{flow.symbol.name}</h3>
        <span className="mono muted">{flow.symbol.file}:{flow.symbol.line}</span>
      </div>
      <div className="row flow-controls">
        <span title="How many levels of calls to follow from the function">Depth</span>
        <button type="button" aria-label="Fewer levels" disabled={depth <= 1} onClick={() => setDepth(depth - 1)}>−</button>
        <strong>{depth}</strong>
        <button type="button" aria-label="More levels" disabled={depth >= MAX_DEPTH} onClick={() => setDepth(depth + 1)}>+</button>
        {expanded.length > 0 && <button onClick={() => setExpanded([])}>Collapse all</button>}
        {origin.side === 'base' && <span className="muted">base version</span>}
      </div>
      {flow.calls === 0
        ? <p className="muted">This function calls no other code of the project.</p>
        : <p className="muted small">Only calls to code of the project. ▸ marks a function with more calls inside: click to open them. The other arrows lead to the code. A box encloses the calls made only under a condition, in a loop or on error.{flow.omitted > 0 ? ` Diagram full: ${flow.omitted} calls not shown.` : ''}</p>}
      <MermaidView diagram={flow.diagram} onSelect={select} />
    </div>
  );
}
