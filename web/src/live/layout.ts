import dagre from '@dagrejs/dagre';

export const FILE_W = 200;
export const FILE_H = 40;
const GAP_X = 8;
const GAP_Y = 8;
const PAD = 10;
const HEADER = 46;
const COLLAPSED = { w: 230, h: 52 };

export interface Box { x: number; y: number; w: number; h: number }
export interface Layout {
  folders: Record<string, Box>;
  /** Position inside the folder box */
  files: Record<string, { x: number; y: number }>;
}

export const folderId = (folder: string) => `dir:${folder}`;

/**
 * Folders are placed by dependency flow (left to right); the files of a folder fill a grid inside it in the
 * given order, so a file appended to the list takes the next free slot and nothing else in the folder moves.
 */
export function computeLayout(filesByFolder: Map<string, string[]>, edges: Array<{ from: string; to: string }>, folderOf: (file: string) => string | undefined, collapsed: Set<string>): Layout {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 36, ranksep: 90, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));

  const files: Layout['files'] = {};
  const sizes = new Map<string, { w: number; h: number }>();
  for (const [folder, list] of [...filesByFolder].sort(([a], [b]) => a.localeCompare(b))) {
    let size = COLLAPSED;
    if (!collapsed.has(folder)) {
      const cols = Math.max(1, Math.ceil(Math.sqrt(list.length / 3)));
      const rows = Math.ceil(list.length / cols);
      list.forEach((file, i) => {
        files[file] = { x: PAD + (i % cols) * (FILE_W + GAP_X), y: HEADER + Math.floor(i / cols) * (FILE_H + GAP_Y) };
      });
      size = { w: PAD * 2 + cols * FILE_W + (cols - 1) * GAP_X, h: HEADER + rows * FILE_H + (rows - 1) * GAP_Y + PAD };
    }
    sizes.set(folder, size);
    g.setNode(folder, { width: size.w, height: size.h });
  }
  for (const e of edges) {
    const a = folderOf(e.from);
    const b = folderOf(e.to);
    if (a !== undefined && b !== undefined && a !== b) g.setEdge(a, b);
  }
  dagre.layout(g);

  const folders: Layout['folders'] = {};
  for (const [folder, size] of sizes) {
    const n = g.node(folder);
    folders[folder] = { x: n.x - size.w / 2, y: n.y - size.h / 2, ...size };
  }
  return { folders, files };
}

export const CARD_W = 208;
export const CARD_H = 56;
const COLUMN_GAP = 110;
const ROW_GAP = 28;
const SUBCOLUMN_GAP = 24;
const MAX_ROWS = 10;

/**
 * Impact layout: a column per distance from the change (0 = the changed files), read left to right. In each column
 * the files sit near what they depend on in the columns before; long columns wrap.
 */
export function computeImpactLayout(files: string[], edges: Array<{ from: string; to: string }>, distanceOf: (file: string) => number): Record<string, { x: number; y: number }> {
  const columns = new Map<number, string[]>();
  for (const f of files) columns.set(distanceOf(f), [...(columns.get(distanceOf(f)) ?? []), f]);
  const usedBy = new Map<string, number>();
  const uses = new Map<string, string[]>();
  for (const e of edges) {
    if (distanceOf(e.from) <= distanceOf(e.to)) continue;
    uses.set(e.from, [...(uses.get(e.from) ?? []), e.to]);
    usedBy.set(e.to, (usedBy.get(e.to) ?? 0) + 1);
  }
  const out: Record<string, { x: number; y: number }> = {};
  const tallest = Math.min(MAX_ROWS, Math.max(0, ...[...columns.values()].map((c) => c.length)));
  let x = 0;
  for (const [i, distance] of [...columns.keys()].sort((a, b) => a - b).entries()) {
    const list = columns.get(distance)!;
    const place = new Map(list.map((f) => {
      const ys = (uses.get(f) ?? []).flatMap((u) => (out[u] ? [out[u].y] : []));
      return [f, ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : Number.MAX_SAFE_INTEGER];
    }));
    // First column: what most files depend on goes first
    const sorted = [...list].sort((a, b) => (i === 0 ? (usedBy.get(b) ?? 0) - (usedBy.get(a) ?? 0) : place.get(a)! - place.get(b)!));
    const subcolumns = Math.ceil(sorted.length / MAX_ROWS);
    const rows = Math.min(MAX_ROWS, sorted.length);
    const top = ((tallest - rows) * (CARD_H + ROW_GAP)) / 2;
    sorted.forEach((f, n) => {
      out[f] = { x: x + Math.floor(n / MAX_ROWS) * (CARD_W + SUBCOLUMN_GAP), y: top + (n % MAX_ROWS) * (CARD_H + ROW_GAP) };
    });
    x += subcolumns * CARD_W + (subcolumns - 1) * SUBCOLUMN_GAP + COLUMN_GAP;
  }
  return out;
}
