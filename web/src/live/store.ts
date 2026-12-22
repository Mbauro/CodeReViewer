import { useSyncExternalStore } from 'react';
import type { AgentInfo, LiveEvent, LiveState } from '../../../src/model/live';

export interface Pulse {
  /** Changes on every touch, so the animation restarts */
  n: number;
  agent?: AgentInfo;
}

export interface LiveStore {
  state: LiveState | null;
  connected: boolean;
  analyzing: boolean;
  error?: string;
  /** Last write seen per path */
  pulses: Record<string, Pulse>;
  lastTouch: { path: string; n: number } | null;
}

let touches = 0;

export function reduce(store: LiveStore, e: LiveEvent): LiveStore {
  switch (e.type) {
    case 'snapshot':
      return { ...store, state: e.state, analyzing: false, error: undefined };
    case 'touch': {
      const n = ++touches;
      return { ...store, pulses: { ...store.pulses, [e.path]: { n, agent: e.agent ?? store.pulses[e.path]?.agent } }, lastTouch: { path: e.path, n } };
    }
    case 'status':
      return { ...store, analyzing: e.analyzing, error: e.error };
    case 'run': {
      if (!store.state) return store;
      const fresh = store.state.run?.id !== e.run.id;
      return { ...store, state: { ...store.state, run: e.run, runLog: fresh ? [] : store.state.runLog } };
    }
    case 'runOutput': {
      if (!store.state || store.state.run?.id !== e.runId) return store;
      return { ...store, state: { ...store.state, runLog: [...(store.state.runLog ?? []), e.line].slice(-300) } };
    }
    case 'agent': {
      if (!store.state) return store;
      return { ...store, state: { ...store.state, timeline: store.state.timeline.map((t) => (t.rev === e.rev ? { ...t, agent: e.agent } : t)) } };
    }
    case 'delta': {
      const s = store.state;
      if (!s || e.rev <= s.rev) return store; // already contained in a snapshot
      const files = new Map(s.files.map((f) => [f.path, f]));
      for (const p of e.removedFiles) files.delete(p);
      for (const f of e.files) files.set(f.path, f);
      const edges = new Map(s.edges.map((x) => [x.id, x]));
      for (const id of e.edges.remove) edges.delete(id);
      for (const x of e.edges.upsert) edges.set(x.id, x);
      return {
        ...store,
        state: {
          ...s, rev: e.rev, routes: e.routes, impact: e.impact,
          files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
          edges: [...edges.values()],
          timeline: [...s.timeline, e.entry].slice(-500),
        },
      };
    }
  }
}

let store: LiveStore = { state: null, connected: false, analyzing: false, pulses: {}, lastTouch: null };
const listeners = new Set<() => void>();
let source: EventSource | null = null;

function set(next: LiveStore) {
  if (next === store) return;
  store = next;
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  if (!source) {
    // EventSource reconnects by itself; every connection starts with a full snapshot
    source = new EventSource('/api/live/events');
    source.onopen = () => set({ ...store, connected: true });
    source.onerror = () => set({ ...store, connected: false });
    source.onmessage = (m) => set(reduce(store, JSON.parse(m.data) as LiveEvent));
  }
  return () => { listeners.delete(fn); };
}

export function useLiveStore(): LiveStore {
  return useSyncExternalStore(subscribe, () => store);
}
