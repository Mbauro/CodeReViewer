import path from 'node:path';
import { watch } from 'chokidar';
import { IGNORED_DIRS } from '../languages/nodejs/project.js';

/** Reports every written, created or deleted path under `root` (repo-relative), skipping dependency and build folders. */
export function watchTree(root: string, onChange: (file: string) => void): { ready: Promise<void>; close: () => Promise<void> } {
  const watcher = watch(root, {
    ignoreInitial: true,
    atomic: true,
    awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
    ignored: (p) => {
      const rel = path.relative(root, p);
      return rel !== '' && rel.split(path.sep).some((part) => IGNORED_DIRS.has(part) || (part.startsWith('.') && part.length > 1));
    },
  });
  watcher.on('all', (event, p) => {
    if (event === 'add' || event === 'change' || event === 'unlink') onChange(path.relative(root, p).split(path.sep).join('/'));
  });
  return {
    ready: new Promise((resolve) => watcher.once('ready', () => resolve())),
    close: () => watcher.close(),
  };
}
