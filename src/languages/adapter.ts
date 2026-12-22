import type { ProjectModel } from '../model/types.js';

/**
 * Contract each supported language implements. Adding a language = adding an adapter
 * that maps its sources onto the language-agnostic ProjectModel.
 */
export interface LanguageAdapter {
  id: string;
  displayName: string;
  /** Extensions this adapter handles (used to decide which changed files it owns) */
  extensions: string[];
  /** Quick check: does this snapshot contain sources for this language? */
  detect(root: string): Promise<boolean>;
  /** Analyze the full snapshot rooted at `root`. Paths in the model are repo-relative posix. */
  analyze(root: string): Promise<ProjectModel>;
}
