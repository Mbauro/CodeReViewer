import { useEffect, useRef, useState } from 'react';
import { basicSetup } from 'codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { unifiedMergeView } from '@codemirror/merge';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { api } from '../api';

const SAVE_MS = 250;

export interface CodeDraft { original: string; content: string }

const theme = EditorView.theme({
  '&': { fontSize: '13px', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', lineHeight: '20px' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: '#747775' },
});

/** Line of the new version at the top of the code on screen, so the editor can open at the same point. */
export function visibleLine(): number | undefined {
  const cells = document.querySelectorAll<HTMLElement>('.diff .line-num2, .diff .d2h-file-side-diff:last-child .d2h-code-side-linenumber, .diff .src-line');
  for (const el of cells) {
    const { top, height } = el.getBoundingClientRect();
    const line = Number(el.dataset.line ?? el.textContent);
    if (height && top >= 100 && top < window.innerHeight && line) return line;
  }
  return undefined;
}

/**
 * The code of a file, to be changed by typing. Nothing is written to disk: what differs from the code under review
 * is handed to `onChange` (null = nothing), and shown in place, where each change can be undone on its own.
 */
export function CodeEditor({ path, version, saved, line, onChange }: {
  path: string;
  /** Changes when the code under review may have changed: the file is read again */
  version: number;
  /** What was typed before in this file */
  saved: () => CodeDraft | undefined;
  /** Line to open at */
  line?: number;
  onChange: (draft: CodeDraft | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [reload, setReload] = useState(0);
  /** What the editor on screen started from, and whether something was typed */
  const open = useRef<{ source: string; edited: () => boolean } | null>(null);
  const latest = useRef({ saved, onChange, line });
  latest.current = { ...latest.current, saved, onChange };

  useEffect(() => {
    let view: EditorView | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let flush = () => {};
    setError(null);
    api.source(path, 'head').then(({ content: source }) => {
      if (cancelled || !host.current) return;
      const draft = latest.current.saved();
      setStale(!!draft && draft.original !== source);
      const original = draft?.original ?? source;
      const crlf = original.includes('\r\n');
      const text = (state: EditorState) => state.sliceDoc();
      let first = '';
      flush = () => {
        clearTimeout(timer);
        if (!timer || !view) return;
        timer = undefined;
        const content = text(view.state);
        latest.current.onChange(content === original || (!draft && content === first) ? null : { original, content });
      };
      view = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: draft?.content ?? source,
          extensions: [
            basicSetup, theme, javascript({ typescript: /\.[mc]?tsx?$/.test(path), jsx: /x$/.test(path) || /\.[mc]?js$/.test(path) }),
            EditorState.lineSeparator.of(crlf ? '\r\n' : '\n'),
            EditorView.contentAttributes.of({ 'aria-label': `Code of ${path}` }),
            unifiedMergeView({ original: EditorState.create({ doc: original, extensions: EditorState.lineSeparator.of(crlf ? '\r\n' : '\n') }).doc, mergeControls: (type, action) => {
              const b = document.createElement('button');
              if (type === 'accept') { b.hidden = true; return b; }
              b.type = 'button';
              b.className = 'btn text undo-change';
              b.textContent = 'Undo';
              b.title = 'Undo this change';
              b.onmousedown = action;
              return b;
            } }),
            keymap.of([{ key: 'Mod-s', run: () => { flush(); return true; } }]),
            EditorView.updateListener.of((u) => { if (u.docChanged) { clearTimeout(timer); timer = setTimeout(() => flush(), SAVE_MS); } }),
          ],
        }),
      });
      first = text(view.state);
      const shown = view;
      open.current = { source, edited: () => !!draft || text(shown.state) !== first };
      const at = latest.current.line;
      if (at && at <= view.state.doc.lines) {
        const pos = view.state.doc.line(at).from;
        view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
      }
      if (!reload) view.focus();
    }).catch((e: Error) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; flush(); open.current = null; view?.destroy(); };
  }, [path, reload]);

  // Someone else (the agent, usually) wrote the file: show it as it is now, unless something was typed here
  useEffect(() => {
    let cancelled = false;
    if (!open.current) return;
    api.source(path, 'head').then(({ content }) => {
      if (cancelled || !open.current || content === open.current.source) return;
      if (open.current.edited()) setStale(true);
      else setReload((n) => n + 1);
    }, () => {});
    return () => { cancelled = true; };
  }, [path, version]);

  if (error) return <div className="error">This file cannot be edited here: {error}</div>;
  return (
    <div className="code-editor">
      {stale && <div className="notice">The file has changed since you edited it. Your changes are still here; Claude Code will apply them to the new version.</div>}
      <div ref={host} />
    </div>
  );
}
