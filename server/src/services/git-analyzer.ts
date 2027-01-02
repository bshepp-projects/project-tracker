import { execFile } from 'child_process';
import path from 'path';
import type { GitRepo, CommitInfo, BranchStatus, WorkingTreeStatus, GitHubActionsInfo } from '../types';
import { fileExists, toGitHubWebUrl } from '../utils';

interface GitCommandResult {
  stdout: string;
  stderr: string;
  error: Error | null;
}

/** Field separator for `git log --pretty` output; cannot occur in a subject line. */
const SEP = '\x1f';

/**
 * Parse the `## ...` header line of `git status -b --porcelain=v1`.
 * Exported for tests. Examples:
 *   ## main...origin/main [ahead 1, behind 2]
 *   ## main...origin/main [gone]
 *   ## main                      (no upstream)
 *   ## HEAD (no branch)          (detached)
 *   ## No commits yet on main
 */
export function parseBranchHeader(branchLine: string | undefined): BranchStatus {
  let ahead = 0;
  let behind = 0;
  let description = 'Unknown';
  let hasUpstream = false;
  let upstreamGone = false;

  if (branchLine && branchLine.startsWith('##')) {
    // Only the bracketed tracking info counts - a branch may be *named* "ahead 3".
    const tracking = branchLine.match(/\.\.\.\S+(?: \[([^\]]*)\])?$/);
    hasUpstream = tracking !== null;
    const info = tracking?.[1] ?? '';
    const aheadMatch = info.match(/ahead (\d+)/);
    const behindMatch = info.match(/behind (\d+)/);
    if (aheadMatch) ahead = parseInt(aheadMatch[1], 10);
    if (behindMatch) behind = parseInt(behindMatch[1], 10);
    upstreamGone = /\bgone\b/.test(info);

    if (upstreamGone) {
      description = 'Upstream branch is gone';
    } else if (ahead > 0 && behind > 0) {
      description = `${ahead} ahead, ${behind} behind`;
    } else if (ahead > 0) {
      description = `${ahead} ahead`;
    } else if (behind > 0) {
      description = `${behind} behind`;
    } else if (hasUpstream) {
      description = 'Up to date';
    } else {
      description = 'No upstream';
    }
  }

  // "Synced" is only a meaningful claim when there is a live upstream to compare with.
  const isSynced = hasUpstream && !upstreamGone && ahead === 0 && behind === 0;

  return {
    ahead,
    behind,
    aheadCount: ahead,
    behindCount: behind,
    isSynced,
    description,
    hasUpstream,
    upstreamGone,
  };
}

/** Map a `gh run list` entry to the status the UI shows. Exported for tests. */
export function actionsStatus(run: { status?: string; conclusion?: string | null }): string {
  if (run.status !== 'completed') return 'pending'; // queued, in_progress, waiting...
  switch (run.conclusion) {
    case 'success':
      return 'success';
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return 'failure';
    case 'cancelled':
      return 'cancelled';
    default:
      return run.conclusion || 'unknown'; // skipped, neutral, action_required, stale
  }
}

export class GitAnalyzer {
  async analyzeGitRepo(projectPath: string, projectName: string): Promise<GitRepo | null> {
    try {
      const gitPath = path.join(projectPath, '.git');
      if (!(await fileExists(gitPath))) {
        return null;
      }

      // These are independent read-only queries - run them together rather
      // than paying for each process spawn in sequence.
      const [
        currentBranch,
        remoteUrl,
        lastCommit,
        status,
        hasGitignore,
        totalBranches,
      ] = await Promise.all([
        this.getCurrentBranch(projectPath),
        this.getRemoteUrl(projectPath),
        this.getLastCommit(projectPath),
        this.getStatus(projectPath),
        fileExists(path.join(projectPath, '.gitignore')),
        this.getBranchCount(projectPath),
      ]);
      const { branch: branchStatus, tree: workingTreeStatus, error: gitError } = status;
      const gitHubUrl = toGitHubWebUrl(remoteUrl);
      const isGitHub = gitHubUrl !== null;

      let githubActions: GitHubActionsInfo | null = null;
      if (isGitHub) {
        githubActions = await this.getGitHubActions(projectPath);
      }

      return {
        name: projectName,
        path: projectPath,
        isGitRepo: true,
        currentBranch,
        remoteUrl,
        isGitHub,
        gitHubUrl,
        hasGitignore,
        lastCommit,
        branchStatus: branchStatus.description,
        aheadCount: branchStatus.ahead,
        behindCount: branchStatus.behind,
        hasUpstream: branchStatus.hasUpstream === true,
        upstreamGone: branchStatus.upstreamGone === true,
        workingTreeClean: workingTreeStatus.isClean,
        uncommittedChanges: workingTreeStatus.modified,
        untrackedFiles: workingTreeStatus.untracked,
        totalBranches,
        lastActivity: lastCommit?.date || 'Unknown',
        githubActions,
        gitError,
        dateScanned: new Date().toISOString(),
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`Error analyzing git repo ${projectName}:`, msg);
      return null;
    }
  }

