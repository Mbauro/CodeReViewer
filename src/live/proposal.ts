import type { ProjectModel } from '../model/types.js';
import type { Proposal, ProposalOp } from '../model/proposal.js';
import { fileOfId } from '../analysis/impact.js';
import { editApplied } from '../analysis/codeEdit.js';
import { unifiedPatch } from './patch.js';
import { isSourcePath } from '../languages/nodejs/project.js';

/** A proposal the UI sent that cannot be handed to the agent; the message is shown to the user. */
export class ProposalError extends Error {}

const MAX_OPS = 200;
const MAX_CODE = 1_000_000;
const IDENT = /^[A-Za-z_$][\w$]*$/;

const fail = (message: string): never => { throw new ProposalError(message); };

function text(v: unknown, what: string, max: number, required = true): string | undefined {
  if (v === undefined || v === null || v === '') return required ? fail(`${what}: missing value`) : undefined;
  if (typeof v !== 'string') return fail(`${what}: must be a text`);
  const t = v.trim();
  if (!t) return required ? fail(`${what}: missing value`) : undefined;
  if (t.length > max) return fail(`${what}: too long (at most ${max} characters)`);
  return t;
}

/** A repo-relative posix path that stays inside the project. */
function filePath(v: unknown, what: string): string {
  const p = text(v, what, 300)!;
  if (p.startsWith('/') || p.includes('\\') || /^[A-Za-z]:/.test(p) || p.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
    fail(`${what}: “${p}” is not a relative path inside the project`);
  }
  return p;
}

function sourcePath(v: unknown, what: string): string {
  const p = filePath(v, what);
  if (!isSourcePath(p)) fail(`${what}: “${p}” is not a supported source file (.ts, .tsx, .js, .jsx, .mjs, .cjs…)`);
  return p;
}

function ident(v: unknown, what: string): string {
  const name = text(v, what, 100)!;
  if (!IDENT.test(name)) fail(`${what}: “${name}” is not a valid name`);
  return name;
}

