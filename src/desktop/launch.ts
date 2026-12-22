import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** What was typed on the command line that decides between the desktop app and the browser. */
export interface OpenChoice {
  browser?: boolean;
  classic?: boolean;
  base?: string;
  /** Set only when typed: the default values do not count */
  head?: string;
  pr?: string;
  port?: string;
  open?: boolean;
}

/** The app opens a folder and nothing more precise: a comparison, a port or the classic UI need the browser. */
export function needsBrowser(o: OpenChoice): boolean {
  return Boolean(o.browser || o.classic) || o.open === false || [o.base, o.head, o.pr, o.port].some((v) => v !== undefined);
}

/** Opens a folder in the desktop app and lets go of it: the terminal is free again, the app stays open. */
export async function launchDesktop(dir: string): Promise<string> {
  const root = path.resolve(dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`${root} is not a folder`);
  // From the sources (`npm run dev`) this file is in src/: the app always runs from the build
  const main = fileURLToPath(new URL('../../dist/desktop/main.js', import.meta.url));
  if (!existsSync(main)) throw new Error('the desktop app is not built: run `npm run build`, or use --browser');
  let electron: string;
  try {
    // Outside Electron, this package exports the path of its executable
    electron = createRequire(import.meta.url)('electron') as string;
  } catch {
    throw new Error('Electron is not installed: run `npm install` in the CodeReViewer folder, or use --browser');
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // set in the terminals of some editors; it would start plain Node
  const child = spawn(electron, [main, root], { detached: true, stdio: 'ignore', env });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.unref();
  return root;
}
