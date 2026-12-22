/**
 * Language-agnostic project model. Every language adapter produces a ProjectModel
 * for a snapshot of the repository; the analysis layer compares two of them.
 */

export type ChangeStatus = 'added' | 'removed' | 'modified' | 'unchanged';

export interface LineRange {
  start: number; // 1-based, inclusive
  end: number;
}

export type SymbolKind = 'class' | 'interface' | 'function' | 'method' | 'property' | 'constructor';

export interface CodeSymbol {
  /** Stable id: `<file>#<Name>` or `<file>#<Class>.<member>` */
  id: string;
  file: string;
  name: string;
  kind: SymbolKind;
  /** Owning class id for members */
  parent?: string;
  /** Human-readable signature, e.g. `getUser(id: string)` */
  signature: string;
  visibility?: 'public' | 'private' | 'protected';
  isStatic?: boolean;
  /** Abstract class member or interface member (no implementation) */
  isAbstract?: boolean;
  isAsync?: boolean;
  exported?: boolean;
  range: LineRange;
  /** Hash of the normalized source text, used to detect modifications */
  hash: string;
}

export interface ModuleInfo {
  file: string; // repo-relative, posix
  language: string;
  hash: string;
}

export type EdgeKind = 'import' | 'call' | 'implements' | 'extends';

/** A branch, loop or `catch` written around a call: the call only runs when the block does. */
export interface CallBlock {
  kind: 'if' | 'loop' | 'catch';
  /** Line where the statement starts (the first `if` of an `else if` chain, the `switch` of a `case`) */
  line: number;
  /** For `if`: which branch of the statement, in source order */
  branch?: number;
  /** The condition, as written (shortened) */
  text: string;
  /** For `if`: the final `else` (or `default`) branch */
  last?: boolean;
}

export interface Edge {
  kind: EdgeKind;
  /** import: file -> file. call: symbol id -> symbol id. implements/extends: type id -> type id */
  from: string;
  to: string;
  /** For calls: line of the call site (in `from`'s file) */
  line?: number;
  /** For calls: the blocks the call sits in, outermost first; absent when the caller always makes it */
  blocks?: CallBlock[];
  /** For calls: the result is thrown (`throw new X()`) */
  throws?: boolean;
  /** For calls: from a member of an interface or abstract class to a function that implements it */
  dispatch?: boolean;
}

export interface Route {
  /** `METHOD /full/path` */
  id: string;
  method: string;
  path: string;
  file: string;
  line: number;
  framework: string;
  /** Symbol id of the handler (named or synthesized for inline handlers) */
  handler?: string;
}

export interface HttpClientCall {
  /** Enclosing symbol id (function/method) or `<file>#<module>` */
  from: string;
  file: string;
  line: number;
  method: string;
  /** Normalized path pattern, e.g. `/api/users/*` */
  pathPattern: string;
  /** Raw url expression as written */
  raw: string;
  library: string;
}

/**
 * A piece of a file that can change on its own: a top-level declaration (`<file>#<name>`), a method of a class
 * (`<file>#<Class>.<member>`; the class id then stands for the rest of the class), or the module-level code
 * (`<file>#<module>`).
 */
export interface CodeUnit {
  file: string;
  hash: string;
  /** Ids of the units of the project this one refers to by name */
  uses: string[];
  range: LineRange;
}

export interface ProjectModel {
  language: string;
  /** Finer-grained than `symbols` (also types, enums, constants, module code), used to follow a change to its users */
  refs: Record<string, CodeUnit>;
  modules: Record<string, ModuleInfo>;
  symbols: Record<string, CodeSymbol>;
  edges: Edge[];
  routes: Route[];
  httpCalls: HttpClientCall[];
}

export function emptyModel(language: string): ProjectModel {
  return { language, refs: {}, modules: {}, symbols: {}, edges: [], routes: [], httpCalls: [] };
}
