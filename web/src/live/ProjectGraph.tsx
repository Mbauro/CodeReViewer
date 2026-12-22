import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BaseEdge, Controls, getBezierPath, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react';
import type { ChangeStatus } from '../../../src/model/types';
import type { GraphEdge, LiveFile } from '../../../src/model/live';
import type { Pulse } from './store';
import type { FileMark } from './draft';
import { CARD_H, CARD_W, computeImpactLayout, computeLayout, FILE_H, FILE_W, folderId, type Layout } from './layout';
import { Icon } from '../components/icons';
import { Mark, splitPath } from '../components/ui';

export const STATUS_COLOR: Record<ChangeStatus, { stroke: string; fill: string }> = {
  added: { stroke: '#146c2e', fill: '#c4eed0' },
  removed: { stroke: '#b3261e', fill: '#f9dedc' },
  modified: { stroke: '#b06f00', fill: '#ffe08a' },
  unchanged: { stroke: '#c4c7c5', fill: '#ffffff' },
};
export const IMPACT_COLOR = '#7f67be';
const LINE = '#c4c7c5';
const ACCENT = '#0b57d0';

type FileData = {
  name: string; path: string; status: ChangeStatus;
  /** Hops from the nearest change, when within the chosen depth */
  distance?: number; pulse?: Pulse; selected: boolean; stepped: boolean;
  /** Pushed to the background: another file is in the spotlight and this one is not linked to it */
  dim: boolean;
  /** Proposals about this file, and whether links can be drawn from it */
  mark?: FileMark; editing: boolean;
  /** Drawn as a card with its folder (impact layout) instead of a row inside the folder */
  card: boolean;
};
type FolderData = {
  label: string; count: number; collapsed: boolean; changed: number; impacted: number; pulse?: Pulse; dim: boolean;
  onToggle: () => void;
  /** Propose a new file in this folder (edit mode) */
  onAdd?: () => void;
};

const FileNode = memo(function FileNode({ data }: NodeProps<Node<FileData>>) {
  const impacted = data.distance !== undefined && data.distance > 0;
  const proposed = data.mark?.isNew || data.mark?.renameTo;
  return (
    <div
      className={`gfile${data.card ? ' card' : ''} ${data.status}${data.selected ? ' selected' : ''}${data.stepped ? ' stepped' : ''}${data.dim ? ' dim' : ''}${proposed ? ' proposed' : ''}`}
      title={`${data.path}${data.mark?.isNew ? ' — proposed file, it does not exist yet' : ''}${data.mark?.renameTo ? ` — proposed rename: ${data.mark.renameTo}` : ''}${impacted ? ` — affected, ${data.distance} ${data.distance === 1 ? 'step' : 'steps'} from a change` : ''}${data.editing ? '\nDouble-click: rename · drag from the right edge to link' : ''}`}
    >
      <Handle type="target" position={Position.Left} isConnectable={data.editing} />
      {(data.card || data.status !== 'unchanged' || impacted) && <Mark status={data.status} distance={impacted ? data.distance : undefined} small={!data.card} />}
      <span className="gtext">
        <span className="gname">{data.name}{data.mark?.renameTo && <span className="grename"> → {data.mark.renameTo.split('/').pop()}</span>}</span>
        {data.card && <span className="gdir">{splitPath(data.path).dir || 'project root'}</span>}
      </span>
      {data.mark?.isNew && <span className="gprop">New</span>}
      {data.mark?.edited && <span className="gprop" title="You changed the code of this file">Edited</span>}
      {!!data.mark?.symbols && <span className="gprop" title="Methods and functions proposed in this file">+{data.mark.symbols}</span>}
      {data.pulse && (
        <span key={data.pulse.n} className="pulse">
          {data.pulse.agent && <span className="gtool">{data.pulse.agent.tool}</span>}
        </span>
      )}
      <Handle type="source" position={Position.Right} isConnectable={data.editing} />
    </div>
  );
});

