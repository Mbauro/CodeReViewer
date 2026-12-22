import type { ChangeStatus, EdgeKind, SymbolKind } from './types.js';
import type { AgentRun, RunLine } from './proposal.js';

/** A source file of the watched project, compared with the session baseline. */
export interface LiveFile {
  path: string;
  /** Directory, posix; '.' for the project root */
  folder: string;
  status: ChangeStatus;
  additions: number;
  deletions: number;
  /** Symbols that differ from the baseline */
  symbols: Array<{ id: string; name: string; kind: SymbolKind; status: ChangeStatus }>;
}

/** File-level dependency: every import, call and inheritance between two files, merged; `http` when one calls an endpoint of the other. */
export interface GraphEdge {
  /** `<from>-><to>` */
  id: string;
  from: string;
  to: string;
  kinds: Array<EdgeKind | 'http'>;
  status: ChangeStatus;
}

/** What depends on a change: entity -> number of hops from the nearest changed entity (0 = changed itself). */
export interface ImpactSet {
  maxDepth: number;
  files: Record<string, number>;
  symbols: Record<string, number>;
  routes: Record<string, number>;
}

export interface AgentInfo {
  tool: string;
  sessionId: string;
  phase: 'pre' | 'post';
}

/** One step of the session: the files written in one burst and what they affected. */
export interface TimelineEntry {
  rev: number;
  at: string;
  /** Paths written in this step (may include non-source files) */
  touched: string[];
  agent?: AgentInfo;
  /** Set when git itself rewrote the tree in this step (e.g. `checkout: moving from main to feature`): those files became the new reference */
  git?: string;
  /** Status of every file that differed from the baseline at this step */
  changed: Record<string, ChangeStatus>;
  /** Impact of this step alone */
  impact: ImpactSet;
}

export interface LiveRoute {
  id: string;
  status: ChangeStatus;
  file: string;
}

export interface LiveState {
  rev: number;
  root: string;
  startedAt: string;
  files: LiveFile[];
  edges: GraphEdge[];
  routes: LiveRoute[];
  /** Impact of everything changed since the baseline */
  impact: ImpactSet;
  timeline: TimelineEntry[];
  /** Latest run of the agent on a proposal confirmed in the UI, with the tail of its output */
  run?: AgentRun;
  runLog?: RunLine[];
}

export type LiveEvent =
  | { type: 'snapshot'; state: LiveState }
  /** A path is being written: sent before analysis so the UI can react at once. */
  | { type: 'touch'; path: string; at: string; agent?: AgentInfo }
  | {
      type: 'delta'; rev: number; files: LiveFile[]; removedFiles: string[];
      edges: { upsert: GraphEdge[]; remove: string[] }; routes: LiveRoute[]; impact: ImpactSet; entry: TimelineEntry;
    }
  /** A hook arrived after its step was published. */
  | { type: 'agent'; rev: number; agent: AgentInfo }
  | { type: 'status'; analyzing: boolean; error?: string }
  | { type: 'run'; run: AgentRun }
  | { type: 'runOutput'; runId: string; line: RunLine };

export const EMPTY_IMPACT: ImpactSet = { maxDepth: 0, files: {}, symbols: {}, routes: {} };
