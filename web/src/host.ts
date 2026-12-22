/**
 * Messages between the desktop window and the interfaces it frames. They only switch the mode shown and ask for two
 * commands of the File menu: the framed pages still have no access to the terminals or to the desktop bridge.
 */
export type LiveMode = 'live' | 'plan';
export type HostMessage = { app: 'codereviewer'; type: 'mode'; mode: LiveMode } | { app: 'codereviewer'; type: 'open-project' } | { app: 'codereviewer'; type: 'new-baseline' };

/** Shown inside the desktop window, which draws the navigation itself */
export const embedded = window.parent !== window;

const isMessage = (d: unknown): d is HostMessage => typeof d === 'object' && d !== null && (d as { app?: unknown }).app === 'codereviewer';

export function toHost(msg: HostMessage) {
  if (embedded) window.parent.postMessage(msg, '*');
}

/** Listens to one window only: the parent from a framed page, a frame from the desktop window. */
export function onMessageFrom(sender: () => Window | null | undefined, fn: (msg: HostMessage) => void): () => void {
  const listen = (e: MessageEvent) => { if (e.source && e.source === sender() && isMessage(e.data)) fn(e.data); };
  window.addEventListener('message', listen);
  return () => window.removeEventListener('message', listen);
}
