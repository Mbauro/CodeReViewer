#!/usr/bin/env node
/**
 * Claude Code hook command: forwards the tool call it receives on stdin to the live session watching this project.
 * Only Node builtins, so it starts fast; it never prints and always exits 0, so it cannot affect the agent.
 */
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { registryFile } from './live/registry.js';

function findSession(start: string): { port: number; token: string } | null {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    try {
      return JSON.parse(readFileSync(registryFile(dir), 'utf8'));
    } catch { /* no session for this directory */ }
    if (dir === path.dirname(dir)) return null;
  }
}

try {
  const body = readFileSync(0, 'utf8');
  const payload = JSON.parse(body) as { cwd?: string };
  const session = findSession(process.env.CLAUDE_PROJECT_DIR ?? payload.cwd ?? process.cwd());
  if (session) {
    const req = request({
      host: '127.0.0.1', port: session.port, path: '/api/live/hook', method: 'POST', timeout: 300,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-codereviewer-token': session.token },
    }, (res) => res.resume());
    req.on('timeout', () => req.destroy());
    req.on('error', () => {});
    req.end(body);
  }
} catch { /* never disturb the agent */ }
