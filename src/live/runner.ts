import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { AgentRun, ProposalOp, RunLine } from '../model/proposal.js';
import { startAgent } from './agentRun.js';

const MAX_RUN_LOG = 300;

/** A proposal was confirmed while the agent is still working on the previous one. */
export class RunBusyError extends Error {}

/** Folders an agent started here is writing to: Live and Review of one project share the same files on disk */
const busy = new Set<string>();
const within = (a: string, b: string) => a === b || a.startsWith(b + path.sep);

export interface RunnerEvents {
  onRun?: (run: AgentRun) => void;
  onOutput?: (runId: string, line: RunLine) => void;
  /** Awaited between the end of the agent and the end of the run */
  settle?: () => Promise<void>;
}

/** Runs Claude Code on confirmed proposals, one at a time, continuing the same conversation. */
export class AgentRunner {
  run?: AgentRun;
  log: RunLine[] = [];
  private agent: { stop: () => void } | null = null;

  constructor(private root: string, private events: RunnerEvents = {}) {}

  start(prompt: string, ops: ProposalOp[], fromRev = 0): AgentRun {
    const root = realpathSync(this.root);
    if (this.run?.status === 'running' || [...busy].some((b) => within(b, root) || within(root, b))) {
      throw new RunBusyError('Claude Code is still working on the changes sent before to this project');
    }
    const id = randomBytes(8).toString('hex');
    // Later rounds continue the conversation of the previous one, so the agent remembers what it did
    const resume = this.run?.sessionId;
    this.log = [];
    busy.add(root);
    this.set({ id, status: 'running', startedAt: new Date().toISOString(), ops, done: [], fromRev });
    this.agent = startAgent(this.root, prompt, resume, {
      onSession: (sessionId) => this.set({ ...this.run!, sessionId }),
      onOutput: (line) => {
        this.log = [...this.log, line].slice(-MAX_RUN_LOG);
        this.events.onOutput?.(id, line);
      },
      onEnd: (result) => {
        this.agent = null;
        busy.delete(root);
        void (this.events.settle?.() ?? Promise.resolve()).catch(() => {}).then(() => this.set({ ...this.run!, ...result, endedAt: new Date().toISOString() }));
      },
    });
    return this.run!;
  }

  stop() {
    this.agent?.stop();
  }

  private set(run: AgentRun) {
    this.run = run;
    this.events.onRun?.(run);
  }
}
