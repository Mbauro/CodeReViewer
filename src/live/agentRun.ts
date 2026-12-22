import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AgentRun, RunLine } from '../model/proposal.js';

export interface AgentHandlers {
  onSession: (sessionId: string) => void;
  onOutput: (line: RunLine) => void;
  onEnd: (result: Pick<AgentRun, 'status' | 'error' | 'costUsd'>) => void;
}

const MAX_LINE = 2000;
const clip = (s: string) => (s.length > MAX_LINE ? `${s.slice(0, MAX_LINE)}…` : s);

/** One line for a tool call: its name and the argument that says what it is about. */
function toolLine(name: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const arg = [i.file_path, i.notebook_path, i.command, i.pattern, i.path, i.description].find((v): v is string => typeof v === 'string' && v !== '');
  return arg ? `${name} ${arg.split('\n')[0]}` : name;
}

/**
 * Runs Claude Code non-interactively in `root` with `prompt` on stdin and reports its progress. File edits are
 * accepted without asking; anything else follows the permissions already configured for the project.
 */
export function startAgent(root: string, prompt: string, resume: string | undefined, h: AgentHandlers): { stop: () => void } {
  const bin = process.env.CODEREVIEWER_CLAUDE_BIN || 'claude';
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', ...(resume ? ['--resume', resume] : [])];
  const child = spawn(bin, args, { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });

  let ended = false;
  let stopped = false;
  let result: Pick<AgentRun, 'status' | 'error' | 'costUsd'> | null = null;
  let stderr = '';
  const end = (r: Pick<AgentRun, 'status' | 'error' | 'costUsd'>) => {
    if (ended) return;
    ended = true;
    h.onEnd(stopped ? { ...r, status: 'stopped', error: undefined } : r);
  };

  child.on('error', (err: NodeJS.ErrnoException) => end({
    status: 'failed',
    error: err.code === 'ENOENT' ? `Claude Code not found (\`${bin}\`): install it or set CODEREVIEWER_CLAUDE_BIN.` : err.message,
  }));
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  child.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });

  createInterface({ input: child.stdout }).on('line', (raw) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'system' && msg.subtype === 'init' && typeof msg.session_id === 'string') h.onSession(msg.session_id);
    else if (msg.type === 'assistant') {
      const content = (msg.message as { content?: unknown } | undefined)?.content;
      for (const block of Array.isArray(content) ? (content as Array<Record<string, unknown>>) : []) {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) h.onOutput({ kind: 'text', text: clip(block.text.trim()) });
        else if (block.type === 'tool_use' && typeof block.name === 'string') h.onOutput({ kind: 'tool', text: clip(toolLine(block.name, block.input)) });
      }
    } else if (msg.type === 'result') {
      const failed = msg.is_error === true || (typeof msg.subtype === 'string' && msg.subtype !== 'success');
      result = {
        status: failed ? 'failed' : 'done',
        error: failed ? (typeof msg.result === 'string' && msg.result ? clip(msg.result) : String(msg.subtype ?? 'error')) : undefined,
        costUsd: typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : undefined,
      };
    }
  });

  child.on('close', (code) => end(result ?? (code === 0
    ? { status: 'done' }
    : { status: 'failed', error: stderr.trim() || `Claude Code exited with code ${code}` })));

  return {
    stop: () => {
      if (ended) return;
      stopped = true;
      child.kill('SIGTERM');
    },
  };
}
