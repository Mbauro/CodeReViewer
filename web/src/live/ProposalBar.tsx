import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentRun, ProposalOp, RunLine } from '../../../src/model/proposal';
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
const OP_ICON: Record<ProposalOp['kind'], IconName> = { addFile: 'plus', addEdge: 'link', addSymbol: 'function', renameFile: 'rename', renameSymbol: 'rename' };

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

function OpList({ ops, done, onRemove }: { ops: ProposalOp[]; done?: string[]; onRemove?: (id: string) => void }) {
  return (
    <ul className="ops">
      {ops.map((o) => {
        const { title, detail } = opText(o);
        const ok = done?.includes(o.id);
        return (
          <li key={o.id}>
            <span className={`op-icon${ok ? ' done' : ''}`}><Icon name={ok ? 'check' : OP_ICON[o.kind]} size={18} /></span>
            <span className="grow"><span className="op-title">{title}</span>{detail && <span className="sub">{detail}</span>}</span>
            {onRemove && <IconButton icon="close" label={`Remove: ${title}`} onClick={() => onRemove(o.id)} />}
          </li>
        );
      })}
    </ul>
  );
}

/** The agent working on what was sent, or how it ended. */
export function RunCard({ run, log, onDismiss, onRestore, children }: { run: AgentRun; log: RunLine[]; onDismiss: () => void; onRestore: (ops: ProposalOp[]) => void; children?: ReactNode }) {
  const [error, setError] = useState<string | null>(null);
  const [showLog, setShowLog] = useState(false);
  const running = run.status === 'running';
  const missing = run.ops.filter((o) => !run.done.includes(o.id));
  const stop = () => { setError(null); api.stopRun().catch((e: Error) => setError(e.message)); };
  return (
    <section className={`run ${run.status}`} aria-label="Claude Code run">
      <div className="run-head">
        <span className="grow"><strong>{RUN_LABEL[run.status]}</strong><span className="sub">{run.done.length} of {run.ops.length} done{run.costUsd !== undefined ? `, $${run.costUsd.toFixed(2)}` : ''}</span></span>
        {!running && <IconButton icon="close" label="Close" onClick={onDismiss} />}
      </div>
      {running && <div className="progress" />}
      {(run.error || error) && <div className="error">{run.error ?? error}</div>}
      <OpList ops={run.ops} done={run.done} />
      {showLog && <RunLog lines={log} />}
      <div className="actions">
        {log.length > 0 && <button type="button" className="btn text" onClick={() => setShowLog((s) => !s)}>{showLog ? 'Hide output' : 'Show output'}</button>}
        {!running && missing.length > 0 && <button type="button" className="btn text" title="Puts back in the plan what is not in the code" onClick={() => { onRestore(missing); onDismiss(); }}>Plan the {missing.length} not done again</button>}
        {running && <button type="button" className="btn text danger" onClick={stop}>Stop</button>}
        {children}
      </div>
    </section>
  );
}

/** The changes drawn on the map, until they are sent to the agent. */
export function PlanPanel({ draft, busyAgent, onRemove, onNote, onClear, onSubmitted }: {
  draft: Draft;
  /** The agent is still on the previous plan */
  busyAgent: boolean;
  onRemove: (id: string) => void; onNote: (note: string) => void; onClear: () => void; onSubmitted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const proposal = { ops: draft.ops, note: draft.note.trim() || undefined };
  const n = draft.ops.length;
  // A prompt on screen always matches the plan
  useEffect(() => setPreview(null), [draft.ops, draft.note]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="plan">
      <header className="panel-title"><h1>Your plan</h1><p>{n === 0 ? 'No changes yet' : 'No file changes until you send it'}</p></header>
      {n === 0 && <p className="lead">Add a file, link two files or describe a new function on the map. Claude Code then writes the code.</p>}
      <OpList ops={draft.ops} onRemove={onRemove} />
      {n > 0 && (
        <>
          <label className="text-field">Note for Claude Code (optional)<textarea rows={3} value={draft.note} onChange={(e) => onNote(e.target.value)} /></label>
          {preview !== null && <pre className="prompt-preview mono">{preview}</pre>}
          {error && <div className="error">{error}</div>}
          <p className="sub">File edits are accepted automatically. Anything else follows this project’s Claude Code permissions.</p>
          <div className="actions">
            <button type="button" className="btn text" disabled={busy} onClick={onClear}>Discard all</button>
            <button type="button" className="btn text" disabled={busy} aria-expanded={preview !== null} onClick={() => (preview === null ? void act(async () => setPreview((await api.proposalPreview(proposal)).prompt)) : setPreview(null))}>{preview === null ? 'View prompt' : 'Hide prompt'}</button>
            <button type="button" className="btn filled" disabled={busy || busyAgent} title={busyAgent ? 'Wait for Claude Code to finish the previous plan' : undefined} onClick={() => void act(async () => { await api.submitProposal(proposal); onSubmitted(); })}>Send to Claude Code</button>
          </div>
        </>
      )}
    </div>
  );
}
