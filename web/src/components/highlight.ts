import hljs from 'highlight.js/lib/common';

/** A run of text of one line with the token classes it has (`hljs-keyword`, `hljs-string`...). */
export interface Segment {
  text: string;
  cls: string;
}

const BY_EXTENSION: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', css: 'css', scss: 'scss', less: 'less', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml',
  md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml', sh: 'bash', bash: 'bash', zsh: 'bash',
  py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', rb: 'ruby', php: 'php',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', swift: 'swift', sql: 'sql', toml: 'ini', ini: 'ini',
  graphql: 'graphql', gql: 'graphql', lua: 'lua', pl: 'perl', r: 'r', diff: 'diff', patch: 'diff',
};
const BY_NAME: Record<string, string> = { dockerfile: 'bash', makefile: 'makefile' };
const MAX_CHARS = 600_000;

export function languageOf(path: string): string | null {
  const name = path.split('/').pop()!.toLowerCase();
  const lang = BY_NAME[name] ?? BY_EXTENSION[name.includes('.') ? name.split('.').pop()! : ''];
  return lang && hljs.getLanguage(lang) ? lang : null;
}

/**
 * Highlights a whole file and returns its tokens line by line. The file is highlighted as one text, so comments,
 * template strings and anything else that spans lines is coloured correctly on each of them.
 */
export function highlightLines(code: string, path: string): Segment[][] | null {
  const language = languageOf(path);
  if (!language || code.length > MAX_CHARS) return null;
  let html: string;
  try {
    html = hljs.highlight(code, { language, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const lines: Segment[][] = [[]];
  const walk = (node: Node, cls: string) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const parts = (child.textContent ?? '').split('\n');
        parts.forEach((text, i) => {
          if (i > 0) lines.push([]);
          if (text) lines[lines.length - 1].push({ text, cls });
        });
      } else if (child instanceof Element) {
        walk(child, cls ? `${cls} ${child.className}` : child.className);
      }
    }
  };
  walk(tpl.content, '');
  return lines;
}

const lineText = (segments: Segment[]) => segments.map((s) => s.text).join('');

/** Fills `el` with the coloured tokens of a line. */
export function renderLine(el: HTMLElement, segments: Segment[]) {
  el.replaceChildren(...segments.map((s) => piece(s.text, s.cls)));
}

function piece(text: string, cls: string): Node {
  if (!cls) return document.createTextNode(text);
  const span = document.createElement('span');
  span.className = cls;
  span.textContent = text;
  return span;
}

/**
 * Colours a line of a diff, keeping the `<ins>` / `<del>` marks that show what changed inside it. Does nothing (and
 * returns false) when the line shown is not the text the tokens are for.
 */
export function colourDiffLine(el: HTMLElement, segments: Segment[]): boolean {
  if ((el.textContent ?? '') !== lineText(segments)) return false;
  // Marked ranges of the line, as character offsets
  const marks: Array<{ start: number; end: number; tag: 'ins' | 'del' }> = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    const mark = node.parentElement?.closest('ins, del');
    if (mark && el.contains(mark) && length) {
      const tag = mark.tagName.toLowerCase() as 'ins' | 'del';
      const last = marks[marks.length - 1];
      if (last && last.end === offset && last.tag === tag) last.end += length;
      else marks.push({ start: offset, end: offset + length, tag });
    }
    offset += length;
  }
  if (!marks.length) { renderLine(el, segments); return true; }

  const out: Node[] = [];
  let open: { el: HTMLElement; end: number } | null = null;
  let pos = 0;
  let next = 0;
  for (const seg of segments) {
    let rest = seg.text;
    while (rest) {
      if (open && pos >= open.end) open = null;
      if (!open && next < marks.length && marks[next].start <= pos) {
        open = { el: document.createElement(marks[next].tag), end: marks[next].end };
        out.push(open.el);
        next++;
      }
      const until = open ? open.end : next < marks.length ? marks[next].start : Infinity;
      const take = rest.slice(0, Math.max(1, until - pos));
      (open ? open.el : { append: (n: Node) => out.push(n) }).append(piece(take, seg.cls));
      rest = rest.slice(take.length);
      pos += take.length;
    }
  }
  el.replaceChildren(...out);
  return true;
}
