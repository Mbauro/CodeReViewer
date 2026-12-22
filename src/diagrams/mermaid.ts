import type { ChangeStatus } from '../model/types.js';

export const STATUS_STYLE: Record<ChangeStatus | 'context', { fill: string; stroke: string; text: string; rect: string }> = {
  added: { fill: '#dafbe1', stroke: '#1a7f37', text: '#116329', rect: 'rgba(46,160,67,0.18)' },
  removed: { fill: '#ffebe9', stroke: '#cf222e', text: '#a40e26', rect: 'rgba(248,81,73,0.18)' },
  modified: { fill: '#fff1e5', stroke: '#d1700a', text: '#953800', rect: 'rgba(210,153,34,0.22)' },
  unchanged: { fill: '#f6f8fa', stroke: '#8c959f', text: '#24292f', rect: 'rgba(0,0,0,0)' },
  context: { fill: '#ffffff', stroke: '#afb8c1', text: '#57606a', rect: 'rgba(0,0,0,0)' },
};

export const STATUS_MARK: Record<ChangeStatus, string> = { added: '+', removed: '−', modified: '~', unchanged: '' };

/** Text safe inside a quoted Mermaid label. */
export function q(text: string): string {
  return text.replace(/"/g, '#quot;').replace(/[<>]/g, (c) => (c === '<' ? '#lt;' : '#gt;'));
}

/** Text safe in a sequence message or class member. */
export function plain(text: string): string {
  return text.replace(/[;#{}"`]/g, ' ').replace(/[<>]/g, '~').replace(/\s+/g, ' ').trim();
}

/** A condition as written in the code, safe as the title of a sequence block. */
export function condition(text: string): string {
  return text.replace(/[;#{}"`]/g, ' ').replace(/[<>]/g, (c) => (c === '<' ? '#lt;' : '#gt;')).replace(/\s+/g, ' ').trim();
}

export function safeId(text: string): string {
  return text.replace(/[^A-Za-z0-9_]/g, '_');
}

export function classDefs(): string[] {
  return (['added', 'removed', 'modified', 'unchanged', 'context'] as const).map((s) => {
    const st = STATUS_STYLE[s];
    const dash = s === 'context' ? ',stroke-dasharray:4 3' : '';
    return `  classDef ${s} fill:${st.fill},stroke:${st.stroke},color:${st.text},stroke-width:${s === 'unchanged' || s === 'context' ? 1 : 2}px${dash}`;
  });
}
