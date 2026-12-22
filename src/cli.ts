#!/usr/bin/env node
import { Command } from 'commander';
import open from 'open';
import { git } from './git/exec.js';
import { currentBranch, defaultBase, repoRoot, resolvePullRequest, resolveRefs } from './git/refs.js';
import { buildReview } from './review.js';
import path from 'node:path';
import { startServer } from './server/index.js';
import { LiveSession } from './live/session.js';
import { Workspace } from './compare/workspace.js';
import type { CompareSelection } from './model/compare.js';
import { installHooks, uninstallHooks } from './live/hooks.js';
import { publishSession } from './live/registry.js';
import { launchDesktop, needsBrowser } from './desktop/launch.js';

const program = new Command()
  .name('codereviewer')
  .enablePositionalOptions() // options after a subcommand belong to it (both have --port)
  .description('Opens a project in the desktop app: live graph, plan, review of branches and pull requests, terminals. With --browser, or when a comparison is named (--base, --head, --pr), opens the review in the browser. Runs locally.')
  .argument('[folder]', 'project folder', '.')
  .option('--browser', 'open the review in the browser instead of the desktop app')
  .option('-b, --base <ref>', 'base branch/commit (default: origin/HEAD, main or master)')
  .option('-h, --head <ref>', 'head branch/commit', 'HEAD')
  .option('--pr <number>', 'GitHub pull request number (uses the `gh` CLI and fetches from the remote)')
  .option('--remote <name>', 'remote used with --pr', 'origin')
  .option('-p, --port <number>', 'port for the local UI (browser)', '4870')
  .option('--no-open', 'only start the server of the browser UI, without opening it')
  .helpOption('--help', 'display help')
  .option('--classic', 'open the previous review UI (overview, Mermaid module and call graphs) for the given refs')
  .action(async (repoArg: string, opts: { base?: string; head: string; pr?: string; remote: string; port: string; open: boolean; classic?: boolean; browser?: boolean }, command: Command) => {
    const typed = <T>(name: string, value: T) => (command.getOptionValueSource(name) === 'cli' ? value : undefined);
    if (!needsBrowser({ ...opts, head: typed('head', opts.head), port: typed('port', opts.port) })) {
      console.log(`CodeReViewer: opening ${await launchDesktop(repoArg)} in the app (use --browser for the browser)`);
      return;
    }
    const repo = await repoRoot(repoArg);
    const apiKey = process.env.ANTHROPIC_API_KEY;
    const log = (m: string) => console.log(`  • ${m}`);
    let url: string;
    if (opts.classic) {
      const refs = opts.pr
        ? await resolvePullRequest(repo, Number(opts.pr), opts.remote)
        : await resolveRefs(repo, opts.base ?? (await defaultBase(repo)), opts.head);
      console.log(`CodeReViewer: ${refs.baseRef} ← ${refs.headRef} in ${repo}`);
      const started = Date.now();
      const review = await buildReview(refs, log);
      console.log(`  ✓ analysis done in ${((Date.now() - started) / 1000).toFixed(1)}s — ${review.data.files.length} files changed`);
      ({ url } = await startServer({ review, port: Number(opts.port), apiKey }));
    } else {
      // Opens on what the command line names; branches and pull requests can then be picked in the UI
      const head = opts.head === 'HEAD' ? (await currentBranch(repo)) ?? 'HEAD' : opts.head;
      const initial: CompareSelection = opts.pr
        ? { kind: 'pr', number: Number(opts.pr) }
        : { kind: 'branch', head, base: opts.base ?? '', staged: true }; // no --base: the UI uses the last one chosen, or the default
      console.log(`CodeReViewer: ${repo}`);
      ({ url } = await startServer({ workspace: new Workspace(repo, initial, opts.remote, log), port: Number(opts.port), apiKey }));
    }
    console.log(`\n  UI: ${url}  (local only)`);
    console.log(apiKey ? '  AI: Claude enabled via ANTHROPIC_API_KEY' : '  AI: disabled until you enter an Anthropic API key in the UI');
    console.log('  Press Ctrl+C to stop.\n');
    if (opts.open) await open(url).catch(() => {});
  });

program
  .command('live')
  .description('Follow a working tree while an AI agent edits it: live architecture graph, changes and their impact')
  .argument('[dir]', 'project directory to watch', '.')
  .option('-p, --port <number>', 'port for the local UI', '4870')
  .option('--no-open', 'do not open the browser')
  .action(async (dir: string, opts: { port: string; open: boolean }) => {
    const root = path.resolve(dir);
    console.log(`CodeReViewer live: ${root}`);
    const started = Date.now();
    const live = await LiveSession.start(root);
    console.log(`  ✓ baseline taken in ${((Date.now() - started) / 1000).toFixed(1)}s — ${live.state().files.length} source files`);
    const { url, app } = await startServer({ live, port: Number(opts.port) });
    const unpublish = publishSession(root, { port: Number(new URL(url).port), token: live.token });
    const stop = () => { unpublish(); void live.close().then(() => app.close()).finally(() => process.exit(0)); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    console.log(`\n  UI: ${url}  (local only)`);
    console.log('  Changes are compared with the code as it is right now.');
    console.log(`  To label edits with the Claude Code tool that made them: codereviewer hooks install ${dir}`);
    console.log('  Press Ctrl+C to stop.\n');
    if (opts.open) await open(url).catch(() => {});
  });

const hooks = program.command('hooks').description('Claude Code hooks that tell a live session which tool made each edit');
hooks
  .command('install')
  .argument('[dir]', 'project directory', '.')
  .description('add the hooks to <dir>/.claude/settings.local.json')
  .action(async (dir: string) => console.log(`Hooks installed in ${await installHooks(path.resolve(dir))}`));
hooks
  .command('uninstall')
  .argument('[dir]', 'project directory', '.')
  .description('remove the hooks from <dir>/.claude/settings.local.json')
  .action(async (dir: string) => {
    const file = await uninstallHooks(path.resolve(dir));
    console.log(file ? `Hooks removed from ${file}` : 'No settings file: nothing to remove');
  });

program.parseAsync().catch((err: Error) => {
  console.error(`codereviewer: ${err.message}`);
  process.exit(1);
});
