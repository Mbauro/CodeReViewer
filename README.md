# CodeReViewer

A local app to review code visually and to follow an AI coding agent while it works.

- **Review**: a branch or a pull request as a graph of what changed and what it affects, with the endpoints before and after, and the diffs.
- **Live**: the same graph for your working folder, updated at every file written by you or by an agent.
- **Edit**: in both, change the code or the diagram on screen and send the changes to Claude Code, which applies them.

The analysis runs on your machine. Code goes to Anthropic only when you ask for it, with *Explain* or *Send to Claude Code*.

## Install

Requires Node.js 20+ and git. Optional: `gh` for pull requests, the `claude` CLI for *Edit*, an Anthropic API key for *Explain*.

```bash
npm install
npm run build
npm link        # adds the `codereviewer` command
```

## Start

**Desktop app** (macOS), with Live, Review and terminals in one window:

```bash
codereviewer [folder]          # from the command line; default: the current folder
npm run desktop:install        # or put it in Applications and open it from there
```

Quit the app and run `npm run desktop:install` again to update the installed copy.

**Browser**:

```bash
codereviewer [folder] --browser                      # Review of the current branch
codereviewer [folder] --base main --head my-branch   # Review of a branch
codereviewer [folder] --pr 123                       # Review of a pull request
codereviewer live [folder]                           # Live
```

`codereviewer --help` lists all the options.

## Supported languages

**JavaScript and TypeScript** (Node.js, ESM and CommonJS). Endpoints are recognized in **Fastify** and **Express**, HTTP calls in **fetch** and **axios**.