/** Checks what the UI sent against the code as it is now; returns a clean copy or throws a ProposalError. */
export function validateProposal(raw: unknown, model: ProjectModel): Proposal {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!Array.isArray(body.ops) || !body.ops.length) fail('No change proposed');
  const list = body.ops as unknown[];
  if (list.length > MAX_OPS) fail(`Too many changes in one proposal (at most ${MAX_OPS})`);

  const ops: ProposalOp[] = list.map((item, i) => {
    const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const id = typeof o.id === 'string' && o.id ? o.id.slice(0, 80) : `op${i + 1}`;
    switch (o.kind) {
      case 'renameFile':
        return { id, kind: 'renameFile', path: filePath(o.path, 'File to rename'), to: sourcePath(o.to, 'New name of the file') };
      case 'renameSymbol':
        return { id, kind: 'renameSymbol', symbolId: text(o.symbolId, 'Symbol to rename', 500)!, to: ident(o.to, 'New name') };
      case 'addFile':
        return { id, kind: 'addFile', path: sourcePath(o.path, 'New file'), description: text(o.description, 'Description of the file', 2000, false) };
      case 'addSymbol': {
        const symbolKind = o.symbolKind === 'function' || o.symbolKind === 'method' || o.symbolKind === 'class' ? o.symbolKind : fail('Invalid symbol kind');
        const name = ident(o.name, 'Name');
        return {
          id, kind: 'addSymbol', file: filePath(o.file, 'File'), name, symbolKind,
          parent: symbolKind === 'method' ? ident(o.parent, `Class of “${name}”`) : undefined,
          signature: text(o.signature, `Signature of “${name}”`, 300, false),
          description: text(o.description, `Description of “${name}”`, 2000)!,
        };
      }
      case 'editFile': {
        const path = filePath(o.path, 'Edited file');
        const { original, content } = o;
        if (typeof original !== 'string' || typeof content !== 'string') return fail(`“${path}”: the edited code is missing`);
        if (original.length > MAX_CODE || content.length > MAX_CODE) fail(`“${path}” is too large to be edited here`);
        if (original === content) fail(`“${path}” has not been changed`);
        return { id, kind: 'editFile', path, original, content };
      }
      case 'addEdge':
        return { id, kind: 'addEdge', from: filePath(o.from, 'Link'), to: filePath(o.to, 'Link'), note: text(o.note, 'Note of the link', 1000, false) };
      default:
        return fail('Unknown kind of change');
    }
  });

  const exists = (file: string) => !!model.modules[file];
  const created = new Set<string>();
  const renamed = new Set<string>();
  for (const op of ops) {
    const target = op.kind === 'renameFile' ? op.to : op.kind === 'addFile' ? op.path : null;
    if (op.kind === 'renameFile') {
      if (!exists(op.path)) fail(`“${op.path}” does not exist in the project`);
      if (renamed.has(op.path)) fail(`“${op.path}” is renamed twice`);
      renamed.add(op.path);
    }
    if (target === null) continue;
    if (exists(target)) fail(`“${target}” already exists`);
    if (created.has(target)) fail(`“${target}” appears twice among the proposed files`);
    created.add(target);
  }

  const known = (file: string) => exists(file) || ops.some((op) => op.kind === 'addFile' && op.path === file);
  const edited = new Set<string>();
  const symbolNames = new Set<string>();
  const edges = new Set<string>();
  for (const op of ops) {
    if (op.kind === 'renameSymbol') {
      const sym = model.symbols[op.symbolId] ?? fail(`The symbol “${op.symbolId}” does not exist in the project`);
      if (sym.name === op.to) fail(`“${sym.name}” already has that name`);
      if (model.symbols[renamedId(op.symbolId, op.to)]) fail(`“${op.to}” already exists in ${sym.file}`);
      if (symbolNames.has(op.symbolId)) fail(`“${sym.name}” is renamed twice`);
      symbolNames.add(op.symbolId);
    } else if (op.kind === 'editFile') {
      if (!exists(op.path)) fail(`“${op.path}” does not exist in the project`);
      if (edited.has(op.path)) fail(`“${op.path}” is edited twice`);
      edited.add(op.path);
    } else if (op.kind === 'addSymbol') {
      if (!known(op.file)) fail(`“${op.file}” exists neither in the project nor among the proposed files`);
      const id = symbolId(op.file, op);
      if (model.symbols[id]) fail(`“${id.slice(op.file.length + 1)}” already exists in ${op.file}`);
      if (symbolNames.has(id)) fail(`“${id.slice(op.file.length + 1)}” is proposed twice in ${op.file}`);
      symbolNames.add(id);
      const hasClass = op.parent === undefined || model.symbols[`${op.file}#${op.parent}`]?.kind === 'class'
        || ops.some((x) => x.kind === 'addSymbol' && x.symbolKind === 'class' && x.file === op.file && x.name === op.parent);
      if (!hasClass) fail(`The class “${op.parent}” does not exist in ${op.file}`);
    } else if (op.kind === 'addEdge') {
      for (const f of [op.from, op.to]) if (!known(f)) fail(`“${f}” exists neither in the project nor among the proposed files`);
      if (op.from === op.to) fail('A file cannot be linked to itself');
      const key = `${op.from}->${op.to}`;
      if (edges.has(key)) fail(`The link ${op.from} → ${op.to} is proposed twice`);
      edges.add(key);
    }
  }

  return { ops, note: text(body.note, 'Notes for the agent', 4000, false) };
}

const symbolId = (file: string, op: { name: string; parent?: string }) => `${file}#${op.parent ? `${op.parent}.` : ''}${op.name}`;

/** Id a symbol would have under another name: only the last name of `<file>#<Class>.<member>` changes. */
function renamedId(id: string, to: string): string {
  const hash = id.indexOf('#');
  const dot = id.lastIndexOf('.');
  return `${id.slice(0, dot > hash ? dot + 1 : hash + 1)}${to}`;
}

/**
 * Is this operation visible in the code by now? A file renamed by the same proposal counts under both names.
 * `textOf` gives the current text of a file.
 */
