/** What the desktop shell knows about the project its window shows. */
export interface DesktopProject {
  root: string;
  name: string;
  /** Local UI of the live session */
  liveUrl: string;
  /** Grows every time the live session is restarted (new baseline), so the page knows to load it again */
  liveSession: number;
  /** Local UI of the branch / pull request comparison; null when the folder is not in a git repository */
  reviewUrl: string | null;
  /** Command typed into the terminal by "Avvia agente" */
  agentCommand: string;
}

export type DesktopMenuAction = 'new-terminal';

/** API the preload script exposes to the shell page (and to nothing else). */
export interface DesktopBridge {
  project(): Promise<DesktopProject>;
  onProject(fn: (p: DesktopProject) => void): void;
  /** Lets the user choose another project folder, then asks where to open it */
  openProject(): Promise<void>;
  /** Takes the code as it is now as the new reference of the live session; the terminals keep running */
  newBaseline(): Promise<void>;
  onMenu(fn: (action: DesktopMenuAction) => void): void;
  setAgentCommand(command: string): Promise<string>;
  pty: {
    create(size: { cols: number; rows: number }): Promise<number>;
    write(id: number, data: string): void;
    resize(id: number, cols: number, rows: number): void;
    kill(id: number): void;
    onData(fn: (id: number, data: string) => void): void;
    onExit(fn: (id: number, exitCode: number) => void): void;
  };
  hooks: {
    status(): Promise<boolean>;
    install(): Promise<boolean>;
    uninstall(): Promise<boolean>;
  };
}
