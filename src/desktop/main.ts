/**
 * CodeReViewer as a desktop app: one window per project with the live graph, the branch / pull request review and
 * terminals to talk to the agents, side by side. The two UIs are the ones the CLI serves, each from its own local
 * server instance; this file only starts them, frames them and runs the terminals.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, screen, session, shell,
  type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions,
} from 'electron';
import * as nodePty from 'node-pty';
import { currentBranch, repoRoot } from '../git/refs.js';
import { Workspace } from '../compare/workspace.js';
import { hooksInstalled, installHooks, uninstallHooks } from '../live/hooks.js';
import { publishSession } from '../live/registry.js';
import { LiveSession } from '../live/session.js';
import type { DesktopMenuAction, DesktopProject } from '../model/desktop.js';
import { startServer, type ServerOptions } from '../server/index.js';
import { DesktopSettings } from './projects.js';
import { PtyManager } from './pty.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(here, '../web');
const SHELL_ORIGIN = 'app://shell';
const SHELL_URL = `${SHELL_ORIGIN}/desktop.html`;
/** Marks a copy of the app started by this one to show a project on its own, next to the copy already running */
const NEW_INSTANCE = '--new-instance';

interface Served {
  url: string;
  close(): Promise<void>;
}

interface WindowContext {
  root: string;
  win: BrowserWindow;
  ptys: PtyManager;
  live: Served | null;
  liveSession: number;
  review: Served | null;
  /** Resolves when both UIs are being served */
  ready: Promise<void>;
  closed: boolean;
}

/**
 * Started from the Finder or the Dock, the app gets the bare system PATH, without the folders where `claude` (started
 * by the live session when proposals are confirmed) and `gh` usually are. They are taken from the user's shell.
 */
function adoptShellPath() {
  if (process.platform === 'win32') return;
  try {
    const out = execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', 'printf "\\n__PATH__%s__PATH__" "$PATH"'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const found = /__PATH__(.*)__PATH__/.exec(out)?.[1];
    if (!found) return;
    const dirs = [...new Set([...found.split(':'), ...(process.env.PATH ?? '').split(':')].filter(Boolean))];
    process.env.PATH = dirs.join(':');
  } catch { /* keep the PATH the app was given */ }
}

const contexts = new Map<number, WindowContext>();
let settings: DesktopSettings;

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

/**
 * The embedded UIs remember their layout and choices per origin, so a project gets the same two ports every time
 * (derived from its path); if one is taken, any free port will do.
 */
async function serve(root: string, slot: 0 | 1, opts: Omit<ServerOptions, 'port'>) {
  const port = 47000 + (createHash('sha1').update(root).digest().readUInt16BE(0) % 1000) * 2 + slot;
  try {
    return await startServer({ ...opts, port });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    return startServer({ ...opts, port: 0 });
  }
}

async function startLive(root: string): Promise<Served> {
  const live = await LiveSession.start(root);
  const { url, app: server } = await serve(root, 0, { live });
  // This is how the Claude Code hook finds the session watching the project
  const unpublish = publishSession(root, { port: Number(new URL(url).port), token: live.token });
  return { url, close: async () => { unpublish(); await live.close(); await server.close(); } };
}

/** The comparison UI, opened on the current branch like `codereviewer <repo>`; null outside git. */
async function startReview(root: string): Promise<Served | null> {
  let repo: string;
  try {
    repo = await repoRoot(root);
  } catch {
    return null;
  }
  const head = (await currentBranch(repo)) ?? 'HEAD';
  const workspace = new Workspace(repo, { kind: 'branch', head, base: '', staged: true }, 'origin', () => {});
  const { url, app: server } = await serve(root, 1, { workspace, apiKey: process.env.ANTHROPIC_API_KEY });
  return { url, close: () => server.close() };
}

function projectInfo(ctx: WindowContext): DesktopProject {
  if (!ctx.live) throw new Error('The live session is not running');
  return { root: ctx.root, name: path.basename(ctx.root), liveUrl: ctx.live.url, liveSession: ctx.liveSession, reviewUrl: ctx.review?.url ?? null, agentCommand: settings.agentCommand };
}

const isLocal = (url: string) => {
  try {
    const u = new URL(url);
    return url.startsWith(`${SHELL_ORIGIN}/`) || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
  } catch {
    return false;
  }
};

/** Starts serving a project for a window, which shows it from its next load of the shell page. */
function attach(win: BrowserWindow, root: string): WindowContext {
  const send = (channel: string, ...args: unknown[]) => { if (!win.isDestroyed()) win.webContents.send(channel, ...args); };
  const ctx: WindowContext = {
    root, win, live: null, liveSession: 1, review: null, closed: false, ready: Promise.resolve(),
    ptys: new PtyManager(nodePty.spawn, root, { data: (pty, data) => send('pty:data', pty, data), exit: (pty, code) => send('pty:exit', pty, code) }),
  };
  contexts.set(win.webContents.id, ctx);
  ctx.ready = (async () => {
    const [live, review] = await Promise.all([startLive(root), startReview(root)]);
    if (ctx.closed) { await Promise.allSettled([live.close(), review?.close()]); return; }
    ctx.live = live;
    ctx.review = review;
  })();
  ctx.ready.catch(() => {}); // reported to the page when it asks for the project

  win.setTitle(`${path.basename(root)} — CodeReViewer`);
  settings.addRecent(root);
  app.addRecentDocument(root);
  buildMenu();
  return ctx;
}

