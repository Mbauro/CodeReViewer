import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanAgentCommand, DEFAULT_AGENT_COMMAND, DesktopSettings } from '../src/desktop/projects.js';
import { MAX_TERMINALS, PtyManager, shellEnv, type PtyLike, type PtySpawnOptions } from '../src/desktop/pty.js';
import { hooksInstalled, mergeHooks, uninstallHooks } from '../src/live/hooks.js';
import { launchDesktop, needsBrowser } from '../src/desktop/launch.js';

class FakePty implements PtyLike {
  written: string[] = [];
  size: [number, number] | null = null;
  killed = false;
  private data: Array<(d: string) => void> = [];
  private exit: Array<(e: { exitCode: number }) => void> = [];
  onData(fn: (d: string) => void) { this.data.push(fn); }
  onExit(fn: (e: { exitCode: number }) => void) { this.exit.push(fn); }
  write(d: string) { this.written.push(d); }
  resize(cols: number, rows: number) { this.size = [cols, rows]; }
  kill() { this.killed = true; this.end(0); }
  out(d: string) { for (const fn of this.data) fn(d); }
  end(exitCode: number) { for (const fn of this.exit) fn({ exitCode }); }
}

function manager(env: NodeJS.ProcessEnv = { SHELL: '/bin/fish', HOME: '/home/u' }) {
  const spawned: Array<{ file: string; args: string[]; opts: PtySpawnOptions; pty: FakePty }> = [];
  const events: string[] = [];
  const ptys = new PtyManager(
    (file, args, opts) => { const pty = new FakePty(); spawned.push({ file, args, opts, pty }); return pty; },
    '/project',
    { data: (id, d) => events.push(`data ${id} ${d}`), exit: (id, code) => events.push(`exit ${id} ${code}`) },
    env,
  );
  return { ptys, spawned, events };
}

describe('PtyManager', () => {
  it('starts the login shell in the project folder and routes its output by id', () => {
    const { ptys, spawned, events } = manager();
    const a = ptys.create({ cols: 100, rows: 30 });
    const b = ptys.create();
    expect(spawned[0]).toMatchObject({ file: '/bin/fish', args: ['-l'], opts: { cwd: '/project', cols: 100, rows: 30 } });
    expect(spawned[1].opts).toMatchObject({ cols: 80, rows: 24 });
    spawned[1].pty.out('hi');
    spawned[0].pty.out('yo');
    expect(events).toEqual([`data ${b} hi`, `data ${a} yo`]);
  });

  it('falls back to zsh and clamps absurd sizes', () => {
    const { ptys, spawned } = manager({});
    const id = ptys.create({ cols: 1e9, rows: -3 });
    expect(spawned[0].file).toBe('/bin/zsh');
    expect(spawned[0].opts).toMatchObject({ cols: 500, rows: 2 });
    ptys.resize(id, 'x', 40.7);
    expect(spawned[0].pty.size).toEqual([80, 40]);
  });

  it('writes strings only, and ignores unknown terminals', () => {
    const { ptys, spawned } = manager();
    const id = ptys.create();
    ptys.write(id, 'ls\r');
    ptys.write(id, { evil: true });
    ptys.write(999, 'x');
    ptys.resize(999, 1, 1);
    ptys.kill(999);
    expect(spawned[0].pty.written).toEqual(['ls\r']);
  });

  it('reports a shell that exits by itself, but not one it killed', () => {
    const { ptys, spawned, events } = manager();
    const a = ptys.create();
    const b = ptys.create();
    spawned[0].pty.end(3);
    expect(events).toEqual([`exit ${a} 3`]);
    expect(ptys.count).toBe(1);
    ptys.kill(b);
    spawned[1].pty.out('late');
    expect(spawned[1].pty.killed).toBe(true);
    expect(events).toEqual([`exit ${a} 3`]);
    expect(ptys.count).toBe(0);
  });

  it('limits the number of terminals and kills them all on close', () => {
    const { ptys, spawned } = manager();
    for (let i = 0; i < MAX_TERMINALS; i++) ptys.create();
    expect(() => ptys.create()).toThrow(/Troppi terminali/);
    ptys.killAll();
    expect(spawned.every((s) => s.pty.killed)).toBe(true);
    expect(ptys.count).toBe(0);
  });

  it('gives the shell a clean environment', () => {
    const env = shellEnv({ PATH: '/bin', npm_config_x: '1', ELECTRON_RUN_AS_NODE: '1', INIT_CWD: '/x', NODE_ENV: 'production', UNSET: undefined, TERM: 'dumb' });
    expect(env).toEqual({ PATH: '/bin', TERM: 'xterm-256color', COLORTERM: 'truecolor' });
  });
});

