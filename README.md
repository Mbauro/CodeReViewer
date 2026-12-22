# CodeReViewer

A **local** tool to review pull requests visually as well as textually, and to watch an AI coding agent change your code as it happens.

- **Static analysis** (TypeScript Compiler API through `ts-morph`) of *both* versions of the repository (base and head) → symbols, imports, call graph, Fastify and Express routes, HTTP calls made by clients.
- **Deterministic diagrams** with [Mermaid](https://mermaid.js.org), generated from the static model (no AI):
  - *Architecture*: changed files and their direct dependencies (added and removed imports are colored).
  - *Interactions*: call graph of the changed functions and methods, with their callers and callees.
  - *Functions of a file*: the functions and methods of a file, who calls them and what they call, before ∪ after.
  - *Endpoint flows*: sequence diagram client → route → handler → services, **before and after** the PR.
- Colors: 🟩 added · 🟥 removed (struck through) · 🟧 modified. Every element is clickable and opens the **diff** (diff2html) at the right line; for files the PR does not touch it shows the source.
- The **Code** tab highlights the code in the language of the file (the whole file is parsed, so multi-line comments and strings are right) while keeping added and removed lines and the changes inside a line. **⌘-click** (left or right button; Ctrl-click outside macOS) on a method, a variable, a type or an import goes to its definition, in another file too; done **on the definition itself** it goes to what implements it (the classes of an interface, the methods that fulfil it) or, when nothing implements it, to where it is used. With several targets a menu opens with file, line and a preview to choose from (Esc or a click outside closes it). For JS/TS it uses the TypeScript language service, on both versions of the code.
- **Flow diagram of any function**: right-click inside a function or a method in the Code tab → “Flow diagram” opens the sequence diagram of the calls that start there (not only from endpoints). It stays readable because it follows only code of the project, for 2 levels (adjustable from 1 to 6), opens each function once and stops at 25 arrows, saying how many are left out; deeper calls are marked with ▸ and open with a click. Calls made only under a condition, in a loop or in a `catch` are drawn inside a box that says when (`if …`, `else`, `for each …`, `on error`), and `throw new X()` is labeled as such. Methods of objects returned by factories (`return { register() {} }`), dependencies passed as parameters and Express routes with the prefix of `app.use` are followed too.
- The **Functions** tab shows the **graph of the functions of the file** (methods of classes included, as `Class.method()`), with arrows from function to function towards who calls them and what they call in other files; every function is clickable and opens the code. The UML class diagram is not offered for now. Calls made through an interface (or an abstract class) continue to what implements it, classes and typed objects, with a dashed “implemented by” arrow: so the graph of a file also shows who calls its functions through the interface. Test doubles do not count as implementations.
- **Claude** only comes in afterwards, on request, to explain the PR, a file or a flow.

## Requirements

- Node.js ≥ 20, `git`
- optional: an authenticated `gh` (only for pull requests)
- optional: an Anthropic API key for the AI explanations

## Installation

```bash
npm install
npm run build
npm link        # makes the `codereviewer` command available
```

## Usage

```bash
codereviewer /path/to/project     # opens the project in the desktop app (without a path: the current folder)
```

Everything is in one window: the live graph, the branch / PR review and the terminals where you talk to the
agents. The command returns right away and the app stays open; if it is already running, the project opens in a new
window of it. The desktop app is made for macOS.

- **Live** and **Review**, in the bar on the left, are described below, each with its own local
  server; switching does not lose their state. *Review* is disabled when the folder is not in a git repository.
- **Terminal**: closed until you open it from the bar on the left. A login shell in the project folder, on the right or at the bottom, with tabs (⌘T). **Start agent**
  types into the active terminal the command written next to it (`claude`, or `cursor-agent`…, remembered between
  runs): the agent is its real CLI, with login, slash commands and MCP. Every file it writes shows up in the graph.
- **Label steps**: installs or removes the Claude Code hooks of the project (like `codereviewer hooks install`),
  only when you ask. Applies to Claude Code sessions started afterwards.
- **New baseline** in Live, or **File → New Baseline** (⇧⌘B): starts again from the code as it is now, without closing the terminals.
- **File → Open Project…** (⌘O), **Open Recent**, or the name of the project at the top: choose the
  folder and the app asks where to open it. *In this window* replaces the current project (its terminals are
  closed); *In a new process* starts a second, independent copy of the app, with its own window and its own layout
  preferences.

The terminal talks to the app over Electron IPC, not HTTP: no shell is reachable from a local port, and the two
framed interfaces have no access to the terminal. The window loads local pages only; external links open in the
browser.

### As a Mac app

```bash
npm run desktop:install      # builds the app and puts CodeReViewer in the Applications folder
```

Then open it from Applications, Launchpad or Spotlight, and keep it in the Dock if you like: it opens the last project,
or asks for a folder the first time. It is a copy of the code as it was when installed: quit it and run the command again to update
it. It is signed for your Mac only; to give it to others it would need an Apple Developer certificate.

From the sources, without installing:

```bash
npm run desktop -- <project-folder>      # builds and opens the app (without a folder: the last project, or the folder picker)
npm run desktop:start -- <folder>        # as above, without rebuilding
npm run desktop:pack                     # only creates release/mac-*/CodeReViewer.app, without installing it
```

### In the browser

```bash
codereviewer /path/to/repo --browser     # Review, on the current branch
codereviewer live /path/to/project       # Live
```

The interfaces are the same, without the terminals. `--base`, `--head`, `--pr`, `--port`, `--no-open` and `--classic`
always use the browser: the app does not take them yet, there you choose what to compare in *Review*.

## Review: a branch or a pull request

On the left there is what changes: the **endpoints** touched, the files, and the **impact map**. The review opens on
the first changed endpoint, with the steps it ran **before** and the ones it runs **after** side by side, and under
them the code of the step that makes the difference (click another step for its code; *Show sequence diagrams* draws
both versions). A file has three tabs: *Overview* (what changed in it, what it uses and what uses it), *Code* and
*Functions*. The impact map shows the changed files in the first column (green added, yellow modified, red removed)
and in purple, one column per step, the **affected** ones: files that did not change but use something that did.

**Mark reviewed** ticks off an endpoint or a file; the marks are kept in the browser for these exact two versions of
the code, so new commits start a new review. **Explain** asks Claude about what is open.

At the top you choose what to look at:

- **Branch**: any local or remote branch. The changes are those made on the branch since it split from the
  *compared to* branch (the same meaning as a PR: merge-base). The comparison branch you choose is remembered for
  that repository.
- **With staged files / With all local changes / Commits only**: only for the branch you are on, what to add to its
  commits: the files staged with `git add` (the default), everything on disk not committed yet, or nothing. To see *only* the staging
  area, choose the same branch as the comparison.
- **Pull requests**: lists the open PRs on GitHub (through `gh`); choose one to see it in the same graph.

Remote branches are those already fetched: run `git fetch` to update them.

```bash
# open a comparison or a PR directly, in the browser
codereviewer /path/to/repo --base develop --head feature/avatar
codereviewer /path/to/repo --pr 123

# options
#   -b, --base <ref>    default: the one chosen last in the UI, else origin/HEAD, main or master
#   -h, --head <ref>    default: the current branch
#   -p, --port <n>      default: 4870
#   --no-open           only start the server, without opening the browser
#   --browser           the browser instead of the app, on the current branch
#   --classic           the old interface (overview + Mermaid diagrams of modules and calls)
```

For the AI explanations: `export ANTHROPIC_API_KEY=...` before starting, or enter the key in the UI (*Explain*).
Model: `claude-opus-5-5` (adaptive thinking, streaming).

### Demo

```bash
npm run fixture                       # creates test/fixtures/out (a Fastify app + a "feature" branch)
node dist/cli.js test/fixtures/out --base main --head feature
```

## Live mode: watching an AI agent change the code

*Live* in the app, or in the browser:

```bash
codereviewer live <project-folder>      # options: -p/--port, --no-open
```

It shows what changed since the start and what feels it, as a graph that is updated at every write to disk, whoever
makes it (Claude Code, Cursor, Copilot, you). The changed files are in the first column; each column to the right is
one step further from the change. *View options* → *Show the whole project* gives the map of all the files grouped by
folder (arrows = imports, calls, inheritance and HTTP calls between files).

- the written file **pulses** right away, then takes its color: green = added, yellow = modified, red = removed;
- in purple what is **affected** by it: files that did not change but *use* something that did, in a chain. What
  counts is actual use, not a mere import: a file is affected if it names a changed declaration (function, type,
  constant, class), calls a changed method, or calls over HTTP an endpoint whose handler is affected. Adding a
  method to a class does not impact those who use its other methods. The number on the node is the distance from
  the change, and *Show impact up to* decides how far to follow the chain;
- click a file: what changed in it, its diff since the start and the graph of its functions. The *Activity* panel has
  the history of the steps (click one to see again what it wrote and what that step alone affected), the changed
  files and the endpoints involved, with what they run. The chips above the graph highlight one kind of file.

The comparison is with **the code as it was when the session started** (not with the last commit): it works with
uncommitted changes and in folders without git. Restart to begin from scratch.

If during the session it is **git** that rewrites files (branch switch, pull, merge, rebase, reset), those files are
not changes: they become the new baseline and a `git checkout` / `git pull` step appears in the history. Changes
made before stay visible, and a commit does not make them disappear.

### Knowing which tool made the change (Claude Code)

```bash
codereviewer hooks install <project-folder>     # and `hooks uninstall` to remove them
```

It adds to `<folder>/.claude/settings.local.json` (personal, not to be committed) two `PreToolUse` / `PostToolUse`
hooks that notify the live session watching that folder: every step is labeled with the tool (Edit, Write, Bash…)
and the node already pulses when the agent is about to write. The hook prints nothing, runs in the background and
always exits with 0: if no live session is running it does nothing.

## Editing: from what you are looking at to the agent

*Live* and *Review* are not only for reading: press **Edit** and change what is on screen.

**The code.** With a file (or an endpoint, in Review) open, its code becomes an editor in the same place: type what you
want. The lines you change are marked, and each change can be undone on its own; *Structure* renames or adds functions
without writing them. On **Done** the app recognizes what you changed (which functions, which lines) and lists it, ready
to be sent. The files on disk are not touched: Claude Code gets the exact diff, applies it and updates what depends on it.

**The diagram.** On the graph, use the tools at the bottom (*View options* → *Show the whole project* to reach files that are not in it):

- **rename a file**: double-click its node (or *Rename file…* in its panel);
- **add a file**: the *New file* tool with any path, or `+` in the header of a folder on the map of the whole project;
- **link two files**: the *Link* tool, then the two files; or drag from the dot on the right edge of a file to another (`A → B` = “A must use B”);
- **methods and functions**: the *Function* tool, then a file (or just click the file): rename the existing ones, or add a function, a method
  or a class with an (optional) signature and a **description of what it must do**.

Everything stays a **draft** (dashed blue on the graph, saved in the page storage): no file is touched. The draft
belongs to what you are looking at: each comparison in Review (a branch and its base, or a pull request) has its own,
and so does the live session of the project. **Done** shows the changes to send; closing the list keeps them, and *N changes to send* opens it again. *View
prompt* shows the exact text the agent will get. **Send to Claude Code** starts Claude Code in the background in
the project folder (`claude -p`, so the `claude` CLI must be installed and logged in) and in Live the graph shows, as
always, the files it writes. The proposed elements become real as they appear in the code; the panel shows the output
of the agent, how many proposals are done, and at the end the ones left out, which you can put back in the draft.
*Stop* interrupts the agent. Later confirmations continue the same conversation, so the agent remembers what it
already did. This agent is separate from the ones in the app's terminals.

The agent runs with `--permission-mode acceptEdits`: file edits are accepted without asking, everything else (shell
commands included) follows the permissions already configured for that project in Claude Code. Started from the
Finder or the Dock, the app looks for `claude` in the `PATH` of your login shell; to use another executable:
`CODEREVIEWER_CLAUDE_BIN=/path/to/claude`.

In **Review**, Claude Code works on the files on disk, so the changes can be sent only when the branch (or the pull
request) under review is the one checked out; for the others you can draw and see the prompt. When the agent ends, the
comparison is made again **with all local changes**: the commits of the branch plus what is on disk, new source files
included. The same choice is in the menu next to the branches. Live and Review never run two agents on the same project
at once.

## Privacy

- The server listens on `127.0.0.1` only, checks the `Host` header and accepts JSON bodies only.
- The UI is prebuilt and served locally (Mermaid, diff2html, highlight.js and the Google Sans fonts are in the bundle): no CDN, no telemetry. The CSP of the page allows connections to the local origin only.
- The base and head snapshots are extracted with `git archive` into temporary folders (removed when the analysis ends): the working tree, the index and the worktrees of the repository are not touched.
- The app itself calls only `api.anthropic.com`, and **only** when you press *Explain*. Before the first send you can see exactly what is sent (the diff + a summary of the static analysis, never the whole repository).
- A key entered in the UI stays in the memory of the process and is never written to disk or to logs.
- Pull requests contact GitHub through `gh` (the list) and `git fetch` (the chosen PR is fetched into `refs/codereviewer/`), that is, the remote of your repository. The staging area is only read; *With all local changes* works on a copy of it and leaves in `.git` only unreferenced objects, which `git gc` removes.
- In Live and in Review the code of the project is only read, and nothing but *Explain* leaves the machine, **until you send the changes drawn on the diagram**: only then Claude Code is started, which edits the files and talks to Anthropic with your account and your permissions. Before sending, *View prompt* shows exactly what it is given. The session publishes its port and token in a file readable only by your user in the system temporary folder (removed on exit): this is how the Claude Code hook finds it, and without that token the server rejects the events.

## Language support

Today: **Node.js** (JS/TS, ESM and CommonJS), the **Fastify** framework (`fastify.get/post/...`, `fastify.route({...})`, prefixes from `register(plugin, { prefix })`, nested ones and `fastify-plugin` too), **Express** routers (`router.get/post/...`, prefixes from `app.use('/prefix', router)`) and **fetch / axios** HTTP clients (also `${BASE}/path/${id}`).

To add a language, implement `LanguageAdapter` (`src/languages/adapter.ts`) producing a `ProjectModel` (`src/model/types.ts`) and register it in `src/languages/registry.ts`. Comparison, diagrams, UI and AI work on the model only and do not change.

## Known limits

- Calls are resolved with the TypeScript type checker without `node_modules` (no dependencies are installed): calls to external libraries or through values that cannot be typed (e.g. `any`, dynamic dependency injection) are not in the call graph. In plain JS, a call on an injected dependency is matched by name when only one function fits (`userRepository.create()` → `userRepository.js`).
- Calls at module level (outside functions) are not attributed to a symbol.
- Fastify instances are recognized heuristically when types are not available (`fastify`, `app`, `server`, parameters typed `FastifyInstance`, variables created by `Fastify()`).
- Maximum depth of endpoint flows: 4 levels of calls.
- Conditions in flow diagrams: several calls to the same function are drawn as one arrow, inside the blocks they all share; calls after an early `return` are drawn as unconditional.
- Live: only JS/TS source files are in the graph (other written files appear in the history); a renamed file shows as removed + added; `node_modules`, `dist`, build folders and those starting with `.` are not watched. The impact follows references by name, calls and inheritance resolved statically: what is said above applies to what the analysis cannot see. Imports used only for their side effects (`import './x'`), dynamic `import()` and `require` are not followed, nor is access to the fields of a class (a change to the fields does impact whoever uses the class).

## Development

```bash
npm test             # vitest: analysis, diagrams (snapshots), diff parser, Claude client against a mock
npm run typecheck
npm run dev -- <repo> --base main --head feature   # browser UI, server from sources (needs `npm run build:web`)
npm run dev -- live <folder>                        # live mode from sources
```

Layout: `src/git` (refs, snapshots, diff) · `src/languages` (adapters, incremental analysis) · `src/analysis` (comparison, route↔client, flows, impact) · `src/diagrams` (Mermaid generators) · `src/live` (session, watcher, hooks) · `src/desktop` (Electron app: windows, terminals, settings; `web/src/desktop` = the window) · `src/ai` (Claude) · `src/server` · `web/` (React + Vite; `web/src/live` = Live, the graph and its editor, with React Flow + dagre; `web/src/compare` = Review; `web/src/components` = shared parts).
