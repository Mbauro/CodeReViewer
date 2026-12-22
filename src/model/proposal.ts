/**
 * Changes the user draws on the graph (of a live session or of a review) and hands to the agent. Paths are repo-relative, posix; they may name a
 * file that exists or one introduced by an `addFile` of the same proposal.
 */
export type ProposalOp =
  | { id: string; kind: 'renameFile'; path: string; to: string }
  /** `symbolId` as in the project model: `<file>#<Name>` or `<file>#<Class>.<member>`; `to` is the new bare name */
  | { id: string; kind: 'renameSymbol'; symbolId: string; to: string }
  | { id: string; kind: 'addFile'; path: string; description?: string }
  | {
      id: string; kind: 'addSymbol'; file: string; name: string; symbolKind: 'function' | 'method' | 'class';
      /** Name of the owning class (in `file`), required for methods */
      parent?: string;
      signature?: string;
      /** What it must do */
      description: string;
    }
  /** Code typed by the user in a file: the text it started from and the text wanted */
  | { id: string; kind: 'editFile'; path: string; original: string; content: string }
  /** `from` must come to use `to` */
  | { id: string; kind: 'addEdge'; from: string; to: string; note?: string };

/** What a code edit changes, for the user to check before sending it. */
export interface CodeEditSummary {
  patch: string;
  additions: number;
  deletions: number;
  symbols: Array<{ name: string; status: 'added' | 'modified' | 'removed' }>;
}

export interface Proposal {
  ops: ProposalOp[];
  /** Free text for the agent */
  note?: string;
}

/** One execution of the agent on a confirmed proposal. */
export interface AgentRun {
  id: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  endedAt?: string;
  /** Claude Code session of the run */
  sessionId?: string;
  ops: ProposalOp[];
  /** Ids of the operations that are visible in the code by now */
  done: string[];
  /** Revision of the live session when the run started */
  fromRev: number;
  error?: string;
  costUsd?: number;
}

export interface RunLine {
  kind: 'text' | 'tool';
  text: string;
}
