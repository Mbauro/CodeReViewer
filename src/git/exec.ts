import { execa } from 'execa';

export async function git(repo: string, args: string[], opts: { input?: string } = {}): Promise<string> {
  const { stdout } = await execa('git', args, { cwd: repo, input: opts.input, maxBuffer: 512 * 1024 * 1024, stripFinalNewline: false });
  return stdout;
}