describe('DesktopSettings', () => {
  const dir = () => mkdtempSync(path.join(tmpdir(), 'codereviewer-desktop-'));

  it('starts from the defaults and survives an unreadable file', () => {
    const file = path.join(dir(), 'nested', 'settings.json');
    expect(new DesktopSettings(file).agentCommand).toBe(DEFAULT_AGENT_COMMAND);
    const broken = path.join(dir(), 'settings.json');
    writeFileSync(broken, '{not json');
    const s = new DesktopSettings(broken);
    expect([s.recent, s.agentCommand]).toEqual([[], DEFAULT_AGENT_COMMAND]);
  });

  it('remembers recent projects, most recent first, without duplicates or deleted folders', () => {
    const file = path.join(dir(), 'settings.json');
    const [a, b] = [dir(), dir()];
    const s = new DesktopSettings(file);
    s.addRecent(a);
    s.addRecent(b);
    s.addRecent(a);
    s.addRecent(path.join(a, 'gone'));
    expect(new DesktopSettings(file).recent).toEqual([a, b]);
    s.clearRecent();
    expect(new DesktopSettings(file).recent).toEqual([]);
  });

  it('keeps only a usable agent command', () => {
    const file = path.join(dir(), 'settings.json');
    const s = new DesktopSettings(file);
    expect(s.setAgentCommand('  wrapper claude ')).toBe('wrapper claude');
    expect(s.setAgentCommand('rm -rf x\nclaude')).toBe('wrapper claude');
    expect(s.setAgentCommand('')).toBe('wrapper claude');
    expect(s.setAgentCommand(42)).toBe('wrapper claude');
    expect(JSON.parse(readFileSync(file, 'utf8')).agentCommand).toBe('wrapper claude');
    expect(cleanAgentCommand('x'.repeat(201))).toBeNull();
  });
});

describe('hooksInstalled', () => {
  it('follows install and uninstall', async () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'codereviewer-hooks-'));
    expect(await hooksInstalled(repo)).toBe(false);
    // what `installHooks` writes (it needs the built hook script, which tests do not have)
    mkdirSync(path.join(repo, '.claude'));
    writeFileSync(path.join(repo, '.claude', 'settings.local.json'), JSON.stringify(mergeHooks({ model: 'x' }, 'node "hook.js" --codereviewer-hook')));
    expect(await hooksInstalled(repo)).toBe(true);
    await uninstallHooks(repo);
    expect(await hooksInstalled(repo)).toBe(false);
  });
});

describe('codereviewer <folder>', () => {
  it('opens the app, unless something only the browser can show is asked for', () => {
    expect(needsBrowser({ open: true })).toBe(false);
    for (const o of [{ browser: true }, { classic: true }, { base: 'main' }, { head: 'x' }, { pr: '3' }, { port: '4870' }, { open: false }]) {
      expect(needsBrowser(o)).toBe(true);
    }
  });

  it('says so when the path is not a folder', async () => {
    await expect(launchDesktop('/nonexistent/project')).rejects.toThrow('is not a folder');
  });
});
