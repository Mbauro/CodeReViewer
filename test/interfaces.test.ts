import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeNode } from '../src/languages/nodejs/index';
import { compareEdges, compareSymbols } from '../src/analysis/compare';
import { classDiagramForFile } from '../src/diagrams/classDiagram';

function project(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'codereviewer-itf-'));
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), content);
  }
  return dir;
}

const PORTS = `
export type State = 'a' | 'b';
export interface RequestAnalytics {
  controlInvoked: (name: string, type: 'button' | 'form') => void
  resultEmpty(): void
  settingUpdateFailed?: (state: State, version: string) => void
  readonly id: string
}
export interface NotificationAnalytics extends RequestAnalytics {
  notificationExposed: (botUserId: number, contents: readonly string[]) => void
}
export abstract class Base {
  abstract run(x: number): void
  helper() { return 1 }
}
`;
const ADAPTER = `
import type { NotificationAnalytics } from './ports.js';
export class UefAnalytics implements NotificationAnalytics {
  readonly id = 'x';
  controlInvoked(name: string, type: 'button' | 'form') {}
  resultEmpty() {}
  notificationExposed(botUserId: number, contents: readonly string[]) {}
}
export function notify(a: NotificationAnalytics) { a.notificationExposed(1, []); }
`;

describe('interfaces and abstract members', () => {
  it('extracts interface members (function-typed properties become abstract methods)', async () => {
    const m = await analyzeNode(project({ 'src/ports.ts': PORTS, 'src/adapter.ts': ADAPTER }));
    const sig = (id: string) => [m.symbols[id]?.kind, m.symbols[id]?.signature, m.symbols[id]?.isAbstract];
    expect(sig('src/ports.ts#RequestAnalytics.controlInvoked')).toEqual(['method', "controlInvoked(name: string, type: 'button' | 'form') void", true]);
    expect(sig('src/ports.ts#RequestAnalytics.resultEmpty')).toEqual(['method', 'resultEmpty() void', true]);
    expect(sig('src/ports.ts#RequestAnalytics.settingUpdateFailed')).toEqual(['method', 'settingUpdateFailed?(state: State, version: string) void', true]);
    expect(sig('src/ports.ts#RequestAnalytics.id')).toEqual(['property', 'id: string', undefined]);
    expect(sig('src/ports.ts#Base.run')).toEqual(['method', 'run(x: number) void', true]);
    expect(sig('src/ports.ts#Base.helper')[2]).toBe(false);
  });

  it('links implements / extends and calls through the interface', async () => {
    const m = await analyzeNode(project({ 'src/ports.ts': PORTS, 'src/adapter.ts': ADAPTER }));
    const edges = m.edges.filter((e) => e.kind !== 'import').map((e) => `${e.kind} ${e.from} -> ${e.to}`);
    expect(edges).toEqual(expect.arrayContaining([
      'implements src/adapter.ts#UefAnalytics -> src/ports.ts#NotificationAnalytics',
      'extends src/ports.ts#NotificationAnalytics -> src/ports.ts#RequestAnalytics',
      'call src/adapter.ts#notify -> src/ports.ts#NotificationAnalytics.notificationExposed',
    ]));
  });

  it('renders abstract members and realization arrows in the UML diagram', async () => {
    const m = await analyzeNode(project({ 'src/ports.ts': PORTS, 'src/adapter.ts': ADAPTER }));
    const symbols = compareSymbols(m, m);
    const edges = compareEdges(m, m);
    const d = classDiagramForFile('src/ports.ts', symbols, edges);
    expect(d.code).toContain("+controlInvoked(name: string, type: 'button' | 'form')*");
    expect(d.code).toContain('C_src_ports_ts_NotificationAnalytics --|> C_src_ports_ts_RequestAnalytics');
    expect(d.code).toContain('C_src_adapter_ts_UefAnalytics ..|> C_src_ports_ts_NotificationAnalytics');
    expect(d.elements.find((e) => e.entityId === 'src/ports.ts#RequestAnalytics.resultEmpty')?.match).toBe('+resultEmpty()');
  });
});
