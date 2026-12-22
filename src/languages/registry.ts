import type { LanguageAdapter } from './adapter.js';
import { nodejsAdapter } from './nodejs/index.js';

const adapters: LanguageAdapter[] = [nodejsAdapter];

export function registerAdapter(adapter: LanguageAdapter): void {
  adapters.push(adapter);
}

export function allAdapters(): LanguageAdapter[] {
  return [...adapters];
}

export function getAdapter(id: string): LanguageAdapter | undefined {
  return adapters.find((a) => a.id === id);
}
