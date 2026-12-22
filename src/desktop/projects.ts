import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_AGENT_COMMAND = 'claude';
const MAX_RECENT = 10;

interface Stored {
  recent: string[];
  agentCommand: string;
}

/** A command line to type into a terminal: one line, not empty, of reasonable length; anything else gives null. */
export function cleanAgentCommand(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cmd = raw.trim();
  // eslint-disable-next-line no-control-regex
  return cmd && cmd.length <= 200 && !/[\u0000-\u001f\u007f]/.test(cmd) ? cmd : null;
}

/** Recent projects and preferences of the desktop app, kept in one JSON file of the user's app data folder. */
export class DesktopSettings {
  private data: Stored;

  constructor(private file: string) {
    this.data = { recent: [], agentCommand: DEFAULT_AGENT_COMMAND };
    this.load();
  }

  /** Reads the file again: another copy of the app may have written it. */
  private load() {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Stored>;
      if (Array.isArray(raw.recent)) this.data.recent = raw.recent.filter((p): p is string => typeof p === 'string').slice(0, MAX_RECENT);
      this.data.agentCommand = cleanAgentCommand(raw.agentCommand) ?? this.data.agentCommand;
    } catch { /* first run, or an unreadable file: keep what we have */ }
  }

  /** Most recent first; folders that no longer exist are left out. */
  get recent(): string[] {
    return this.data.recent.filter((p) => existsSync(p));
  }

  get agentCommand(): string { return this.data.agentCommand; }

  addRecent(dir: string) {
    const abs = path.resolve(dir);
    this.load();
    this.data.recent = [abs, ...this.data.recent.filter((p) => p !== abs)].slice(0, MAX_RECENT);
    this.save();
  }

  clearRecent() {
    this.load();
    this.data.recent = [];
    this.save();
  }

  /** Returns the command now in use (unchanged if the given one is not acceptable). */
  setAgentCommand(raw: unknown): string {
    const cmd = cleanAgentCommand(raw);
    if (cmd) { this.load(); this.data.agentCommand = cmd; this.save(); }
    return this.data.agentCommand;
  }

  private save() {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.data, null, 2) + '\n');
    } catch { /* preferences are a convenience: never fail the app for them */ }
  }
}