/** Ends what a window was running for its project: terminals, live session, review. */
function release(ctx: WindowContext) {
  ctx.closed = true;
  ctx.ptys.killAll();
  void Promise.allSettled([ctx.live?.close(), ctx.review?.close()]);
}

const windowOf = (root: string) => [...contexts.values()].find((c) => c.root === root);

/** Opens a project in a window of its own (or shows the window that already has it). */
function openProject(dir: string) {
  const root = path.resolve(dir);
  const existing = windowOf(root);
  if (existing) { existing.win.focus(); return; }

  const area = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(area.width, 1900), height: Math.min(area.height, 1200), minWidth: 900, minHeight: 560,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const id = win.webContents.id;

  // The window shows local pages only; anything else opens in the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url) && !isLocal(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame ? e.url !== SHELL_URL : !isLocal(e.url)) e.preventDefault();
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.on('closed', () => {
    const ctx = contexts.get(id);
    contexts.delete(id);
    if (ctx) release(ctx);
  });

  attach(win, root);
  void win.loadURL(SHELL_URL);
}

/** Replaces the project a window shows; its terminals are closed. */
function switchProject(ctx: WindowContext, dir: string) {
  release(ctx);
  attach(ctx.win, path.resolve(dir));
  void ctx.win.loadURL(SHELL_URL);
}

/** Another copy of the app, on its own, showing the project. */
function launchProcess(dir: string) {
  // Unpackaged, the app is `electron <main script> …`
  const dataDir = process.argv.filter((a) => a.startsWith('--user-data-dir='));
  const args = [...(app.isPackaged ? [] : [path.resolve(process.argv[1])]), path.resolve(dir), NEW_INSTANCE, ...dataDir];
  spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref();
  settings.addRecent(path.resolve(dir));
  buildMenu();
}

