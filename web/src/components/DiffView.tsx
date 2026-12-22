import { useEffect, useRef, useState } from 'react';
import { Diff2HtmlUI } from 'diff2html/lib/ui/js/diff2html-ui-slim.js';
import type { CodeLocation, CodeNavigation } from '../../../src/model/navigation';
import { api } from '../api';
import { colourDiffLine, highlightLines, renderLine, type Segment } from './highlight';

type Side = 'base' | 'head';
type Target = CodeLocation & { side: Side };
const NAV_TITLE: Record<CodeNavigation['kind'], string> = { definition: 'Definitions', implementation: 'Implementations', usage: 'Usages' };
type Mode = 'line-by-line' | 'side-by-side';

export interface DiffFocus {
  path: string;
  line?: number;
  side?: 'base' | 'head';
  label?: string;
  /** Live mode: reload when the code changes again */
  rev?: number;
}

function findRow(root: HTMLElement, line: number, side: 'base' | 'head', mode: 'line-by-line' | 'side-by-side'): HTMLElement | null {
  if (mode === 'line-by-line') {
    const cls = side === 'base' ? '.line-num1' : '.line-num2';
    for (const n of root.querySelectorAll(cls)) if (n.textContent?.trim() === String(line)) return n.closest('tr');
    return null;
  }
  const sides = root.querySelectorAll('.d2h-file-side-diff');
  const table = sides[side === 'base' ? 0 : 1];
  if (!table) return null;
  for (const n of table.querySelectorAll('.d2h-code-side-linenumber')) if (n.textContent?.trim() === String(line)) return n.closest('tr');
  return null;
}

function renderSource(root: HTMLElement, path: string, content: string, line?: number) {
  const tokens = highlightLines(content, path);
  root.innerHTML = '';
  const note = document.createElement('div');
  note.className = 'muted source-note';
  note.textContent = 'Unchanged file: showing the source.';
  const pre = document.createElement('pre');
  pre.className = 'source';
  content.split('\n').forEach((text, i) => {
    const row = document.createElement('div');
    row.className = 'src-line' + (line === i + 1 ? ' focus-row' : '');
    const num = document.createElement('span');
    num.className = 'src-num';
    num.textContent = String(i + 1);
    const code = document.createElement('span');
    code.className = 'src-code';
    row.dataset.line = String(i + 1);
    if (tokens?.[i]) renderLine(code, tokens[i]); else code.textContent = text;
    row.append(num, code);
    pre.appendChild(row);
  });
  root.append(note, pre);
  root.querySelector('.focus-row')?.scrollIntoView({ block: 'center' });
}

