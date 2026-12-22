/**
 * Preload of the desktop shell page (sandboxed, CommonJS). Exposes the few calls the shell needs, see
 * `DesktopBridge` in src/model/desktop.ts; it runs in the main frame only, so the embedded UIs never see it.
 */
import { contextBridge, ipcRenderer } from 'electron';

const on = (channel: string) => (fn: (...args: unknown[]) => void) => {
  ipcRenderer.on(channel, (_e, ...args: unknown[]) => fn(...args));
};

contextBridge.exposeInMainWorld('desktop', {
  project: () => ipcRenderer.invoke('desktop:project'),
  onProject: on('desktop:project'),
  openProject: () => ipcRenderer.invoke('desktop:open'),
  newBaseline: () => ipcRenderer.invoke('desktop:new-baseline'),
  onMenu: on('desktop:menu'),
  setAgentCommand: (command: string) => ipcRenderer.invoke('desktop:agent-command', command),
  pty: {
    create: (size: { cols: number; rows: number }) => ipcRenderer.invoke('pty:create', size),
    write: (id: number, data: string) => ipcRenderer.send('pty:write', id, data),
    resize: (id: number, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
    kill: (id: number) => ipcRenderer.send('pty:kill', id),
    onData: on('pty:data'),
    onExit: on('pty:exit'),
  },
  hooks: {
    status: () => ipcRenderer.invoke('hooks:status'),
    install: () => ipcRenderer.invoke('hooks:install'),
    uninstall: () => ipcRenderer.invoke('hooks:uninstall'),
  },
});
