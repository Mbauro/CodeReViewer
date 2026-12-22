import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export function makeFixtureRepo(): string {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), 'codereviewer-test-')), 'repo');
  execFileSync('bash', [path.resolve(__dirname, 'fixtures/make-fastify-repo.sh'), dir], { stdio: 'ignore' });
  return dir;
}
