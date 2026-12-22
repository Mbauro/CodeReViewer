// node-pty ships its macOS helper without the executable bit in some installs; without it no terminal can start.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const prebuilds = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../node_modules/node-pty/prebuilds');
if (existsSync(prebuilds)) {
  for (const dir of readdirSync(prebuilds)) {
    const helper = path.join(prebuilds, dir, 'spawn-helper');
    try { if (existsSync(helper)) chmodSync(helper, 0o755); } catch { /* not ours to change: the app reports it */ }
  }
}
