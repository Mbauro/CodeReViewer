import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { DesktopBridge } from '../../../src/model/desktop';
import { IconButton } from '../components/ui';

interface TermTab {
  key: number;
  ended?: boolean;
}

/** Output of the shells, routed by terminal id; kept aside until the terminal that asked for the shell is listening. */
const sinks = new Map<number, { data: (d: string) => void; exit: (code: number) => void }>();
const backlog = new Map<number, Array<string | number>>();
let routed = false;

function route(bridge: DesktopBridge) {
  if (routed) return;
  routed = true;
  const deliver = (id: number, item: string | number) => {
    const sink = sinks.get(id);
    if (!sink) backlog.set(id, [...(backlog.get(id) ?? []), item]);
    else if (typeof item === 'string') sink.data(item);
    else sink.exit(item);
  };
  bridge.pty.onData(deliver);
  bridge.pty.onExit(deliver);
}

const THEME = { background: '#1e1f20', foreground: '#e3e3e3', cursor: '#a8c7fa', selectionBackground: '#3f4a5f' };

function TerminalView({ bridge, active, onReady, onExit }: {
  bridge: DesktopBridge;
  active: boolean;
  onReady: (api: { write: (text: string) => void; focus: () => void }) => void;
  onExit: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const fitRef = useRef<() => void>(() => {});
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, cursorBlink: true, scrollback: 10_000, theme: THEME, macOptionIsMeta: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    const fitNow = () => { if (el.clientWidth > 0 && el.clientHeight > 0) try { fit.fit(); } catch { /* not laid out yet */ } };
    fitRef.current = fitNow;
    fitNow();

    let id: number | null = null;
    let disposed = false;
    bridge.pty.create({ cols: term.cols, rows: term.rows }).then((created) => {
      if (disposed) { bridge.pty.kill(created); return; }
      id = created;
      term.onData((d) => bridge.pty.write(created, d));
      term.onResize(({ cols, rows }) => bridge.pty.resize(created, cols, rows));
      const sink = {
        data: (d: string) => term.write(d),
        exit: (_code: number) => { term.write('\r\n\x1b[2m[process exited]\x1b[0m\r\n'); id = null; sinks.delete(created); onExit(); },
      };
      sinks.set(created, sink);
      for (const item of backlog.get(created) ?? []) if (typeof item === 'string') sink.data(item); else sink.exit(item);
      backlog.delete(created);
      onReady({ write: (text) => { if (id !== null) bridge.pty.write(id, text); }, focus: () => term.focus() });
    }, (e: Error) => term.write(`\x1b[31mCould not start the terminal: ${e.message}\x1b[0m\r\n`));

    const observer = new ResizeObserver(fitNow);
    observer.observe(el);
    return () => {
      disposed = true;
      observer.disconnect();
      if (id !== null) { sinks.delete(id); bridge.pty.kill(id); }
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!active) return;
    fitRef.current();
    termRef.current?.focus();
  }, [active]);

  return <div ref={host} className={active ? 'term-screen' : 'term-screen hidden'} />;
}

/** Terminals in the project folder: this is where the agents (Claude Code or any other CLI) are run and talked to. */
export function TerminalPanel({ bridge, visible, agentCommand, dock, onDock, onClose }: {
  bridge: DesktopBridge; visible: boolean; agentCommand: string;
  dock: 'right' | 'bottom'; onDock: () => void;
  /** Hides the panel; the shells keep running */
  onClose: () => void;
}) {
  const nextKey = useRef(2);
  const [tabs, setTabs] = useState<TermTab[]>([{ key: 1 }]);
  const [activeKey, setActiveKey] = useState(1);
  const [command, setCommand] = useState(agentCommand);
  const [hooks, setHooks] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const apis = useRef(new Map<number, { write: (text: string) => void; focus: () => void }>());

  route(bridge);
  useEffect(() => setCommand(agentCommand), [agentCommand]);
  useEffect(() => { bridge.hooks.status().then(setHooks, () => setHooks(null)); }, [bridge]);

  const add = useCallback(() => {
    const key = nextKey.current++;
    setTabs((t) => [...t, { key }]);
    setActiveKey(key);
  }, []);
  useEffect(() => bridge.onMenu((action) => { if (action === 'new-terminal') add(); }), [bridge, add]);

  const close = (key: number) => {
    apis.current.delete(key);
    const rest = tabs.filter((t) => t.key !== key);
    setTabs(rest);
    if (key === activeKey && rest.length) setActiveKey(rest[rest.length - 1].key);
  };

  const active = tabs.find((t) => t.key === activeKey);
  const launch = async () => {
    const cmd = await bridge.setAgentCommand(command).catch(() => command);
    setCommand(cmd);
    const api = apis.current.get(activeKey);
    api?.write(`${cmd}\r`);
    api?.focus();
  };
  const toggleHooks = async (on: boolean) => {
    setError(null);
    try {
      setHooks(on ? await bridge.hooks.install() : await bridge.hooks.uninstall());
    } catch (e) {
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };

  return (
    <>
      <div className="term-bar">
        {tabs.map((t, i) => (
          <span key={t.key} className={`term-tab${t.key === activeKey ? ' active' : ''}${t.ended ? ' ended' : ''}`} onClick={() => setActiveKey(t.key)}>
            Terminal {i + 1}
            <button aria-label="Close the terminal" title="Close the terminal (ends whatever is running in it)" onClick={(e) => { e.stopPropagation(); close(t.key); }}>×</button>
          </span>
        ))}
        <IconButton icon="plus" label="New terminal (⌘T)" onClick={add} />
        <span className="spacer" />
        {error && <span className="err" title={error}>Hook: {error}</span>}
        <label title="Installs in the project’s .claude/settings.local.json the Claude Code hooks that tell the Live view which tool (Edit, Write, Bash…) made each change. Applies to Claude Code sessions started afterwards.">
          <input type="checkbox" checked={hooks === true} disabled={hooks === null} onChange={(e) => void toggleHooks(e.target.checked)} /> Label steps
        </label>
        <input type="text" value={command} spellCheck={false} onChange={(e) => setCommand(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void launch(); }} title="Command that starts the agent (e.g. claude, cursor-agent)" aria-label="Agent command" />
        <button className="primary" disabled={!active || active.ended || !command.trim()} onClick={() => void launch()} title="Types the command into the active terminal">Start agent</button>
        <IconButton icon={dock === 'right' ? 'dockBottom' : 'panel'} label={dock === 'right' ? 'Move the terminal to the bottom' : 'Move the terminal to the right'} onClick={onDock} />
        <IconButton icon="close" label="Hide the terminal" onClick={onClose} />
      </div>
      <div className="term-screens">
        {tabs.length === 0 && <div className="term-empty">No terminal open. <button onClick={add}>New terminal</button></div>}
        {tabs.map((t) => (
          <TerminalView
            key={t.key} bridge={bridge} active={visible && t.key === activeKey}
            onReady={(api) => { apis.current.set(t.key, api); if (t.key === activeKey) api.focus(); }}
            onExit={() => setTabs((all) => all.map((x) => (x.key === t.key ? { ...x, ended: true } : x)))}
          />
        ))}
      </div>
    </>
  );
}
