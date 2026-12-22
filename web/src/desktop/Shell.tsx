import { useEffect, useRef, useState } from 'react';
import type { DesktopBridge, DesktopProject } from '../../../src/model/desktop';
import { clamp, useStoredNumber } from '../components/common';
import { Rail, RailButton } from '../components/Rail';
import { onMessageFrom, type HostMessage, type LiveMode } from '../host';
import { TerminalPanel } from './TerminalPanel';

/** Live and Plan are two modes of the same framed interface */
type Tab = LiveMode | 'review';
type Dock = 'right' | 'bottom';
const DOCK_KEY = 'codereviewer.desktop.dock';
const OPEN_KEY = 'codereviewer.desktop.termOpen';
const MIN_VIEW = 320;
const MIN_TERM = 160;

/** Drag handle between the views and the terminal; `onDrag` gets how much the terminal should grow, in px. */
function Divider({ dock, onDragStart, onDrag, onReset }: { dock: Dock; onDragStart: () => void; onDrag: (grow: number) => void; onReset: () => void }) {
  const start = useRef<number | null>(null);
  const pos = (e: React.PointerEvent) => (dock === 'right' ? e.clientX : e.clientY);
  return (
    <div
      className={`divider ${dock}`}
      role="separator"
      aria-orientation={dock === 'right' ? 'vertical' : 'horizontal'}
      title="Drag to resize the terminal (double-click to reset)"
      onPointerDown={(e) => {
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        start.current = pos(e);
        onDragStart();
        document.body.classList.add('resizing');
        if (dock === 'bottom') document.body.classList.add('rows');
      }}
      onPointerMove={(e) => { if (start.current !== null) onDrag(start.current - pos(e)); }}
      onPointerUp={(e) => {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
        start.current = null;
        document.body.classList.remove('resizing', 'rows');
      }}
      onDoubleClick={onReset}
    />
  );
}

/** The desktop window: the live graph and the review (the same UIs the CLI serves, framed) next to the terminals. */
export function Shell({ bridge }: { bridge: DesktopBridge }) {
  const [project, setProject] = useState<DesktopProject | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('live');
  /** The review is computed on first visit, then kept alive */
  const [reviewOpened, setReviewOpened] = useState(false);
  const [dock, setDock] = useState<Dock>(() => (localStorage.getItem(DOCK_KEY) === 'bottom' ? 'bottom' : 'right'));
  const [termOpen, setTermOpen] = useState(() => localStorage.getItem(OPEN_KEY) === 'yes');
  /** No shell is started until the terminal is opened; from then on it is only hidden */
  const [termStarted, setTermStarted] = useState(termOpen);
  const liveFrame = useRef<HTMLIFrameElement>(null);
  const reviewFrame = useRef<HTMLIFrameElement>(null);
  const tabRef = useRef<Tab>('live');
  const defaults = { right: Math.round(window.innerWidth * 0.36), bottom: Math.round(window.innerHeight * 0.36) };
  const [width, setWidth] = useStoredNumber('codereviewer.desktop.termWidth', defaults.right);
  const [height, setHeight] = useStoredNumber('codereviewer.desktop.termHeight', defaults.bottom);
  const dragFrom = useRef(0);

  useEffect(() => {
    bridge.project().then(setProject, (e: Error) => setError(e.message));
    bridge.onProject(setProject);
  }, [bridge]);

  const size = dock === 'right' ? width : height;
  const setSize = dock === 'right' ? setWidth : setHeight;
  const room = (dock === 'right' ? window.innerWidth - 88 : window.innerHeight) - MIN_VIEW;
  const changeDock = (d: Dock) => { setDock(d); localStorage.setItem(DOCK_KEY, d); };
  const sendMode = () => {
    if (tabRef.current !== 'review') liveFrame.current?.contentWindow?.postMessage({ app: 'codereviewer', type: 'mode', mode: tabRef.current } satisfies HostMessage, '*');
  };
  const openTab = (t: Tab) => { setTab(t); tabRef.current = t; if (t === 'review') setReviewOpened(true); else sendMode(); };
  const toggleTerm = (open: boolean) => {
    setTermOpen(open);
    if (open) setTermStarted(true);
    localStorage.setItem(OPEN_KEY, open ? 'yes' : 'no');
  };

  useEffect(() => bridge.onMenu((action) => { if (action === 'new-terminal') { setTermOpen(true); setTermStarted(true); } }), [bridge]);
  // The framed interfaces can only switch mode and ask for the two File menu commands
  useEffect(() => {
    const receive = (m: HostMessage) => {
      if (m.type === 'open-project') void bridge.openProject();
      else if (m.type === 'new-baseline') void bridge.newBaseline();
      else { setTab(m.mode); tabRef.current = m.mode; }
    };
    const offs = [liveFrame, reviewFrame].map((f) => onMessageFrom(() => f.current?.contentWindow, receive));
    return () => offs.forEach((off) => off());
  }, [bridge]);

  return (
    <div className="shell">
      <Rail value={tab} onChange={(id) => openTab(id as Tab)} items={[
        { id: 'live', label: 'Live', icon: 'live' },
        { id: 'plan', label: 'Plan', icon: 'plan' },
        { id: 'review', label: 'Review', icon: 'review', disabled: project && !project.reviewUrl ? 'This folder is not in a git repository: there is nothing to compare' : undefined },
      ]}>
        <RailButton item={{ id: 'terminal', label: 'Terminal', icon: 'terminal' }} active={termOpen} onClick={() => toggleTerm(!termOpen)} />
      </Rail>

      <div className={`shell-body ${dock}`}>
        <div className="shell-views">
          {error && <div className="shell-msg"><div className="error">Could not open the project: {error}</div></div>}
          {!project && !error && <div className="shell-msg muted">Analyzing the project…</div>}
          {project && <iframe key={project.liveSession} ref={liveFrame} title="Live and Plan" src={project.liveUrl} onLoad={sendMode} className={tab === 'review' ? 'hidden' : ''} />}
          {project?.reviewUrl && reviewOpened && <iframe ref={reviewFrame} title="Review" src={project.reviewUrl} className={tab === 'review' ? '' : 'hidden'} />}
        </div>
        {termOpen && (
          <Divider
            dock={dock}
            onDragStart={() => (dragFrom.current = size)}
            onDrag={(grow) => setSize(clamp(dragFrom.current + grow, MIN_TERM, room))}
            onReset={() => setSize(defaults[dock])}
          />
        )}
        {/* Hidden, not unmounted: the shells keep running */}
        {termStarted && (
          <div className="term" style={{ display: termOpen ? undefined : 'none', [dock === 'right' ? 'width' : 'height']: clamp(size, MIN_TERM, room) }}>
            <TerminalPanel bridge={bridge} visible={termOpen} agentCommand={project?.agentCommand ?? 'claude'} dock={dock} onDock={() => changeDock(dock === 'right' ? 'bottom' : 'right')} onClose={() => toggleTerm(false)} />
          </div>
        )}
      </div>
    </div>
  );
}