/** Opens a project chosen while a window is showing another: here, replacing it, or in a new process of the app. */
async function openFrom(ctx: WindowContext | undefined, dir: string) {
  const root = path.resolve(dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) { dialog.showErrorBox('Open project', `The folder no longer exists:\n${root}`); return; }
  if (!ctx || ctx.closed || windowOf(root)) { openProject(root); return; }
  const { response } = await dialog.showMessageBox(ctx.win, {
    type: 'question',
    message: `Where do you want to open “${path.basename(root)}”?`,
    detail: `${root}\n\nIn this window it replaces “${path.basename(ctx.root)}”: its terminals are closed and its live session ends. In a new process the app starts a second time, separate from this one.`,
    buttons: ['In this window', 'In a new process', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
  });
  if (ctx.closed) return;
  if (response === 0) switchProject(ctx, root);
  else if (response === 1) launchProcess(root);
}

/** Lets the user pick a folder, then opens it; `win` is the window the command came from, if any. */
async function chooseProject(win?: unknown) {
  const ctx = target(win);
  const options = { title: 'Open project', buttonLabel: 'Open', properties: ['openDirectory' as const] };
  const { canceled, filePaths } = await (ctx ? dialog.showOpenDialog(ctx.win, options) : dialog.showOpenDialog(options));
  if (!canceled && filePaths[0]) await openFrom(ctx, filePaths[0]);
}

/** Takes the code as it is now as the new reference: a fresh live session, the terminals keep running. */
async function newBaseline(ctx: WindowContext) {
  try {
    await ctx.ready;
    const old = ctx.live;
    ctx.live = null;
    await old?.close();
    ctx.ready = startLive(ctx.root).then(async (live) => {
      if (ctx.closed) { await live.close(); return; }
      ctx.live = live;
      ctx.liveSession++;
    });
    await ctx.ready;
    if (!ctx.closed) ctx.win.webContents.send('desktop:project', projectInfo(ctx));
  } catch (err) {
    dialog.showErrorBox('New baseline failed', (err as Error).message);
  }
}

/** The project window a menu command is for: the one it was chosen in, else the focused one. */
const target = (win?: unknown) => {
  const w = win instanceof BrowserWindow ? win : BrowserWindow.getFocusedWindow();
  return w ? contexts.get(w.webContents.id) : undefined;
};
const menuAction = (action: DesktopMenuAction) => (_item: unknown, win?: unknown) => target(win)?.win.webContents.send('desktop:menu', action);

function buildMenu() {
  const recent = settings.recent;
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    {
      label: 'File',
      submenu: [
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: (_item, win) => void chooseProject(win) },
        {
          label: 'Open Recent',
          submenu: recent.length
            ? [...recent.map((dir) => ({ label: dir, click: (_item: unknown, win?: unknown) => void openFrom(target(win), dir) })), { type: 'separator' as const }, { label: 'Clear Menu', click: () => { settings.clearRecent(); buildMenu(); } }]
            : [{ label: 'No Recent Projects', enabled: false }],
        },
        { type: 'separator' },
        { label: 'New Terminal', accelerator: 'CmdOrCtrl+T', click: menuAction('new-terminal') },
        { label: 'New Baseline', accelerator: 'CmdOrCtrl+Shift+B', click: (_item, win) => { const ctx = target(win); if (ctx) void newBaseline(ctx); } },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** The window a message is about. Only the shell page may call: not the UIs framed inside it. */
function contextOf(e: IpcMainEvent | IpcMainInvokeEvent): WindowContext {
  const ctx = contexts.get(e.sender.id);
  const frame = e.senderFrame;
  if (!ctx || !frame || frame !== e.sender.mainFrame || !frame.url.startsWith(`${SHELL_ORIGIN}/`)) throw new Error('forbidden');
  return ctx;
}

function registerIpc() {
  ipcMain.handle('desktop:project', async (e) => {
    const ctx = contextOf(e);
    await ctx.ready;
    return projectInfo(ctx);
  });
  ipcMain.handle('desktop:open', (e) => chooseProject(contextOf(e).win));
  ipcMain.handle('desktop:new-baseline', (e) => newBaseline(contextOf(e)));
  ipcMain.handle('desktop:agent-command', (e, command: unknown) => {
    contextOf(e);
    return settings.setAgentCommand(command);
  });

  ipcMain.handle('pty:create', (e, size: { cols?: unknown; rows?: unknown } | undefined) => contextOf(e).ptys.create(size ?? {}));
  const quiet = (fn: (ctx: WindowContext, ...args: unknown[]) => void) => (e: IpcMainEvent, ...args: unknown[]) => {
    try { fn(contextOf(e), ...args); } catch { /* not from the shell page: ignored */ }
  };
  ipcMain.on('pty:write', quiet((ctx, id, data) => ctx.ptys.write(Number(id), data)));
  ipcMain.on('pty:resize', quiet((ctx, id, cols, rows) => ctx.ptys.resize(Number(id), cols, rows)));
  ipcMain.on('pty:kill', quiet((ctx, id) => ctx.ptys.kill(Number(id))));

  ipcMain.handle('hooks:status', (e) => hooksInstalled(contextOf(e).root));
  ipcMain.handle('hooks:install', async (e) => { await installHooks(contextOf(e).root); return true; });
  ipcMain.handle('hooks:uninstall', async (e) => { await uninstallHooks(contextOf(e).root); return false; });
}

/** Folders named on the command line (`electron dist/desktop/main.js <dir>`, or the packaged app with a path). */
function foldersIn(argv: string[], cwd: string): string[] {
  return argv
    .filter((a) => !a.startsWith('-'))
    .map((a) => path.resolve(cwd, a))
    .filter((p) => existsSync(p) && statSync(p).isDirectory());
}

const standalone = process.argv.includes(NEW_INSTANCE);
if (!standalone && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName('CodeReViewer');
  if (standalone) {
    // Two copies cannot share the browser storage: this one keeps its own, per project
    const dir = foldersIn(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd())[0] ?? 'none';
    app.setPath('sessionData', path.join(app.getPath('userData'), 'instances', createHash('sha1').update(dir).digest('hex').slice(0, 12)));
  }
  app.on('second-instance', (_e, argv, cwd) => {
    const dirs = foldersIn(argv.slice(app.isPackaged ? 1 : 2), cwd);
    if (dirs.length) dirs.forEach(openProject);
    else BrowserWindow.getAllWindows()[0]?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  // Started from a terminal: Ctrl+C closes the windows too, so sessions and shells are cleaned up
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.quit());

  void app.whenReady().then(async () => {
    settings = new DesktopSettings(path.join(app.getPath('userData'), 'settings.json'));
    adoptShellPath();

    // The shell page and its assets, from the prebuilt UI folder
    protocol.handle('app', (req) => {
      const url = new URL(req.url);
      const file = path.resolve(WEB_ROOT, decodeURIComponent(url.pathname).replace(/^\/+/, ''));
      if (url.host !== 'shell' || !file.startsWith(WEB_ROOT + path.sep)) return new Response(null, { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));

    registerIpc();
    buildMenu();

    if (!existsSync(path.join(WEB_ROOT, 'desktop.html'))) {
      dialog.showErrorBox('CodeReViewer', 'UI not found: run `npm run build` before starting the app.');
      app.quit();
      return;
    }
    const dirs = foldersIn(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
    if (dirs.length) dirs.forEach(openProject);
    else if (settings.recent[0]) openProject(settings.recent[0]);
    else await chooseProject();
    if (!BrowserWindow.getAllWindows().length) app.quit();
  });
}