export function fulfilled(op: ProposalOp, model: ProjectModel, ops: ProposalOp[], textOf: (file: string) => string | null | undefined): boolean {
  const names = (file: string) => [file, ...ops.flatMap((o) => (o.kind === 'renameFile' && o.path === file ? [o.to] : []))];
  const moved = (id: string) => names(fileOfId(id)).map((f) => `${f}${id.slice(fileOfId(id).length)}`);
  switch (op.kind) {
    case 'renameFile': return !model.modules[op.path] && !!model.modules[op.to];
    case 'editFile': return names(op.path).some((f) => {
      const now = textOf(f);
      return typeof now === 'string' && editApplied(op.original, op.content, now);
    });
    case 'addFile': return !!model.modules[op.path];
    case 'renameSymbol': return moved(op.symbolId).every((id) => !model.symbols[id]) && moved(renamedId(op.symbolId, op.to)).some((id) => !!model.symbols[id]);
    case 'addSymbol': return names(op.file).some((f) => !!model.symbols[symbolId(f, op)]);
    case 'addEdge': {
      const from = new Set(names(op.from));
      const to = new Set(names(op.to));
      return model.edges.some((e) => from.has(fileOfId(e.from)) && to.has(fileOfId(e.to)));
    }
  }
}

const KIND_LABEL = { function: 'function', method: 'method', class: 'class' } as const;

/** The exact text handed to the agent. Deterministic, so the UI can show it before anything is sent. */
export function proposalPrompt(p: Proposal, model: ProjectModel, about?: { head: string; base: string }): string {
  const of = <K extends ProposalOp['kind']>(kind: K) => p.ops.filter((op): op is Extract<ProposalOp, { kind: K }> => op.kind === kind);
  const out: string[] = [
    'I reviewed the architecture of the project in CodeReViewer and I propose the changes below. Implement all of them.',
    ...(about ? [`They come from the review of \`${about.head}\`, checked out here, compared with \`${about.base}\`.`] : []),
    '',
    'Rules:',
    '- Do only what is listed, plus what is needed for the code to keep compiling and the tests to keep passing.',
    '- After every rename, update all the imports, calls, references and tests that use the old name.',
    '- To rename or move a file, use `git mv` if the project is a git repository.',
    '- Follow the style and conventions of the existing code (modules, exports, names).',
    '- Do not commit, and do not touch the configuration of the project unless it is needed.',
    '- At the end, summarize in a few lines what you did and anything you could not do.',
  ];
  const section = (title: string, lines: string[]) => { if (lines.length) out.push('', `## ${title}`, ...lines); };

  section('Files to rename', of('renameFile').map((op) => `- \`${op.path}\` → \`${op.to}\``));
  section('New files', of('addFile').map((op) => `- \`${op.path}\`${op.description ? `: ${op.description}` : ''}`));
  section('Symbols to rename', of('renameSymbol').map((op) => {
    const sym = model.symbols[op.symbolId];
    const owner = sym?.parent ? `${sym.parent.split('#').pop()}.` : '';
    return sym
      ? `- ${sym.kind} \`${owner}${sym.name}\` in \`${sym.file}\` (line ${sym.range.start}, \`${sym.signature}\`) → \`${op.to}\``
      : `- \`${op.symbolId}\` → \`${op.to}\``;
  }));
  section('New methods, functions and classes', of('addSymbol').flatMap((op) => [
    `- ${KIND_LABEL[op.symbolKind]} \`${op.parent ? `${op.parent}.` : ''}${op.name}\` in \`${op.file}\`${op.signature ? `, signature \`${op.signature}\`` : ''}`,
    `  What it must do: ${op.description}`,
  ]));
  section('New links between files', [
    ...(of('addEdge').length ? ['`A → B` means that A must import and really use something from B (not an unused import).'] : []),
    ...of('addEdge').map((op) => `- \`${op.from}\` → \`${op.to}\`${op.note ? `: ${op.note}` : ''}`),
  ]);
  const edits = of('editFile');
  section('Code to change', [
    ...(edits.length ? [
      'I typed these changes by hand in CodeReViewer: they are not in the files yet. Apply them exactly as they are. If a file has changed in the meantime, apply the same changes to its current version.',
      'Then update what depends on them (callers, types, tests), if needed.',
    ] : []),
    ...edits.flatMap((op) => {
      const patch = unifiedPatch(op.path, op.original, op.content)?.patch ?? '';
      // Longer than any fence inside the code
      const fence = '`'.repeat(Math.max(3, ...[...patch.matchAll(/`+/g)].map((m) => m[0].length + 1)));
      return ['', `\`${op.path}\``, `${fence}diff`, patch.trimEnd(), fence];
    }),
  ]);
  if (p.note) out.push('', '## Notes', p.note);
  return out.join('\n') + '\n';
}
