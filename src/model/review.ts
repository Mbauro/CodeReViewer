import type { ChangeStatus, CodeSymbol, Edge, HttpClientCall, Route } from './types.js';
import type { FileDiff } from '../git/diff.js';

export type Side = 'base' | 'head';

export interface SymbolChange {
  id: string;
  status: ChangeStatus;
  base?: CodeSymbol;
  head?: CodeSymbol;
}

export interface EdgeChange extends Edge {
  status: ChangeStatus;
}

export interface RouteChange {
  id: string;
  status: ChangeStatus;
  base?: Route;
  head?: Route;
  clients: { base: HttpClientCall[]; head: HttpClientCall[] };
}

/** An element of a rendered diagram the UI can color and make clickable. */
export interface DiagramElement {
  /** Mermaid kind of element, guides how the UI finds it in the SVG */
  type: 'node' | 'member' | 'message' | 'class';
  /** Text to look for in the SVG */
  match: string;
  /** For members: the class node name that contains it */
  container?: string;
  status: ChangeStatus;
  entityId?: string;
  file?: string;
  side?: Side;
  line?: number;
  /** Sequence message of a function whose own calls are hidden (or were opened on request): clicking it toggles them */
  toggle?: { id: string; open: boolean };
}

export interface Diagram {
  kind: 'flowchart' | 'classDiagram' | 'sequenceDiagram';
  code: string;
  elements: DiagramElement[];
}

export interface FileChange extends Omit<FileDiff, 'patch'> {
  supported: boolean;
}

/** One call of an endpoint flow, as a line of an indented list. */
export interface FlowRow {
  name: string;
  file?: string;
  line?: number;
  /** 0 = the client making the request, 1 = the handler, then its calls */
  depth: number;
  status: ChangeStatus;
  /** The call happens only then (`if …`, `for each …`, `on error`) */
  when?: string;
}

export interface FlowView {
  routeId: string;
  status: ChangeStatus;
  before?: Diagram;
  after?: Diagram;
  /** The same flows as lists of calls; a side is missing when the endpoint does not exist there */
  rows: { before?: FlowRow[]; after?: FlowRow[] };
}

/** Calls made from one function, as a sequence diagram (see `buildFunctionFlow`). */
export interface FunctionFlowView {
  symbol: { id: string; name: string; file: string; line: number };
  side: Side;
  diagram: Diagram;
  depth: number;
  /** Calls of the project found from the function and drawn */
  calls: number;
  /** Calls left out because the diagram was full */
  omitted: number;
}

export interface ReviewData {
  meta: {
    repo: string;
    baseRef: string;
    headRef: string;
    baseSha: string;
    headSha: string;
    title?: string;
    language: string;
    generatedAt: string;
  };
  files: FileChange[];
  symbols: SymbolChange[];
  edges: EdgeChange[];
  routes: RouteChange[];
  stats: Record<ChangeStatus, number>;
  diagrams: {
    moduleGraph: Diagram;
    callGraph: Diagram;
    files: Record<string, Diagram>;
    flows: FlowView[];
  };
}
