import Anthropic from '@anthropic-ai/sdk';
import { SYSTEM_PROMPT } from './prompts.js';

export const CLAUDE_MODEL = 'claude-opus-5-5';

export interface StreamHandlers {
  onText: (text: string) => void;
  signal?: AbortSignal;
}

export interface ExplainResult {
  stopReason: string | null;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export class ClaudeError extends Error {
  constructor(message: string, readonly code: 'auth' | 'rate_limit' | 'bad_request' | 'api' | 'connection' | 'refusal') {
    super(message);
  }
}

/** Holds the API key in memory only. Never persisted, never logged. */
export class ClaudeClient {
  private client: Anthropic | null = null;

  constructor(apiKey?: string) {
    if (apiKey) this.setKey(apiKey);
  }

  setKey(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  clearKey() {
    this.client = null;
  }

  get configured(): boolean {
    return this.client !== null;
  }

  /** Cheap request to validate a key. */
  async verify(): Promise<void> {
    if (!this.client) throw new ClaudeError('No API key configured', 'auth');
    try {
      await this.client.models.retrieve(CLAUDE_MODEL);
    } catch (err) {
      throw mapError(err);
    }
  }

  async explain(prompt: string, handlers: StreamHandlers): Promise<ExplainResult> {
    if (!this.client) throw new ClaudeError('No API key configured', 'auth');
    try {
      const stream = this.client.beta.messages.stream(
        {
          model: CLAUDE_MODEL,
          max_tokens: 64000,
          thinking: { type: 'adaptive' },
          output_config: { effort: 'high' },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: prompt }],
        },
        { signal: handlers.signal },
      );
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') handlers.onText(event.delta.text);
      }
      const message = await stream.finalMessage();
      if (message.stop_reason === 'refusal') {
        throw new ClaudeError('Claude declined to answer this request.', 'refusal');
      }
      return {
        stopReason: message.stop_reason,
        model: message.model,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
      };
    } catch (err) {
      throw mapError(err);
    }
  }
}

function mapError(err: unknown): Error {
  if (err instanceof ClaudeError || err instanceof Anthropic.APIUserAbortError) return err;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new ClaudeError('Invalid or unauthorized Anthropic API key.', 'auth');
  }
  if (err instanceof Anthropic.RateLimitError) return new ClaudeError('Rate limited by the Anthropic API, retry shortly.', 'rate_limit');
  if (err instanceof Anthropic.BadRequestError) return new ClaudeError(`Bad request: ${err.message}`, 'bad_request');
  if (err instanceof Anthropic.APIConnectionError) return new ClaudeError('Could not reach the Anthropic API.', 'connection');
  if (err instanceof Anthropic.APIError) return new ClaudeError(`Anthropic API error ${err.status}: ${err.message}`, 'api');
  return err instanceof Error ? err : new Error(String(err));
}
