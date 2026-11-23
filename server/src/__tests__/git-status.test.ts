import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GitAnalyzer, parseBranchHeader, actionsStatus } from '../services/git-analyzer';

describe('parseBranchHeader', () => {
  it('reads ahead and behind counts from the tracking info', () => {
    const s = parseBranchHeader('## main...origin/main [ahead 2, behind 3]');
    expect(s).toMatchObject({ ahead: 2, behind: 3, hasUpstream: true, isSynced: false });
    expect(s.description).toBe('2 ahead, 3 behind');
  });

  it('reports up to date only when an upstream exists', () => {
    expect(parseBranchHeader('## main...origin/main')).toMatchObject({
      description: 'Up to date',
      hasUpstream: true,
      isSynced: true,
    });
    expect(parseBranchHeader('## main')).toMatchObject({
      description: 'No upstream',
      hasUpstream: false,
      isSynced: false,
    });
  });

  it('flags an upstream branch that has been deleted', () => {
    expect(parseBranchHeader('## feature...origin/feature [gone]')).toMatchObject({
      upstreamGone: true,
      isSynced: false,
      description: 'Upstream branch is gone',
    });
  });

  it('is not fooled by a branch whose name looks like tracking info', () => {
    const s = parseBranchHeader('## ahead 9');
    expect(s).toMatchObject({ ahead: 0, behind: 0, hasUpstream: false });
  });

  it('handles detached HEAD, new repositories and missing input', () => {
    expect(parseBranchHeader('## HEAD (no branch)').hasUpstream).toBe(false);
    expect(parseBranchHeader('## No commits yet on main').description).toBe('No upstream');
    expect(parseBranchHeader(undefined).description).toBe('Unknown');
  });
});

describe('actionsStatus', () => {
  it('reports the conclusion of a completed run, not just that it completed', () => {
    expect(actionsStatus({ status: 'completed', conclusion: 'success' })).toBe('success');
    expect(actionsStatus({ status: 'completed', conclusion: 'failure' })).toBe('failure');
    expect(actionsStatus({ status: 'completed', conclusion: 'timed_out' })).toBe('failure');
    expect(actionsStatus({ status: 'completed', conclusion: 'cancelled' })).toBe('cancelled');
    expect(actionsStatus({ status: 'completed', conclusion: 'skipped' })).toBe('skipped');
  });

  it('reports unfinished runs as pending', () => {
    expect(actionsStatus({ status: 'in_progress', conclusion: null })).toBe('pending');
    expect(actionsStatus({ status: 'queued' })).toBe('pending');
  });
});

describe('GitAnalyzer against a real repository', () => {
  let dir: string;
  const analyzer = new GitAnalyzer();
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test "Quoted" Author',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    });

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-git-'));
    git('init', '-q', '-b', 'main');
    git('config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'one\n');
    git('add', '.');
    git('commit', '-q', '-m', 'fix: a | b "quoted" subject');
    git('branch', 'second');
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps pipes and quotes in the commit subject and returns a sortable timestamp', async () => {
    const commit = await analyzer.getLastCommit(dir);
    expect(commit?.message).toBe('fix: a | b "quoted" subject');
    expect(commit?.author).toBe('Test "Quoted" Author');
    expect(commit?.hash).toMatch(/^[0-9a-f]{8}$/);
    expect(Number.isNaN(Date.parse(commit?.timestamp || ''))).toBe(false);
  });

  it('counts local branches only', async () => {
    expect(await analyzer.getBranchCount(dir)).toBe(2);
  });

  it('reports a clean tree, then counts modified and untracked files separately', async () => {
    let status = await analyzer.getStatus(dir);
    expect(status.error).toBeNull();
    expect(status.tree).toEqual({ isClean: true, modified: 0, untracked: 0 });
    expect(status.branch.hasUpstream).toBe(false);

    fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n'); // unstaged: line starts with a space
    fs.writeFileSync(path.join(dir, 'new.txt'), 'x\n');
    status = await analyzer.getStatus(dir);
    expect(status.tree).toEqual({ isClean: false, modified: 1, untracked: 1 });

    const repo = await analyzer.analyzeGitRepo(dir, 'tmp');
    expect(repo).toMatchObject({
      currentBranch: 'main',
      hasUpstream: false,
      workingTreeClean: false,
      uncommittedChanges: 1,
      untrackedFiles: 1,
      totalBranches: 2,
      remoteUrl: null,
      gitHubUrl: null,
      gitError: null,
    });
  });

  it('says so when git fails, instead of reporting clean and up to date', async () => {
    const notARepo = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-nogit-'));
    try {
      // Keep git from walking up into some enclosing repository.
      const prev = process.env.GIT_CEILING_DIRECTORIES;
      process.env.GIT_CEILING_DIRECTORIES = path.dirname(notARepo);
      const status = await analyzer.getStatus(notARepo);
      if (prev === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = prev;

      expect(status.error).toBeTruthy();
      expect(status.tree.isClean).toBeNull();
      expect(status.branch).toMatchObject({ isSynced: false, description: 'Git command failed' });
    } finally {
      fs.rmSync(notARepo, { recursive: true, force: true });
    }
  });
});
