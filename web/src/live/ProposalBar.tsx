import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentRun, CodeEditSummary, ProposalOp, RunLine } from '../../../src/model/proposal';
import { api } from '../api';
import { Icon, type IconName } from '../components/icons';
import { IconButton } from '../components/ui';
import { opText, type Draft } from './draft';

export interface AskField {
  key: string;
  label: string;
  value?: string;
  placeholder?: string;
  multiline?: boolean;
  optional?: boolean;
}

/** A small form asked over the graph (new file, rename). `onSubmit` returns a message to refuse the values. */
export interface Ask {
  title: string;
  fields: AskField[];
  submit: string;
  onSubmit: (values: Record<string, string>) => string | void;
}

export function AskDialog({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(ask.fields.map((f) => [f.key, f.value ?? ''])));
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const clean = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]));
    const missing = ask.fields.find((f) => !f.optional && !clean[f.key]);
    const problem = missing ? `${missing.label}: missing value` : ask.onSubmit(clean);
    if (problem) setError(problem); else onClose();
  };
  return (
    <div className="modal-back" onClick={onClose}>
      <form className="modal ask" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); submit(); }} onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <div className="modal-head row"><h3>{ask.title}</h3></div>
        <div className="ask-body">
          {ask.fields.map((f, i) => (
            <label key={f.key}>
              <span>{f.label}{f.optional && <span className="muted"> (optional)</span>}</span>
              {f.multiline
                ? <textarea rows={3} autoFocus={i === 0} value={values[f.key]} placeholder={f.placeholder} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                : <input className="mono" autoFocus={i === 0} value={values[f.key]} placeholder={f.placeholder} spellCheck={false} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />}
            </label>
          ))}
          {error && <div className="error">{error}</div>}
          <div className="row ask-actions">
            <button type="button" className="btn text" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn filled">{ask.submit}</button>
          </div>
        </div>
      </form>
    </div>
  );
}

const RUN_LABEL: Record<AgentRun['status'], string> = {
  running: 'Claude Code is working', done: 'Claude Code has finished', failed: 'The run failed', stopped: 'The run was stopped',
};
const OP_ICON: Record<ProposalOp['kind'], IconName> = { addFile: 'plus', editFile: 'edit', addEdge: 'link', addSymbol: 'function', renameFile: 'rename', renameSymbol: 'rename' };

function RunLog({ lines }: { lines: RunLine[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [lines.length]);
  if (!lines.length) return null;
  return (
    <div className="run-output" ref={ref}>
      {lines.map((l, i) => (l.kind === 'tool' ? <div key={i} className="mono run-tool">{l.text}</div> : <div key={i} className="run-text">{l.text}</div>))}
    </div>
  );
}

const VERB = { modified: 'changes', added: 'adds', removed: 'removes' } as const;
const MAX_NAMES = 4;

/** What was recognized in the code typed in a file, with the lines on request. */
function CodeEditDetail({ op }: { op: Extract<ProposalOp, { kind: 'editFile' }> }) {
  const [found, setFound] = useState<CodeEditSummary | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api.describeEdit(op.path, op.original, op.content).then((s) => { if (!cancelled) setFound(s); }, () => {});
    return () => { cancelled = true; };
  }, [op.path, op.original, op.content]);
  if (!found) return <span className="sub">{op.path}</span>;
  const parts = (Object.keys(VERB) as Array<keyof typeof VERB>).flatMap((status) => {
    const names = found.symbols.filter((s) => s.status === status).map((s) => s.name);
    return names.length ? [`${VERB[status]} ${names.slice(0, MAX_NAMES).join(', ')}${names.length > MAX_NAMES ? ` and ${names.length - MAX_NAMES} more` : ''}`] : [];
  });
  const text = parts.join('; ');
  return (
    <>
      <span className="sub">{text ? `${text[0].toUpperCase()}${text.slice(1)}` : op.path}</span>
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Show'} the lines (+{found.additions} −{found.deletions})</button>
      {open && (
        <pre className="op-patch mono">
          {found.patch.trimEnd().split('\n').slice(3).map((l, i) => <span key={i} className={l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : l[0] === '@' ? 'at' : ''}>{l[0] === '@' ? '…' : l || ' '}</span>)}
        </pre>
      )}
    </>
  );
}

function OpList({ ops, done, onRemove }: { ops: ProposalOp[]; done?: string[]; onRemove?: (id: string) => void }) {
  return (
    <ul className="ops">
      {ops.map((o) => {
        const { title, detail } = opText(o);
        const ok = done?.includes(o.id);
        return (
          <li key={o.id}>
            <span className={`op-icon${ok ? ' done' : ''}`}><Icon name={ok ? 'check' : OP_ICON[o.kind]} size={18} /></span>
            <span className="grow"><span className="op-title">{title}</span>{o.kind === 'editFile' ? <CodeEditDetail op={o} /> : detail && <span className="sub">{detail}</span>}</span>
            {onRemove && <IconButton icon="close" label={`Remove: ${title}`} onClick={() => onRemove(o.id)} />}
          </li>
        );
      })}
    </ul>
  );
}