/** Which line of which version a row of the diff shows. */
function rowLine(row: Element, root: HTMLElement, mode: Mode): { side: Side; line: number } | null {
  const num = (sel: string) => {
    const n = Number(row.querySelector(sel)?.textContent?.trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  if (mode === 'line-by-line') {
    const head = num('.line-num2');
    if (head) return { side: 'head', line: head };
    const base = num('.line-num1');
    return base ? { side: 'base', line: base } : null;
  }
  const line = num('.d2h-code-side-linenumber');
  const table = row.closest('.d2h-file-side-diff');
  if (!line || !table) return null;
  return { side: [...root.querySelectorAll('.d2h-file-side-diff')].indexOf(table) === 0 ? 'base' : 'head', line };
}

/** Colours every line of the diff with the tokens of the whole file it comes from. */
function colourDiff(root: HTMLElement, mode: Mode, tokens: Record<Side, Segment[][] | null>) {
  for (const ctn of root.querySelectorAll<HTMLElement>('.d2h-code-line-ctn')) {
    const row = ctn.closest('tr');
    const at = row && rowLine(row, root, mode);
    const segments = at && tokens[at.side]?.[at.line - 1];
    if (segments) colourDiffLine(ctn, segments);
  }
}

/** The character of the code under a point of the screen: its line, version and column. */
function codePosition(root: HTMLElement, mode: Mode, fallbackSide: Side, x: number, y: number): { side: Side; line: number; column: number } | null {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  const caret = doc.caretPositionFromPoint?.(x, y);
  const range = caret ? null : document.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  const offset = caret?.offset ?? range?.startOffset ?? 0;
  const holder = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('.d2h-code-line-ctn, .src-code');
  if (!node || !holder || !root.contains(holder)) return null;
  let column = 0;
  if (node.nodeType === Node.TEXT_NODE) {
    const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && n !== node; n = walker.nextNode()) column += n.textContent?.length ?? 0;
    column += offset;
  }
  if (holder.classList.contains('src-code')) {
    const line = Number(holder.closest<HTMLElement>('.src-line')?.dataset.line);
    return line ? { side: fallbackSide, line, column } : null;
  }
  const row = holder.closest('tr');
  const at = row && rowLine(row, root, mode);
  return at ? { ...at, column } : null;
}

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const jumpKey = (e: { metaKey: boolean; ctrlKey: boolean }) => (IS_MAC ? e.metaKey : e.ctrlKey);

export function DiffView({ focus, onNavigate, onFlow, bare }: {
  focus: DiffFocus;
  /** The file name is already shown around it */
  bare?: boolean;
  /** Show the flow diagram of the function around a line (offered on right click) */
  onFlow?: (path: string, line: number, side: Side) => void;
  /** Go to a line of another file (the target of a "go to definition") */
  onNavigate?: (path: string, line: number, side: Side) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [mode, setMode] = useState<Mode>('line-by-line');
  const [error, setError] = useState<string | null>(null);
  /** Line reached with "go to definition" inside this same file */
  const [jump, setJump] = useState<{ path: string; line: number; side: Side; n: number } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  /** Destinations to choose from, shown where the click was */
  const [choice, setChoice] = useState<{ kind: CodeNavigation['kind']; targets: Target[]; x: number; y: number } | null>(null);
  /** Right-click menu, with the line of code it was opened on */
  const [menu, setMenu] = useState<{ x: number; y: number; side: Side; line: number } | null>(null);
  const [armed, setArmed] = useState(false);
  const here = jump?.path === focus.path ? jump : null;
  const line = here?.line ?? focus.line;
  const side: Side = here?.side ?? focus.side ?? 'head';

  useEffect(() => setJump(null), [focus.path, focus.line, focus.side]);
  useEffect(() => { setChoice(null); setMenu(null); }, [focus.path]);
  useEffect(() => {
    if (!choice && !menu) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setChoice(null); setMenu(null); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [choice, menu]);
  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(null), 2500);
    return () => clearTimeout(t);
  }, [hint]);
  // While the shortcut key is held, the code shows it can be clicked
  useEffect(() => {
    const key = (e: KeyboardEvent) => setArmed(jumpKey(e));
    const off = () => setArmed(false);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    window.addEventListener('blur', off);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('keyup', key); window.removeEventListener('blur', off); };
  }, []);

  const goTo = (t: Target) => {
    setChoice(null);
    if (t.path === focus.path) setJump({ path: t.path, line: t.line, side: t.side, n: Date.now() });
    else if (onNavigate) onNavigate(t.path, t.line, t.side);
    else setHint(`${t.path}:${t.line}`);
  };

  /**
   * ⌘-click (left or right button) on a name, as in an editor: from a use to its declaration; from the declaration
   * to what implements it or, failing that, to where it is used. Several destinations open a list to choose from.
   */
  const goToDefinition = (e: React.MouseEvent) => {
    if (!jumpKey(e) || !ref.current) return;
    const at = codePosition(ref.current, mode, side, e.clientX, e.clientY);
    if (!at) return;
    e.preventDefault();
    const { clientX: x, clientY: y } = e;
    setChoice(null);
    api.navigation(focus.path, at.side, at.line, at.column).then((nav) => {
      const targets = nav.targets.map((t) => ({ ...t, side: nav.side }));
      if (!targets.length) setHint('No implementation or usage found');
      else if (targets.length === 1) goTo(targets[0]);
      else setChoice({ kind: nav.kind, targets, x, y });
    }, () => setHint('Definition not found in the project'));
  };

  /** Right click on the code: the menu of what can be done from that line. */
  const openMenu = (e: React.MouseEvent) => {
    if (jumpKey(e)) return goToDefinition(e);
    if (!onFlow || !ref.current) return;
    const at = codePosition(ref.current, mode, side, e.clientX, e.clientY);
    if (!at) return;
    e.preventDefault();
    setChoice(null);
    setMenu({ x: e.clientX, y: e.clientY, side: at.side, line: at.line });
  };

  useEffect(() => setFull(false), [focus.path]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    (async () => {
      const source = (s: Side) => api.source(focus.path, s).then((r) => r.content, () => null);
      // Both versions of the file, to colour the diff as an editor would colour the whole file
      const [res, base, head] = await Promise.all([api.diff(focus.path, full).catch(() => null), source('base'), source('head')]);
      if (cancelled || !ref.current) return;
      if (!res) {
        // File not touched by the PR: show its source with the symbol highlighted
        const content = (side === 'base' ? base : head) ?? (await api.source(focus.path, side)).content;
        if (cancelled || !ref.current) return;
        renderSource(ref.current, focus.path, content, line);
        return;
      }
      const { patch } = res;
      const ui = new Diff2HtmlUI(ref.current, patch, {
        drawFileList: false, matching: 'lines', outputFormat: mode, highlight: true, fileContentToggle: false, synchronisedScroll: true,
      });
      ui.draw();
      ui.highlightCode(); // per-line colouring, kept for the lines the whole-file one cannot cover
      colourDiff(ref.current, mode, { base: base === null ? null : highlightLines(base, focus.path), head: head === null ? null : highlightLines(head, focus.path) });
      if (!line) return;
      const row = findRow(ref.current, line, side, mode);
      if (row) {
        row.classList.add('focus-row');
        row.scrollIntoView({ block: 'center' });
      } else if (!full) {
        setFull(true); // symbol is outside the changed hunks: reload with full file context
      }
    })().catch((e: Error) => !cancelled && setError(e.message));
    return () => { cancelled = true; };
  }, [focus.path, line, side, here?.n, focus.rev, full, mode]);

  return (
    <div className={armed ? 'diff armed' : 'diff'}>
      <div className="diff-toolbar">
        {!bare && <strong>{focus.label ?? focus.path}</strong>}
        <span className="spacer" />
        {hint && <span className="diff-hint">{hint}</span>}
        <label><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} /> Full file</label>
        <select aria-label="Diff layout" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="line-by-line">Unified</option>
          <option value="side-by-side">Side by side</option>
        </select>
      </div>
      {error && <div className="error">{error}</div>}
      {choice && (
        <>
          <div className="nav-backdrop" onClick={() => setChoice(null)} onContextMenu={(e) => { e.preventDefault(); setChoice(null); }} />
          <div
            className="nav-menu" role="menu"
            style={{ left: Math.max(8, Math.min(choice.x, window.innerWidth - 468)), top: choice.y + 14 + Math.min(320, 34 + choice.targets.length * 44) > window.innerHeight ? undefined : choice.y + 14, bottom: choice.y + 14 + Math.min(320, 34 + choice.targets.length * 44) > window.innerHeight ? window.innerHeight - choice.y + 8 : undefined }}
          >
            <div className="nav-title">{NAV_TITLE[choice.kind]} ({choice.targets.length})</div>
            {choice.targets.map((t, i) => (
              <button key={`${t.path}:${t.line}`} role="menuitem" autoFocus={i === 0} onClick={() => goTo(t)}>
                <span className="nav-where"><strong>{t.path.split('/').pop()}</strong>:{t.line} <span className="muted">{t.path.split('/').slice(0, -1).join('/')}</span></span>
                <code>{t.preview}</code>
              </button>
            ))}
          </div>
        </>
      )}
      {menu && (
        <>
          <div className="nav-backdrop" onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} />
          <div className="nav-menu context" role="menu" style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 228)), top: Math.min(menu.y, window.innerHeight - 48) }}>
            <button role="menuitem" autoFocus onClick={() => { setMenu(null); onFlow?.(focus.path, menu.line, menu.side); }}>Flow diagram</button>
          </div>
        </>
      )}
      <div ref={ref} onClick={goToDefinition} onContextMenu={openMenu} title={armed ? 'Go to definition' : undefined} />
    </div>
  );
}
