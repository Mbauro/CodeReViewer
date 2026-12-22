import type { FileChange } from './review.js';
import type { GraphEdge, ImpactSet, LiveFile, LiveRoute } from './live.js';

/** What to compare: a branch against a base branch, or a pull request. */
export type CompareSelection =
  | { kind: 'branch'; head: string; base: string; /** Include what is staged (only meaningful for the checked-out branch) */ staged?: boolean; uncommitted?: boolean }
  | { kind: 'pr'; number: number; /** Include every change on disk (only when this code is checked out); wins over `staged` */ uncommitted?: boolean };

export interface BranchOption { name: string; kind: 'local' | 'remote'; updatedAt: number }

export interface CompareRefs {
  repo: string;
  /** Checked-out branch, null when HEAD is detached */
  current: string | null;
  defaultBase: string;
  branches: BranchOption[];
  /** What the command line asked to open first */
  initial: CompareSelection;
}

export interface PullRequestOption {
  number: number; title: string; author: string; headRef: string; baseRef: string; draft: boolean; updatedAt: string; url: string;
}

/** A finished comparison, in the shape the project graph draws. */
export interface ComparisonView {
  /** Pass back as `c` to the diff, source, file, flow and AI endpoints */
  id: string;
  meta: { repo: string; baseRef: string; headRef: string; baseSha: string; headSha: string; title?: string; staged: boolean; pr?: number;
    /** Changes on disk not committed yet are part of the comparison */
    uncommitted: boolean;
    /** The code under review is the one on disk, so an agent can work on it */
    checkedOut: boolean;
  };
  files: LiveFile[];
  edges: GraphEdge[];
  routes: LiveRoute[];
  impact: ImpactSet;
  /** Changed files that are not analyzed source (docs, config...): shown as diffs only */
  others: FileChange[];
}