/** The agent working on what was sent, or how it ended. */
export function RunCard({ run, log, onDismiss, onRestore, progress = true, children }: { run: AgentRun; log: RunLine[]; /** Whether what is done is known while the agent works, and not only at the end */ progress?: boolean; onDismiss: () => void; onRestore: (ops: ProposalOp[]) => void; children?: ReactNode }) {
  const [error, setError] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const running = run.status === 'running';
  const missing = run.ops.filter((o) => !run.done.includes(o.id));
  const stop = () => { setError(null); api.stopRun().catch((e: Error) => setError(e.message)); };
  return (
    <section className={`run ${run.status}`} aria-label="Claude Code run">
      <div className="run-head">
        <span className="grow"><strong>{RUN_LABEL[run.status]}</strong><span className="sub">{running && !progress ? `${run.ops.length} ${run.ops.length === 1 ? 'change' : 'changes'} sent` : `${run.done.length} of ${run.ops.length} done`}{run.costUsd !== undefined ? `, $${run.costUsd.toFixed(2)}` : ''}</span></span>
        {!running && <IconButton icon="close" label="Close" onClick={onDismiss} />}
      </div>
      {running && <div className="progress" />}
      {(run.error || error) && <div className="error">{run.error ?? error}</div>}
      <OpList ops={run.ops} done={run.done} />
      {showLog && <RunLog lines={log} />}
      <div className="actions">
        {log.length > 0 && <button type="button" className="btn text" onClick={() => setShowLog((s) => !s)}>{showLog ? 'Hide output' : 'Show output'}</button>}
        {!running && missing.length > 0 && <button type="button" className="btn text" title="Puts back among your changes what is not in the code" onClick={() => { onRestore(missing); onDismiss(); }}>Add the {missing.length} not done again</button>}
        {running && <button type="button" className="btn text danger" onClick={stop}>Stop</button>}
        {children}
      </div>
    </section>
  );
}

/** The changes drawn on the graph, until they are sent to the agent. */
export function PlanPanel({ draft, busyAgent, blocked, onRemove, onNote, onClear, onSubmitted, onClose }: {
  draft: Draft;
  /** The agent is still on the previous changes */
  busyAgent: boolean;
  /** Why the changes cannot be sent from here */
  blocked?: string;
  onRemove: (id: string) => void; onNote: (note: string) => void; onClear: () => void; onSubmitted: () => void;
  /** Shown after editing: back to what was there before */
  onClose?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const proposal = { ops: draft.ops, note: draft.note.trim() || undefined };
  const n = draft.ops.length;
  // A prompt on screen always matches the changes
  useEffect(() => setPreview(null), [draft.ops, draft.note]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="plan">
      <header className="panel-title row"><div className="grow"><h1>Your changes</h1><p>{n === 0 ? 'No changes yet' : 'No file changes until you send it'}</p></div>{onClose && <IconButton icon="close" label="Close" onClick={onClose} />}</header>
      {n === 0 && <p className="lead">Add a file, link two files, describe a new function or open a file and change its code. Claude Code then writes the code.</p>}
      <OpList ops={draft.ops} onRemove={onRemove} />
      {n > 0 && (
        <>
          <label className="text-field">Note for Claude Code (optional)<textarea rows={3} value={draft.note} onChange={(e) => onNote(e.target.value)} /></label>
          {preview !== null && <pre className="prompt-preview mono">{preview}</pre>}
          {error && <div className="error">{error}</div>}
          {blocked && <div className="notice">{blocked}</div>}
          <p className="sub">File edits are accepted automatically. Anything else follows this project’s Claude Code permissions.</p>
          <div className="actions">
            <button type="button" className="btn text" disabled={busy} onClick={onClear}>Discard all</button>
            <button type="button" className="btn text" disabled={busy} aria-expanded={preview !== null} onClick={() => (preview === null ? void act(async () => setPreview((await api.proposalPreview(proposal)).prompt)) : setPreview(null))}>{preview === null ? 'View prompt' : 'Hide prompt'}</button>
            <button type="button" className="btn filled" disabled={busy || busyAgent || !!blocked} title={blocked ?? (busyAgent ? 'Wait for Claude Code to finish the previous changes' : undefined)} onClick={() => void act(async () => { await api.submitProposal(proposal); onSubmitted(); })}>Send to Claude Code</button>
          </div>
        </>
      )}
    </div>
  );
}
