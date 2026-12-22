import path from 'node:path';
import type { Node, Project } from 'ts-morph';
import type { ProjectModel } from '../../model/types.js';

export interface AnalysisContext {
  root: string;
  project: Project;
  model: ProjectModel;
  /** Declaration node -> symbol id (functions, methods, classes, inline route handlers) */
  nodeToId: Map<Node, string>;
}

export function relPath(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}
