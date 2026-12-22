import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentInfo } from '../model/live.js';

/** A Claude Code tool call reported by the hook command. */
export interface HookEvent extends AgentInfo {
  /** Repo-relative paths the tool writes; empty for tools like Bash whose effects are unknown */
  paths: string[];
  at: number;
}

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const HOOK_MATCHER = 'Edit|Write|MultiEdit|NotebookEdit|Bash';
const HOOK_EVENTS = ['PreToolUse', 'PostToolUse'] as const;
/** Marks the entries this tool owns in a settings file. */
const MARKER = '--codereviewer-hook';

/** Reads the JSON Claude Code passes to PreToolUse / PostToolUse hooks. Unknown shapes give null. */
export function parseHookPayload(raw: unknown, root: string, now = Date.now()): HookEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const phase = o.hook_event_name === 'PreToolUse' ? 'pre' : o.hook_event_name === 'PostToolUse' ? 'post' : null;
  if (!phase || typeof o.tool_name !== 'string') return null;
  const input = (o.tool_input && typeof o.tool_input === 'object' ? o.tool_input : {}) as Record<string, unknown>;
  const paths: string[] = [];
  if (FILE_TOOLS.has(o.tool_name)) {
    const file = [input.file_path, input.notebook_path].find((p): p is string => typeof p === 'string' && p !== '');
    if (file) {
      const abs = path.resolve(typeof o.cwd === 'string' ? o.cwd : root, file);
      if (abs.startsWith(root + path.sep)) paths.push(path.relative(root, abs).split(path.sep).join('/'));
    }
    if (!paths.length) return null; // a write outside the watched project
  }
  return { tool: o.tool_name, sessionId: typeof o.session_id === 'string' ? o.session_id : '', phase, paths, at: now };
}

function hookScript(): string {
  return fileURLToPath(new URL('../hook.js', import.meta.url));
}

interface HookGroup { matcher?: string; hooks?: Array<{ type?: string; command?: string; [k: string]: unknown }>; [k: string]: unknown }
type Settings = { hooks?: Record<string, HookGroup[]>; [k: string]: unknown };

const settingsPath = (repo: string) => path.join(repo, '.claude', 'settings.local.json');
const isOurs = (g: HookGroup) => (g.hooks ?? []).some((h) => typeof h.command === 'string' && h.command.includes(MARKER));

async function readSettings(file: string): Promise<Settings> {
  if (!existsSync(file)) return {};
  const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed as Settings;
}

/** Settings with this tool's hook entries removed and, if `command` is given, added again. Other entries are kept. */
export function mergeHooks(settings: Settings, command: string | null): Settings {
  const hooks: Record<string, HookGroup[]> = { ...(settings.hooks ?? {}) };
  for (const event of HOOK_EVENTS) {
    const groups = (hooks[event] ?? []).filter((g) => !isOurs(g));
    if (command) groups.push({ matcher: HOOK_MATCHER, hooks: [{ type: 'command', command, async: true, timeout: 5 }] });
    if (groups.length) hooks[event] = groups; else delete hooks[event];
  }
  const out: Settings = { ...settings, hooks };
  if (!Object.keys(hooks).length) delete out.hooks;
  return out;
}

/** Adds the hook to the project's personal Claude Code settings. Safe to run twice. */
export async function installHooks(repo: string): Promise<string> {
  const script = hookScript();
  if (!existsSync(script)) throw new Error(`Hook script not found at ${script}. Run \`npm run build\` first.`);
  const file = settingsPath(repo);
  const next = mergeHooks(await readSettings(file), `node "${script}" ${MARKER}`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(next, null, 2) + '\n');
  return file;
}

/** Whether this tool's hook is in the project's personal Claude Code settings. */
export async function hooksInstalled(repo: string): Promise<boolean> {
  const hooks = (await readSettings(settingsPath(repo))).hooks ?? {};
  return HOOK_EVENTS.every((event) => (hooks[event] ?? []).some(isOurs));
}

export async function uninstallHooks(repo: string): Promise<string | null> {
  const file = settingsPath(repo);
  if (!existsSync(file)) return null;
  await writeFile(file, JSON.stringify(mergeHooks(await readSettings(file), null), null, 2) + '\n');
  return file;
}
