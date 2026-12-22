import { useEffect, useRef, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api, type AiStatus, type Target } from '../api';

function describe(t: Target) {
  if (t.kind === 'pr') return 'the whole PR';
  if (t.kind === 'file') return `the file ${t.path}`;
  return `the flow ${t.routeId}`;
}

export function AiPanel({ target, language, setLanguage }: { target: Target; language: string; setLanguage: (l: string) => void }) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [key, setKey] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ prompt: string; chars: number; destination: string } | null>(null);
  const [consented, setConsented] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => { api.aiStatus().then(setStatus).catch(() => {}); }, []);
  useEffect(() => { setText(''); setError(null); setPreview(null); abortRef.current?.abort(); }, [JSON.stringify(target)]);

  const saveKey = async () => {
    setKeyError(null);
    setBusy(true);
    try {
      setStatus(await api.setKey(key));
      setKey('');
    } catch (e) {
      setKeyError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const run = async (refresh = false) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setText('');
    setError(null);
    setBusy(true);
    try {
      await api.explain(target, language, refresh, (t) => setText((prev) => prev + t), ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) setError((e as Error).message);
    } finally {
      if (abortRef.current === ctrl) setBusy(false);
    }
  };

  const showPreview = async () => setPreview(await api.preview(target, language));

  if (!status) return <div className="ai">Loading…</div>;

  if (!status.configured) {
    return (
      <div className="ai">
        <h3>Explanations with Claude</h3>
        <p className="muted">
          Static analysis and diagrams work without AI. For explanations enter an Anthropic API key
          (or start the tool with <code>ANTHROPIC_API_KEY</code>). The key stays in the memory of the local process only
          and is never written to disk.
        </p>
        <div className="row">
          <input type="password" aria-label="Anthropic API key" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
          <button type="button" className="btn filled" disabled={!key || busy} onClick={saveKey}>{busy ? 'Checking…' : 'Save'}</button>
        </div>
        {keyError && <div className="error">{keyError}</div>}
      </div>
    );
  }

  return (
    <div className="ai">
      <div className="row">
        <h3 title={status.model}>Explained by Claude</h3>
        <span className="spacer" />
        <select aria-label="Language" value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="Italian">Italiano</option>
          <option value="English">English</option>
        </select>
        {status.source === 'ui' && <button className="link" onClick={() => api.clearKey().then(setStatus)}>Remove key</button>}
      </div>
      <p className="muted">Explains {describe(target)}.</p>
      {!consented && (
        <div className="consent">
          The diff and the summary of the static analysis (not the whole repository) will be sent to <b>api.anthropic.com</b>.{' '}
          <button className="link" onClick={showPreview}>Show what is sent</button>
          {preview && (
            <details open>
              <summary>{preview.chars.toLocaleString()} characters → {preview.destination}</summary>
              <pre className="preview">{preview.prompt}</pre>
            </details>
          )}
          <div><button type="button" className="btn filled" onClick={() => { setConsented(true); run(); }}>Send and explain</button></div>
        </div>
      )}
      {consented && (
        <div className="row">
          <button type="button" className="btn tonal" disabled={busy} onClick={() => run()}>{busy ? 'Claude is writing…' : 'Explain'}</button>
          {text && !busy && <button className="link" onClick={() => run(true)}>Regenerate</button>}
          {busy && <button className="link" onClick={() => { abortRef.current?.abort(); setBusy(false); }}>Stop</button>}
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {text && <div className="markdown" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(marked.parse(text, { async: false }) as string) }} />}
    </div>
  );
}