const FolderNode = memo(function FolderNode({ data }: NodeProps<Node<FolderData>>) {
  return (
    <div className={`gfolder${data.collapsed ? ' collapsed' : ''}${data.changed ? ' has-changes' : ''}${!data.changed && data.impacted ? ' has-impact' : ''}${data.onAdd ? ' can-add' : ''}${data.dim ? ' dim' : ''}`}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <button className="gfolder-head" onClick={data.onToggle} title={data.collapsed ? 'Expand folder' : 'Collapse folder'}>
        <span className="caret" aria-hidden="true"><Icon name="down" size={16} /></span>
        <span className="gname">{data.label}</span>
        {data.changed > 0 && <span className="gcount" title="Changed files">{data.changed}</span>}
        {data.impacted > 0 && <span className="gdist" title="Affected files">{data.impacted}</span>}
        <span className="muted">{data.count}</span>
      </button>
      {data.onAdd && <button className="gfolder-add nodrag" onClick={data.onAdd} title="Propose a new file in this folder">+</button>}
      {data.collapsed && data.pulse && <span key={data.pulse.n} className="pulse" />}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});

const nodeTypes = { file: FileNode, folder: FolderNode };

/** A link being proposed, always in sight: between files of one column it goes around them instead of behind. */
function ProposedEdge({ id, sourceX, sourceY, targetX, targetY, data, style, markerEnd }: EdgeProps<Edge<{ width: number }>>) {
  const width = data?.width ?? 0;
  let path: string;
  if (!width || targetX >= sourceX) [path] = getBezierPath({ sourceX, sourceY, sourcePosition: Position.Right, targetX, targetY, targetPosition: Position.Left });
  else if (targetX + width <= sourceX - width) [path] = getBezierPath({ sourceX: sourceX - width, sourceY, sourcePosition: Position.Left, targetX: targetX + width, targetY, targetPosition: Position.Right });
  else {
    const end = targetX + width;
    const bend = Math.max(sourceX, end) + 36 + Math.min(60, Math.abs(targetY - sourceY) / 4);
    path = `M ${sourceX} ${sourceY} C ${bend} ${sourceY}, ${bend} ${targetY}, ${end} ${targetY}`;
  }
  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />;
}
const edgeTypes = { proposed: ProposedEdge };

export interface GraphProps {
  files: LiveFile[];
  edges: GraphEdge[];
  /** Status to show per file (differs from `files` when looking at a past step) */
  statuses: Record<string, ChangeStatus>;
  /** Hops from the nearest change, already limited to the chosen depth */
  distances: Record<string, number>;
  pulses: Record<string, Pulse>;
  /** Files written in the step being shown */
  stepped: Set<string>;
  selected: string | null;
  collapsed: Set<string>;
  onToggleFolder: (folder: string) => void;
  /** Returns false when the click was used for something else (picking the ends of a link) */
  onSelect: (path: string) => boolean | void;
  /** Center the view on this file whenever `n` changes */
  focus: { path: string; n: number } | null;
  relayout: number;
  /** Re-fit the view whenever the set of files shown changes (reduced view) */
  autoFit: boolean;
  /** `impact`: columns by distance from the change; `folders`: the map of the project */
  arrange: 'impact' | 'folders';
  /** Files to push to the background (filters, search) */
  faded?: (path: string) => boolean;
  /** Edit mode: files can be linked by dragging, renamed by double click, added from a folder */
  editing?: boolean;
  /** Proposals drawn over the graph, by file */
  marks?: Record<string, FileMark>;
  proposedEdges?: Set<string>;
  onConnect?: (from: string, to: string) => void;
  onRename?: (path: string) => void;
  onAddFile?: (folder: string) => void;
}

const NO_MARKS: Record<string, FileMark> = {};
const NO_EDGES = new Set<string>();

const PROPOSED = ACCENT;
/** Below this zoom file names cannot be read */
const MIN_READABLE = 0.5;

function Graph(props: GraphProps) {
  const p = { ...props, editing: props.editing ?? false, marks: props.marks ?? NO_MARKS, proposedEdges: props.proposedEdges ?? NO_EDGES };
  const rf = useReactFlow();
  const size = useStore((s) => `${s.width}x${s.height}`);
  // First-seen order per folder: new files are appended, so existing ones keep their slot
  const order = useRef(new Map<string, number>());
  const lastRelayout = useRef(p.relayout);
  /** File clicked in the graph: it and the files linked to it stand out, the rest fades; a click on the canvas ends it */
  const [spot, setSpot] = useState<string | null>(null);
  const byImpact = p.arrange === 'impact';
  const spotlight = useMemo(() => {
    if (byImpact || !spot || !p.files.some((f) => f.path === spot)) return null;
    const near = new Set([spot]);
    for (const e of p.edges) {
      if (e.from === spot) near.add(e.to);
      else if (e.to === spot) near.add(e.from);
    }
    return near;
  }, [byImpact, spot, p.files, p.edges]);

  const fileSet = p.files.map((f) => f.path).join('\n');
  const collapsedKey = [...p.collapsed].sort().join('\n');
  const layout: Layout = useMemo(() => {
    if (p.relayout !== lastRelayout.current) { order.current.clear(); lastRelayout.current = p.relayout; }
    for (const f of p.files) if (!order.current.has(f.path)) order.current.set(f.path, order.current.size);
    const byFolder = new Map<string, string[]>();
    for (const f of [...p.files].sort((a, b) => order.current.get(a.path)! - order.current.get(b.path)!)) {
      byFolder.set(f.folder, [...(byFolder.get(f.folder) ?? []), f.path]);
    }
    const folderOf = new Map(p.files.map((f) => [f.path, f.folder]));
    return computeLayout(byFolder, p.edges, (file) => folderOf.get(file), p.collapsed);
    // Positions depend on which files exist and which folders are open, not on their status or on edge changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileSet, collapsedKey, p.relayout]);

  const column = useCallback((path: string) => {
    if ((p.statuses[path] ?? 'unchanged') !== 'unchanged' || p.marks[path]?.isNew) return 0;
    // Shown without being affected (written in this step, part of a proposal): with the changes
    return p.distances[path] ?? 0;
  }, [p.statuses, p.distances, p.marks]);
  const columnKey = byImpact ? p.files.map((f) => column(f.path)).join() : '';
  const cards = useMemo(
    () => (byImpact ? computeImpactLayout(p.files.map((f) => f.path), p.edges, column) : {}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [byImpact, fileSet, columnKey, p.relayout],
  );

  const nodes = useMemo(() => {
    const out: Node[] = [];
    const fileData = (f: LiveFile): FileData => ({
      name: splitPath(f.path).name, path: f.path, status: p.statuses[f.path] ?? 'unchanged',
      distance: p.distances[f.path], pulse: p.pulses[f.path], selected: p.selected === f.path, stepped: p.stepped.has(f.path),
      dim: (!!spotlight && !spotlight.has(f.path)) || (p.faded?.(f.path) ?? false),
      mark: p.marks[f.path], editing: p.editing, card: byImpact,
    });
    if (byImpact) {
      for (const f of p.files) {
        if (cards[f.path]) out.push({ id: f.path, type: 'file', position: cards[f.path], width: CARD_W, height: CARD_H, draggable: false, zIndex: 5, data: fileData(f) });
      }
      return out;
    }
    const perFolder = new Map<string, { count: number; changed: number; impacted: number; pulse?: Pulse; dim: boolean }>();
    for (const f of p.files) {
      const agg = perFolder.get(f.folder) ?? { count: 0, changed: 0, impacted: 0, dim: !!spotlight };
      if (spotlight?.has(f.path)) agg.dim = false;
      agg.count++;
      if ((p.statuses[f.path] ?? 'unchanged') !== 'unchanged') agg.changed++;
      else if (p.distances[f.path] !== undefined) agg.impacted++;
      const pulse = p.pulses[f.path];
      if (pulse && (!agg.pulse || pulse.n > agg.pulse.n)) agg.pulse = pulse;
      perFolder.set(f.folder, agg);
    }
    for (const [folder, box] of Object.entries(layout.folders)) {
      const agg = perFolder.get(folder) ?? { count: 0, changed: 0, impacted: 0, dim: !!spotlight };
      out.push({
        id: folderId(folder), type: 'folder', position: { x: box.x, y: box.y }, width: box.w, height: box.h,
        draggable: false, selectable: false, zIndex: 0,
        data: { label: folder === '.' ? 'project root' : folder, collapsed: p.collapsed.has(folder), onToggle: () => p.onToggleFolder(folder), onAdd: p.editing && p.onAddFile ? () => p.onAddFile!(folder) : undefined, ...agg } satisfies FolderData,
      });
    }
    for (const f of p.files) {
      const pos = layout.files[f.path];
      if (!pos) continue; // inside a collapsed folder
      out.push({
        id: f.path, type: 'file', parentId: folderId(f.folder), position: pos, width: FILE_W, height: FILE_H, draggable: false, zIndex: 5,
        data: fileData(f),
      });
    }
    return out;
  }, [byImpact, cards, layout, p.faded, p.files, p.statuses, p.distances, p.pulses, p.selected, p.stepped, p.collapsed, p.onToggleFolder, spotlight, p.marks, p.editing, p.onAddFile]);

  const edges = useMemo(() => {
    if (byImpact) {
      // Drawn from what changed to what feels it, the opposite of "uses"; links inside a column would only add noise
      const links = p.edges.filter((e) => p.proposedEdges.has(e.id) || (p.distances[e.from] !== undefined && column(e.from) > column(e.to)));
      // Longer links pass behind the cards in between: shown only for the selected file
      const nearest = new Map<string, number>();
      for (const e of links) nearest.set(e.from, Math.max(nearest.get(e.from) ?? 0, column(e.to)));
      const isLit = (e: GraphEdge) => p.proposedEdges.has(e.id) || e.from === p.selected || e.to === p.selected;
      return links.filter((e) => isLit(e) || column(e.to) === nearest.get(e.from)).map((e): Edge => {
        const proposed = p.proposedEdges.has(e.id);
        const lit = isLit(e);
        // Like the drag that drew it, from the file that must use the other
        if (proposed) {
          return {
            id: e.id, type: 'proposed', data: { width: CARD_W }, source: e.from, target: e.to, zIndex: 3, style: { stroke: PROPOSED, strokeWidth: 2, strokeDasharray: '6 4' },
            markerEnd: { type: MarkerType.ArrowClosed, color: PROPOSED, width: 14, height: 14 },
          };
        }
        const faint = (p.faded?.(e.from) || p.faded?.(e.to)) ?? false;
        return {
          id: e.id, source: e.to, target: e.from, zIndex: lit ? 3 : 0,
          style: { stroke: lit ? ACCENT : LINE, strokeWidth: lit ? 2 : 1.5, opacity: faint ? 0.3 : 1 },
        };
      });
    }
    const folderOf = new Map(p.files.map((f) => [f.path, f.folder]));
    const end = (file: string) => {
      const folder = folderOf.get(file);
      return folder === undefined ? undefined : p.collapsed.has(folder) ? folderId(folder) : file;
    };
    const out = new Map<string, Edge>();
    /** Links of the file in the spotlight */
    const lit = new Set<string>();
    for (const e of p.edges) {
      const source = end(e.from);
      const target = end(e.to);
      if (!source || !target || source === target) continue;
      const id = `${source}->${target}`;
      if (spotlight && (e.from === spot || e.to === spot)) lit.add(id);
      // A dependency carries impact when what it points to is affected and so is the file that uses it
      const hot = p.distances[e.to] !== undefined && p.distances[e.from] !== undefined;
      const prev = out.get(id);
      if (prev && !(hot && prev.zIndex !== 3)) continue;
      if (p.proposedEdges.has(e.id)) {
        out.set(id, {
          id, type: 'proposed', data: { width: source === e.from && target === e.to ? FILE_W : 0 }, source, target, zIndex: 3, style: { stroke: PROPOSED, strokeWidth: 1.8, strokeDasharray: '6 4' },
          markerEnd: { type: MarkerType.ArrowClosed, color: PROPOSED, width: 14, height: 14 },
        });
        continue;
      }
      const color = e.status === 'added' ? STATUS_COLOR.added.stroke : e.status === 'removed' ? STATUS_COLOR.removed.stroke : hot ? IMPACT_COLOR : LINE;
      out.set(id, {
        id, source, target, zIndex: hot ? 3 : 2,
        style: { stroke: color, strokeWidth: hot || e.status !== 'unchanged' ? 1.8 : 1, strokeDasharray: e.status === 'removed' ? '5 4' : undefined, opacity: hot || e.status !== 'unchanged' ? 1 : 0.5 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
      });
    }
    if (!spotlight) return [...out.values()];
    return [...out.values()].map((e) => (lit.has(e.id)
      ? { ...e, zIndex: 4, style: { ...e.style, opacity: 1, strokeWidth: Math.max(2.2, Number(e.style?.strokeWidth ?? 1)) } }
      : { ...e, zIndex: 0, style: { ...e.style, opacity: 0.07 }, markerEnd: undefined }));
  }, [byImpact, column, p.selected, p.faded, p.edges, p.files, p.collapsed, p.distances, spotlight, spot, p.proposedEdges]);

  useEffect(() => {
    if (!p.focus || p.autoFit) return;
    const file = p.files.find((f) => f.path === p.focus!.path);
    const box = file && layout.folders[file.folder];
    if (!file || !box) return;
    const pos = layout.files[file.path];
    const x = box.x + (pos ? pos.x + FILE_W / 2 : box.w / 2);
    const y = box.y + (pos ? pos.y + FILE_H / 2 : box.h / 2);
    void rf.setCenter(x, y, { zoom: Math.max(rf.getZoom(), 0.5), duration: 450 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.focus?.n]);

  const fitKey = p.autoFit ? `${fileSet}\n${columnKey}\n${size}` : '';
  useEffect(() => {
    // After the new nodes are in place
    const t = setTimeout(() => void (async () => {
      if (byImpact) return rf.fitView({ padding: 0.15, duration: 300, maxZoom: 1.1 });
      await rf.fitView({ padding: 0.15, maxZoom: 1.1 });
      // A map too large to be read whole opens on the folder with most changes; the fit button still shows everything
      const changedIn = (folder: string) => p.files.filter((f) => f.folder === folder && (p.statuses[f.path] ?? 'unchanged') !== 'unchanged').length;
      const [start] = Object.keys(layout.folders).sort((x, y) => changedIn(y) - changedIn(x) || layout.folders[y].h * layout.folders[y].w - layout.folders[x].h * layout.folders[x].w);
      const box = layout.folders[start];
      if (box && rf.getZoom() < MIN_READABLE) return rf.setCenter(box.x + box.w / 2, box.y + box.h / 2, { zoom: 0.75 });
    })(), 60);
    return () => clearTimeout(t);
    // Only when the arrangement changes: the statuses alone must not move the view
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.relayout, p.autoFit, p.arrange, fitKey, collapsedKey, rf]);

  return (
    <ReactFlow
      nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      // Links run over the folders and under the files, whose names stay readable
      zIndexMode="manual"
      fitView minZoom={0.1} maxZoom={2}
      className={p.editing ? 'editing' : undefined}
      nodesDraggable={false} nodesConnectable={p.editing} elementsSelectable={false} edgesFocusable={false} zoomOnDoubleClick={!p.editing}
      connectionLineStyle={{ stroke: PROPOSED, strokeWidth: 1.8, strokeDasharray: '6 4' }}
      onConnect={(c) => { if (c.source && c.target && c.source !== c.target && !c.source.startsWith('dir:') && !c.target.startsWith('dir:')) p.onConnect?.(c.source, c.target); }}
      onNodeClick={(_, node) => { if (node.type === 'file') { if (p.onSelect(node.id) !== false) setSpot(node.id); } }}
      onPaneClick={() => setSpot(null)}
      onNodeDoubleClick={(_, node) => { if (p.editing && node.type === 'file') p.onRename?.(node.id); }}
      proOptions={{ hideAttribution: false }}
    >
      <Controls showInteractive={false} position="bottom-right" orientation="horizontal" />
      {!byImpact && p.files.length > 60 && (
        <MiniMap pannable zoomable position="top-right" nodeStrokeWidth={3} maskColor="rgba(240, 244, 249, .7)"
          nodeColor={(n) => (n.type === 'file' ? ((n.data as FileData).status !== 'unchanged' ? STATUS_COLOR[(n.data as FileData).status].stroke : (n.data as FileData).distance !== undefined ? IMPACT_COLOR : LINE) : 'transparent')}
          nodeStrokeColor={(n) => (n.type === 'folder' ? LINE : 'transparent')} />
      )}
    </ReactFlow>
  );
}

export function ProjectGraph(props: GraphProps) {
  return (
    <ReactFlowProvider>
      <Graph {...props} />
    </ReactFlowProvider>
  );
}
