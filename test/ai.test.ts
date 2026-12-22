import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ClaudeClient, ClaudeError } from '../src/ai/claude';

/** Minimal stand-in for the Anthropic API so the streaming path runs without credentials. */
let server: http.Server;
let lastBody: any;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const key = req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, '');
      if (key !== 'good-key') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/v1/models/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' }));
        return;
      }
      lastBody = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'La PR aggiunge ' } });
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'un endpoint.' } });
      ev('content_block_stop', { index: 0 });
      ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } });
      ev('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  delete process.env.ANTHROPIC_BASE_URL;
});

describe('Claude client', () => {
  it('streams text and sends the expected request', async () => {
    const client = new ClaudeClient('good-key');
    await client.verify();
    let text = '';
    const result = await client.explain('explain this', { onText: (t) => (text += t) });
    expect(text).toBe('La PR aggiunge un endpoint.');
    expect(result.stopReason).toBe('end_turn');
    expect(lastBody).toMatchObject({
      model: 'claude-opus-5-5',
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
      fallbacks: 'default',
      stream: true,
    });
  });

  it('maps an invalid key to an auth error', async () => {
    const client = new ClaudeClient('bad-key');
    await expect(client.verify()).rejects.toSatisfy((e: unknown) => e instanceof ClaudeError && e.code === 'auth');
  });
});
