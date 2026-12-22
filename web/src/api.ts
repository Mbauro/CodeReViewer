import type { Diagram, FlowView, FunctionFlowView, ReviewData, SymbolChange } from '../../src/model/review';
import type { CodeNavigation } from '../../src/model/navigation';
import type { CodeSymbol } from '../../src/model/types';
import type { AgentRun, CodeEditSummary, Proposal, RunLine } from '../../src/model/proposal';
import type { ComparisonView, CompareRefs, CompareSelection, PullRequestOption } from '../../src/model/compare';

export type { ReviewData };
export type Target = { kind: 'pr' } | { kind: 'file'; path: string } | { kind: 'flow'; routeId: string };

export interface AiStatus {
  configured: boolean;
  model: string;
  source: 'env' | 'ui' | null;
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

const post = (url: string, body: unknown, method = 'POST') =>
  fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** When browsing a repository: the comparison every request is about (so a late answer never belongs to another one). */
let comparison: string | undefined;
const c = () => (comparison ? `&c=${encodeURIComponent(comparison)}` : '');

export const api = {
  mode: () => fetch('/api/mode').then((r) => json<{ mode: 'review' | 'live' | 'compare' }>(r)),
  compareRefs: () => fetch('/api/compare/refs').then((r) => json<CompareRefs>(r)),
  pullRequests: () => fetch('/api/compare/prs').then((r) => json<PullRequestOption[]>(r)),
  async select(sel: CompareSelection): Promise<ComparisonView> {
    const view = await post('/api/compare/select', sel).then((r) => json<ComparisonView>(r));
    comparison = view.id;
    return view;
  },
  liveFile: (path: string) => fetch(`/api/live/file?path=${encodeURIComponent(path)}${c()}`).then((r) => json<{ symbols: SymbolChange[]; uml: Diagram; all?: CodeSymbol[] }>(r)),
  describeEdit: (path: string, original: string, content: string) => post('/api/edit/describe', { path, original, content }).then((r) => json<CodeEditSummary>(r)),
  proposalPreview: (p: Proposal) => post('/api/live/proposal/preview', { ...p, c: comparison }).then((r) => json<{ prompt: string; chars: number }>(r)),
  submitProposal: (p: Proposal) => post('/api/live/proposal', { ...p, c: comparison }).then((r) => json<AgentRun>(r)),
  /** The last run on the comparison on screen (a live session sends its own as events) */
  run: () => fetch(`/api/live/run?${c()}`).then((r) => json<{ run?: AgentRun; log: RunLine[] }>(r)),
  stopRun: () => post('/api/live/run/stop', { c: comparison }).then((r) => json<{ ok: boolean }>(r)),
  liveFlow: (routeId: string) => fetch(`/api/live/flow?routeId=${encodeURIComponent(routeId)}${c()}`).then((r) => json<FlowView>(r)),
  /** Calls made from a function: the one around a line of a file, or the one with a given id. */
  functionFlow: (at: { id: string } | { path: string; line: number }, side: 'base' | 'head', depth: number, expanded: string[]) => {
    const where = 'id' in at ? `id=${encodeURIComponent(at.id)}` : `path=${encodeURIComponent(at.path)}&line=${at.line}`;
    return fetch(`/api/flow/function?${where}&side=${side}&depth=${depth}&expand=${encodeURIComponent(JSON.stringify(expanded))}${c()}`).then((r) => json<FunctionFlowView>(r));
  },
  review: () => fetch('/api/review').then((r) => json<ReviewData>(r)),
  diff: (path: string, full = false) =>
    fetch(`/api/diff?path=${encodeURIComponent(path)}${full ? '&full=1' : ''}${c()}`).then((r) => json<{ path: string; patch: string }>(r)),
  source: (path: string, side: 'base' | 'head') =>
    fetch(`/api/source?path=${encodeURIComponent(path)}&side=${side}${c()}`).then((r) => json<{ path: string; content: string }>(r)),
  /**
   * Where a click on the name at a position (1-based line, 0-based column) leads: its declaration, or from the
   * declaration its implementations, else its uses. Rejects when the name is not declared in the project.
   */
  navigation: (path: string, side: 'base' | 'head', line: number, col: number) =>
    fetch(`/api/definition?path=${encodeURIComponent(path)}&side=${side}&line=${line}&col=${col}${c()}`).then((r) => json<CodeNavigation & { side: 'base' | 'head' }>(r)),
  aiStatus: () => fetch('/api/ai/status').then((r) => json<AiStatus>(r)),
  setKey: (apiKey: string) => post('/api/ai/key', { apiKey }).then((r) => json<AiStatus>(r)),
  clearKey: () => post('/api/ai/key', {}, 'DELETE').then((r) => json<AiStatus>(r)),
  preview: (target: Target, language: string) =>
    post('/api/ai/preview', { target, language, c: comparison }).then((r) => json<{ prompt: string; chars: number; destination: string; model: string }>(r)),

  /** Streams an explanation over SSE (POST, so parsed manually). */
  async explain(target: Target, language: string, refresh: boolean, onText: (t: string) => void, signal: AbortSignal): Promise<void> {
    const res = await fetch('/api/ai/explain', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, language, refresh, c: comparison }), signal,
    });
    if (!res.ok || !res.body) await json(res);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const event = raw.match(/^event: (.*)$/m)?.[1];
        const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? 'null');
        if (event === 'text') onText(data as string);
        else if (event === 'error') throw new Error((data as { message: string }).message);
      }
    }
  },
};
