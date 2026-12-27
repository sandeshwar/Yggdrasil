import { execFileSync } from 'node:child_process';

// Use only disposable files created by the desktop walkthroughs.
export function commitSource(dir) {
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-C',
        dir,
        '-c',
        'core.hooksPath=.disabled',
        '-c',
        'core.autocrlf=false',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Trace',
        '-c',
        'user.email=trace@example.org',
        ...args,
      ],
      { encoding: 'utf8' },
    ).trim();
  git('init', '-q');
  git('add', '--all');
  git('commit', '-qm', 'Trace source');
  return git('rev-parse', 'HEAD');
}
