import { execa } from 'execa';
import { git } from './exec.js';

export interface ResolvedRefs {
  repo: string;
  baseRef: string;
  headRef: string;
  /** merge-base commit: what a PR would be compared against */
  baseSha: string;
  headSha: string;
  title?: string;
  /** Compare against the staging area (index) of the working tree instead of the head commit */
  staged?: boolean;
  /** Set when the changes on disk are included: `headSha` is then a tree with them, and this is the commit they are on */
  commit?: string;
  /** Pull request number, when the comparison is a PR */
  pr?: number;
}

export interface BranchInfo {
  /** Short name as git prints it: `feature/x` or `origin/feature/x` */
  name: string;
  kind: 'local' | 'remote';
  sha: string;
  /** Unix seconds of the last commit */
  updatedAt: number;
}

export interface PullRequestInfo {
  number: number;
  title: string;
  author: string;
  headRef: string;
  baseRef: string;
  draft: boolean;
  updatedAt: string;
  url: string;
}

/** Branch a PR from this repository would normally target. */
export async function defaultBase(repo: string): Promise<string> {
  try {
    const ref = (await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])).trim();
    if (ref) return ref;
  } catch { /* no origin/HEAD */ }
  for (const candidate of ['main', 'master', 'develop']) {
    try {
      await git(repo, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]);
      return candidate;
    } catch { /* try next */ }
  }
  throw new Error('Could not determine a base branch: pass --base <ref>');
}

/** Name of the checked-out branch, or null when HEAD is detached. */
export async function currentBranch(repo: string): Promise<string | null> {
  try {
    return (await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim() || null;
  } catch {
    return null;
  }
}

/** Local and remote-tracking branches, most recently committed first. */
export async function listBranches(repo: string): Promise<BranchInfo[]> {
  const out = await git(repo, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(objectname)%09%(committerdate:unix)', 'refs/heads', 'refs/remotes']);
  const branches: BranchInfo[] = [];
  for (const line of out.split('\n').filter(Boolean)) {
    const [ref, sha, date] = line.split('\t');
    const remote = ref.startsWith('refs/remotes/');
    const name = ref.replace(/^refs\/(heads|remotes)\//, '');
    if (remote && name.endsWith('/HEAD')) continue;
    branches.push({ name, kind: remote ? 'remote' : 'local', sha, updatedAt: Number(date) });
  }
  return branches;
}

export function parsePullRequests(json: string): PullRequestInfo[] {
  const rows = JSON.parse(json) as Array<{ number: number; title: string; author?: { login?: string }; headRefName: string; baseRefName: string; isDraft: boolean; updatedAt: string; url: string }>;
  return rows.map((r) => ({ number: r.number, title: r.title, author: r.author?.login ?? '', headRef: r.headRefName, baseRef: r.baseRefName, draft: r.isDraft, updatedAt: r.updatedAt, url: r.url }));
}

/** Open pull requests of the repository's GitHub remote, through the `gh` CLI. */
export async function listPullRequests(repo: string): Promise<PullRequestInfo[]> {
  const { stdout } = await execa('gh', ['pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number,title,author,headRefName,baseRefName,isDraft,updatedAt,url'], { cwd: repo });
  return parsePullRequests(stdout);
}

export async function repoRoot(dir: string): Promise<string> {
  return (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
}

async function revParse(repo: string, ref: string): Promise<string> {
  return (await git(repo, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
}

export async function resolveRefs(repo: string, base: string, head: string, opts: { staged?: boolean } = {}): Promise<ResolvedRefs> {
  const headSha = await revParse(repo, head);
  const baseTip = await revParse(repo, base);
  const baseSha = (await git(repo, ['merge-base', baseTip, headSha])).trim();
  return { repo, baseRef: base, headRef: head, baseSha, headSha, staged: opts.staged || undefined };
}

/**
 * Resolve a GitHub PR through the `gh` CLI (contacts only the repository's own GitHub remote).
 */
export async function resolvePullRequest(repo: string, pr: number, remote = 'origin'): Promise<ResolvedRefs> {
  const { stdout } = await execa('gh', ['pr', 'view', String(pr), '--json', 'baseRefName,headRefName,title'], { cwd: repo });
  const info = JSON.parse(stdout) as { baseRefName: string; headRefName: string; title: string };
  const localHead = `refs/codereviewer/pr-${pr}`;
  await git(repo, ['fetch', '--quiet', remote, `+pull/${pr}/head:${localHead}`, `+${info.baseRefName}:refs/codereviewer/pr-${pr}-base`]);
  const refs = await resolveRefs(repo, `refs/codereviewer/pr-${pr}-base`, localHead);
  return { ...refs, baseRef: info.baseRefName, headRef: info.headRefName, title: info.title, pr };
}
