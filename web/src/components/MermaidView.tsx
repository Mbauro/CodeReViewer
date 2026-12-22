import { useEffect, useId, useRef, useState } from 'react';
import mermaid from 'mermaid';
import type { Diagram, DiagramElement } from '../../../src/model/review';

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'default',
  fontFamily: '"Google Sans Variable", ui-sans-serif, system-ui, sans-serif',
  flowchart: { htmlLabels: true, curve: 'basis' },
  sequence: { useMaxWidth: false, mirrorActors: false },
  class: { useMaxWidth: false },
  maxTextSize: 500000,
});

/** Mermaid sizes its boxes on the text: the font must be there before the first diagram. */
const fontReady = document.fonts.load('14px "Google Sans Variable"').catch(() => []);

const COLORS: Record<string, string> = { added: '#146c2e', removed: '#b3261e', modified: '#8a5300' };
const BG: Record<string, string> = { added: '#dafbe1', removed: '#ffebe9', modified: '#fff1e5' };

function norm(s: string | null | undefined) {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** Innermost elements carrying text (works for both SVG <text> and HTML labels in foreignObject). */
function textLeaves(root: Element): Element[] {
  return [...root.querySelectorAll('span, p, tspan, text, div')].filter(
    (el) => norm(el.textContent) !== '' && ![...el.children].some((c) => norm(c.textContent) !== ''),
  );
}

function decorate(svg: SVGSVGElement, diagram: Diagram, onSelect: (el: DiagramElement) => void) {
  const clickable = (target: Element, el: DiagramElement, title: string) => {
    (target as HTMLElement).style.cursor = 'pointer';
    target.classList.add('pr-clickable');
    const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    t.textContent = title;
    target.appendChild(t);
    target.addEventListener('click', (ev) => { ev.stopPropagation(); onSelect(el); });
  };
  const paint = (leaf: Element, status: string) => {
    const color = COLORS[status];
    if (!color) return;
    const h = leaf as HTMLElement;
    // Only properties that don't change the text width (Mermaid already sized the boxes)
    h.style.color = color;
    h.style.fill = color;
    if (BG[status] && leaf.namespaceURI !== 'http://www.w3.org/2000/svg') {
      h.style.background = BG[status];
      h.style.borderRadius = '3px';
    }
    if (status === 'removed') h.style.textDecoration = 'line-through';
  };

  if (diagram.kind === 'classDiagram') {
    const nodes = [...svg.querySelectorAll('g.node, g[id^="classId-"]')];
    for (const el of diagram.elements) {
      const node = nodes.find((n) => n.id.includes(`-${el.container}-`) || n.id === el.container || n.id.endsWith(`-${el.container}`));
      if (!node) continue;
      if (el.type === 'class') {
        clickable(node, el, `${el.match} — ${el.status}`);
        continue;
      }
      const leaf = textLeaves(node).find((l) => {
        const t = norm(l.textContent);
        return t === el.match || t.startsWith(el.match) || t.replace(/\s*:\s*/g, ': ') === el.match;
      });
      if (!leaf) continue;
      paint(leaf, el.status);
      clickable(leaf, el, `${el.match} — ${el.status}. Click to open the diff`);
    }
    return;
  }

  if (diagram.kind === 'sequenceDiagram') {
    const msgs = [...svg.querySelectorAll('text.messageText')];
    const used = new Set<Element>();
    for (const el of diagram.elements) {
      if (el.type === 'message') {
        const m = msgs.find((x) => !used.has(x) && norm(x.textContent) === el.match);
        if (!m) continue;
        used.add(m);
        paint(m, el.status);
        clickable(m, el, el.toggle ? (el.toggle.open ? 'Click to hide the calls of this function' : 'Click to see the calls of this function') : `${el.match} — ${el.status}. Click to open the code`);
      } else {
        for (const a of svg.querySelectorAll('text.actor, .actor-man + text, g.actor-man text')) {
          if (norm(a.textContent) === el.match && el.file) clickable(a, el, `${el.match} — open file`);
        }
      }
    }
    return;
  }

  // flowchart
  const nodes = [...svg.querySelectorAll('g.node')];
  for (const el of diagram.elements) {
    const node = nodes.find((n) => norm(n.textContent) === el.match);
    if (node) clickable(node, el, `${el.match} — ${el.status}`);
  }
}

export function MermaidView({ diagram, onSelect, zoomable = true }: { diagram: Diagram; onSelect: (el: DiagramElement) => void; zoomable?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const naturalWidth = useRef(0);
  const fitNow = () => {
    const avail = (ref.current?.parentElement?.clientWidth ?? 0) - 40;
    if (naturalWidth.current > 0 && avail > 0) setZoom(Math.min(1, Math.max(0.3, avail / naturalWidth.current)));
  };

  useEffect(() => {
    let cancelled = false;
    setError(null);
    fontReady
      .then(() => mermaid.render(`m${id}${Math.random().toString(36).slice(2, 8)}`, diagram.code))
      .then(({ svg, bindFunctions }) => {
        if (cancelled || !ref.current) return;
        ref.current.innerHTML = svg;
        bindFunctions?.(ref.current);
        const el = ref.current.querySelector('svg');
        if (el) {
          el.style.maxWidth = 'none';
          const vb = el.getAttribute('viewBox')?.split(/\s+/).map(Number);
          if (vb && vb.length === 4) {
            el.setAttribute('width', String(Math.ceil(vb[2])));
            el.setAttribute('height', String(Math.ceil(vb[3])));
            naturalWidth.current = vb[2];
            fitNow();
          }
          decorate(el, diagram, onSelect);
        }
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diagram.code]);

  return (
    <div className="mermaid-wrap">
      {zoomable && (
        <div className="zoom">
          <button type="button" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.3, z - 0.15))}>−</button>
          <span>{Math.round(zoom * 100)}%</span>
          <button type="button" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(3, z + 0.15))}>+</button>
          <button onClick={fitNow}>Fit</button>
          <button onClick={() => setZoom(1)}>1:1</button>
        </div>
      )}
      {error ? (
        <div className="error">
          Diagram rendering failed: {error}
          <pre>{diagram.code}</pre>
        </div>
      ) : (
        <div className="mermaid-canvas" style={{ zoom }} ref={ref} />
      )}
    </div>
  );
}
