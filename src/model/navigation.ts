/** A place in the code a click on a name can lead to. */
export interface CodeLocation {
  /** Repo-relative, posix */
  path: string;
  /** 1-based */
  line: number;
  /** 0-based */
  column: number;
  /** The line itself, trimmed */
  preview: string;
}

/** Result of a "go to" on a name: its declaration, or (asked on the declaration) its implementations, else its uses. */
export interface CodeNavigation {
  kind: 'definition' | 'implementation' | 'usage';
  /** More than one is a choice for the user; none (uses only) means the name is declared but never used */
  targets: CodeLocation[];
}