  private executeGitCommand(projectPath: string, args: string[]): Promise<GitCommandResult> {
    return new Promise((resolve) => {
      // execFile (no shell) — the path is passed as cwd and git args as an
      // argv array, so directory or branch names cannot inject shell commands.
      execFile(
        'git',
        args,
        { cwd: projectPath, timeout: 10000, windowsHide: true },
        (error, stdout, stderr) => {
          resolve({
            // Trailing whitespace only: porcelain status lines can start with a space.
            stdout: (stdout || '').replace(/\s+$/, ''),
            stderr: (stderr || '').trim(),
            error: error,
          });
        }
      );
    });
  }

  async getCurrentBranch(projectPath: string): Promise<string | null> {
    const result = await this.executeGitCommand(projectPath, ['branch', '--show-current']);
    if (result.error) return null;
    return result.stdout.trim() || 'detached HEAD';
  }

  async getRemoteUrl(projectPath: string): Promise<string | null> {
    const result = await this.executeGitCommand(projectPath, ['remote', 'get-url', 'origin']);
    return result.error ? null : result.stdout.trim() || null;
  }

  /** True only for a remote that parses as a github.com repository (see toGitHubWebUrl). */
  isGitHubRepo(remoteUrl: string | null): boolean {
    return toGitHubWebUrl(remoteUrl) !== null;
  }

  async getLastCommit(projectPath: string): Promise<CommitInfo | null> {
    const result = await this.executeGitCommand(projectPath, [
      'log',
      '-1',
      `--pretty=format:%H${SEP}%s${SEP}%an${SEP}%cr${SEP}%cI`,
    ]);
    if (result.error || !result.stdout) return null;

    const [hash, message, author, date, timestamp] = result.stdout.split(SEP);
    return {
      hash: hash ? hash.substring(0, 8) : 'unknown',
      message: message || 'No commit message',
      author: author || 'Unknown',
      date: date || 'Unknown',
      timestamp: timestamp || null,
    };
  }

  /**
   * One `git status` gives both the branch tracking line and the working
   * tree. When git itself fails (timeout, "dubious ownership", corrupt repo)
   * the result says so - a failure must never read as "clean, up to date".
   */
  async getStatus(
    projectPath: string
  ): Promise<{ branch: BranchStatus; tree: WorkingTreeStatus; error: string | null }> {
    const result = await this.executeGitCommand(projectPath, ['status', '-b', '--porcelain=v1']);
    if (result.error) {
      const reason =
        result.stderr.split('\n')[0] ||
        ((result.error as NodeJS.ErrnoException & { killed?: boolean }).killed
          ? 'git status timed out'
          : result.error.message);
      return {
        branch: {
          ahead: 0,
          behind: 0,
          aheadCount: 0,
          behindCount: 0,
          isSynced: false,
          description: 'Git command failed',
          hasUpstream: false,
          upstreamGone: false,
        },
        tree: { isClean: null, modified: 0, untracked: 0 },
        error: reason.slice(0, 200),
      };
    }

    const lines = result.stdout.split('\n').filter((line) => line.trim());
    const header = lines[0]?.startsWith('##') ? lines[0] : undefined;
    const entries = header ? lines.slice(1) : lines;

    let modified = 0;
    let untracked = 0;
    for (const line of entries) {
      if (line.startsWith('??')) untracked++;
      else modified++;
    }

    return {
      branch: parseBranchHeader(header),
      tree: { isClean: entries.length === 0, modified, untracked },
      error: null,
    };
  }

  async getBranchStatus(projectPath: string): Promise<BranchStatus> {
    return (await this.getStatus(projectPath)).branch;
  }

  async getWorkingTreeStatus(projectPath: string): Promise<WorkingTreeStatus> {
    return (await this.getStatus(projectPath)).tree;
  }

  /** Number of local branches (remote-tracking refs are not counted). */
  async getBranchCount(projectPath: string): Promise<number> {
    const result = await this.executeGitCommand(projectPath, [
      'for-each-ref',
      '--format=%(refname)',
      'refs/heads',
    ]);
    if (result.error) return 0;
    return result.stdout.split('\n').filter((line) => line.trim()).length;
  }

  async getLastActivity(projectPath: string): Promise<string> {
    return (await this.getLastCommit(projectPath))?.date || 'Unknown';
  }

  async getGitHubActions(projectPath: string): Promise<GitHubActionsInfo | null> {
    try {
      return new Promise((resolve) => {
        execFile(
          'gh',
          ['run', 'list', '--limit', '1', '--json', 'status,conclusion,workflowName,createdAt'],
          { cwd: projectPath, timeout: 5000, windowsHide: true },
          (error, stdout) => {
          if (error || !stdout?.trim()) {
            resolve(null);
            return;
          }
          try {
            const runs = JSON.parse(stdout);
            if (runs && runs.length > 0) {
              const lastRun = runs[0];
              resolve({
                status: actionsStatus(lastRun),
                workflowName: lastRun.workflowName,
                lastRun: this.formatDate(lastRun.createdAt),
              });
              return;
            }
          } catch {
            // Invalid JSON
          }
          resolve(null);
        });
      });
    } catch {
      return null;
    }
  }

  formatDate(dateString: string): string {
    try {
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return 'Unknown';

      const now = new Date();
      const diffMs = now.getTime() - date.getTime();
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

      if (diffDays === 0) return 'Today';
      if (diffDays === 1) return 'Yesterday';
      if (diffDays < 7) return `${diffDays} days ago`;
      if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`;

      return date.toLocaleDateString();
    } catch {
      return 'Unknown';
    }
  }
}
