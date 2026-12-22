/** The part of node-pty this app uses; tests pass a fake. */
export interface PtyLike {
  onData(fn: (data: string) => void): unknown;
  onExit(fn: (e: { exitCode: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface PtySpawnOptions {
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
}

export type SpawnPty = (file: string, args: string[], opts: PtySpawnOptions) => PtyLike;

export const MAX_TERMINALS = 12;
const size = (n: unknown, fallback: number) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(2, Math.min(500, Math.floor(n))) : fallback);

/** Environment for a terminal: the app's own, without what Electron and npm added to it. */
export function shellEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || k.startsWith('npm_') || k.startsWith('ELECTRON_') || k === 'INIT_CWD' || k === 'NODE_ENV') continue;
    out[k] = v;
  }
  return { ...out, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
}

/** The login shells of one window, all started in the project folder. */
export class PtyManager {
  private ptys = new Map<number, PtyLike>();
  private nextId = 1;

  constructor(
    private spawn: SpawnPty,
    private cwd: string,
    private emit: { data(id: number, data: string): void; exit(id: number, exitCode: number): void },
    private env: NodeJS.ProcessEnv = process.env,
  ) {}

  get count(): number { return this.ptys.size; }

  create(opts: { cols?: unknown; rows?: unknown } = {}): number {
    if (this.ptys.size >= MAX_TERMINALS) throw new Error(`Troppi terminali aperti (massimo ${MAX_TERMINALS})`);
    const id = this.nextId++;
    const pty = this.spawn(this.env.SHELL || '/bin/zsh', ['-l'], {
      name: 'xterm-256color', cols: size(opts.cols, 80), rows: size(opts.rows, 24), cwd: this.cwd, env: shellEnv(this.env),
    });
    this.ptys.set(id, pty);
    pty.onData((data) => { if (this.ptys.get(id) === pty) this.emit.data(id, data); });
    pty.onExit(({ exitCode }) => {
      if (this.ptys.get(id) !== pty) return; // killed by us: nobody is listening any more
      this.ptys.delete(id);
      this.emit.exit(id, exitCode);
    });
    return id;
  }

  write(id: number, data: unknown) {
    if (typeof data === 'string') this.ptys.get(id)?.write(data);
  }

  resize(id: number, cols: unknown, rows: unknown) {
    const pty = this.ptys.get(id);
    if (!pty) return;
    try { pty.resize(size(cols, 80), size(rows, 24)); } catch { /* the shell exited meanwhile */ }
  }

  kill(id: number) {
    const pty = this.ptys.get(id);
    if (!pty) return;
    this.ptys.delete(id);
    try { pty.kill(); } catch { /* already gone */ }
  }

  killAll() {
    for (const id of [...this.ptys.keys()]) this.kill(id);
  }
}
