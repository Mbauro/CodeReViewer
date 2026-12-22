import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Where a running live session publishes its port and token for the hook command (user-private). */
export function registryFile(root: string): string {
  return path.join(tmpdir(), 'codereviewer', `${createHash('sha1').update(path.resolve(root)).digest('hex')}.json`);
}

export function publishSession(root: string, info: { port: number; token: string }): () => void {
  const file = registryFile(root);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ ...info, pid: process.pid }), { mode: 0o600 });
  return () => rmSync(file, { force: true });
}
