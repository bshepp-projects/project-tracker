import request from 'supertest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createTestApp, createTestCacheManager, createTestUserData } from './test-helpers';
import { mapLimit } from '../utils';
import {
  ProjectAnalyzer,
  findVenvDir,
  nameTokens,
  toGitHubWebUrl,
} from '../services/project-analyzer';
import { GitAnalyzer } from '../services/git-analyzer';
import { buildActionCommand } from '../services/action-command';
import type { Project } from '../types';

describe('mapLimit', () => {
  it('preserves order and never exceeds the concurrency limit', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3, 0], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, n * 3));
      running--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30, 0]);
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('handles an empty list', async () => {
    expect(await mapLimit([], 4, async (x) => x)).toEqual([]);
  });
});

describe('name-based heuristics match whole words', () => {
  const analyzer = new ProjectAnalyzer(new GitAnalyzer(), createTestUserData());

  it('tokenizes separators and camelCase', () => {
    expect([...nameTokens('my-APIServer_v2.prod.yml')]).toEqual([
      'my',
      'api',
      'server',
      'v2',
      'prod',
      'yml',
    ]);
  });

  it('does not call names that merely contain "ai" / "ml" / "app" something they are not', () => {
    expect(analyzer.detectCategory([], [], 'email-archive')).toBe('General Project');
    expect(analyzer.detectCategory([], [], 'main-utils')).toBe('General Project');
    expect(analyzer.detectCategory([], [], 'html-tools')).toBe('General Project');
    expect(analyzer.detectCategory([], [], 'wallpaper-app')).toBe('General Project');
  });

  it('still recognizes real matches', () => {
    expect(analyzer.detectCategory([], [], 'ai-playground')).toBe('AI/ML Project');
    expect(analyzer.detectCategory([], [], 'DiscordBot')).toBe('Bot/Automation');
    expect(analyzer.detectCategory([], [], 'android-client')).toBe('Mobile Application');
  });

  it('only treats a file as a production marker when "prod" is a whole word', () => {
    expect(analyzer.detectStatus(['product.js', 'reproduce.py'])).toBe('Development');
    expect(analyzer.detectStatus(['docker-compose.prod.yml'])).toBe('Production');
    expect(analyzer.detectStatus(['.env.production'])).toBe('Production');
  });
});

describe('toGitHubWebUrl', () => {
  it('converts ssh and https remotes, stripping only a trailing .git', () => {
    expect(toGitHubWebUrl('git@github.com:user/repo.git')).toBe('https://github.com/user/repo');
    expect(toGitHubWebUrl('https://github.com/user/repo.git')).toBe('https://github.com/user/repo');
    expect(toGitHubWebUrl('https://github.com/user/repo')).toBe('https://github.com/user/repo');
    expect(toGitHubWebUrl('ssh://git@github.com/user/repo.git')).toBe('https://github.com/user/repo');
  });

  it('does not mangle repo names that contain ".git" in the middle', () => {
    expect(toGitHubWebUrl('git@github.com:user/user.github.io.git')).toBe(
      'https://github.com/user/user.github.io'
    );
  });

  // The remote comes from a scanned folder's .git/config and the result is
  // opened by the pages, so it is rebuilt from owner/repo, never passed through.
  it('returns null for anything that is not a github.com repository', () => {
    for (const remote of [
      "javascript:alert(document.domain)//github.com/a/b",
      'https://evil.example/github.com/a/b',
      'https://github.com.evil.example/a/b.git',
      'https://evil.example/?x=https://github.com/a/b',
      'git@gitlab.com:a/b.git',
      'https://github.com/only-owner',
      'https://github.com/a/b/tree/main',
      'https://github.com/a/b"><script>alert(1)</script>',
      '',
    ]) {
      expect(toGitHubWebUrl(remote)).toBeNull();
    }
    expect(toGitHubWebUrl(null)).toBeNull();
  });

  it('drops credentials, ports and other dressing from the remote', () => {
    expect(toGitHubWebUrl('https://user:ghp_secret@github.com/a/b.git')).toBe('https://github.com/a/b');
    expect(toGitHubWebUrl('ssh://git@github.com:22/a/b.git')).toBe('https://github.com/a/b');
    expect(toGitHubWebUrl('git://github.com/a/.github')).toBe('https://github.com/a/.github');
    expect(toGitHubWebUrl('  https://github.com/a/b/  ')).toBe('https://github.com/a/b');
  });
});

describe('virtualenv detection', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-venv-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('a requirements.txt alone is not a virtualenv', async () => {
    await fs.writeFile(path.join(dir, 'requirements.txt'), 'requests\n');
    expect(await findVenvDir(dir)).toBeNull();

    const analyzer = new ProjectAnalyzer(new GitAnalyzer(), createTestUserData());
    const project = await analyzer.analyzeProject(dir, 'p');
    expect(project?.hasVenv).toBe(false);
  });

  it('finds a .venv and the activate action points at it', async () => {
    await fs.mkdir(path.join(dir, '.venv'));
    await fs.writeFile(path.join(dir, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
    expect(await findVenvDir(dir)).toBe('.venv');

    const app = createTestApp({
      scanDirectories: [dir],
      localActions: { enabled: true, hostIsLoopback: true },
      platform: 'linux',
    });
    const res = await request(app).post('/api/actions/activate-venv').send({ projectPath: dir });
    expect(res.body.mode).toBe('copy');
    expect(res.body.text).toBe(`source '${dir}/.venv/bin/activate'`);
  });

  it('the builder defaults to "venv"', () => {
    const cmd = buildActionCommand('activate-venv', '/p', 'linux');
    expect(cmd).toEqual({ kind: 'copy', text: "source '/p/venv/bin/activate'" });
  });
});

describe('single-project refresh (?path=)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-one-'));
    await fs.writeFile(path.join(dir, 'package.json'), '{}');
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('GET /projects?path= returns just that project and updates its cache entry without touching the cache age', async () => {
    const cacheManager = createTestCacheManager();
    cacheManager.cache.projects = [
      { path: dir, name: 'stale', tags: [], hidden: true } as unknown as Project,
      { path: '/other', name: 'other', tags: [] } as unknown as Project,
    ];
    cacheManager.cache.timestamp = 12345;
    // `hidden` reflects the live exclude list, not whatever flag the cache holds.
    const app = createTestApp({ cacheManager, scanDirectories: [dir], scanExclude: [dir] });

    const res = await request(app).get('/api/projects').query({ path: dir });

    expect(res.status).toBe(200);
    expect(res.body.projects).toHaveLength(1);
    expect(res.body.projects[0].path).toBe(dir);
    expect(res.body.projects[0].technologies).toContain('Node.js');
    expect(res.body.projects[0].hidden).toBe(true);
    expect(res.body.projects[0].autoTags).toEqual(expect.arrayContaining(['development', 'backend']));
    expect(cacheManager.cache.projects[0].name).toBe(path.basename(dir));
    expect(cacheManager.cache.projects[1].name).toBe('other');
    expect(cacheManager.cache.timestamp).toBe(12345);
  });

  it('GET /projects?path= rejects a path outside the scan directories', async () => {
    const app = createTestApp({ scanDirectories: [dir] });
    const res = await request(app).get('/api/projects').query({ path: os.tmpdir() });
    expect(res.status).toBe(403);
  });

  it('GET /git/repos?path= rejects outside paths and 404s for a non-repo', async () => {
    const app = createTestApp({ scanDirectories: [dir] });

    const outside = await request(app).get('/api/git/repos').query({ path: os.tmpdir() });
    expect(outside.status).toBe(403);

    const notRepo = await request(app).get('/api/git/repos').query({ path: dir });
    expect(notRepo.status).toBe(404);
  });
});

describe('git scan throttling', () => {
  it('does not start a new full scan while one is fresh, and reports scanning honestly', async () => {
    const app = createTestApp(); // no projects -> scan completes immediately

    const first = await request(app).get('/api/git/repos');
    expect(first.body.scanning).toBe(true); // cold: scan kicked

    await new Promise((r) => setTimeout(r, 50)); // let it finish

    const second = await request(app).get('/api/git/repos');
    expect(second.body.fromCache).toBe(true);
    expect(second.body.scanning).toBe(false); // fresh: no rescan started

    const forced = await request(app).get('/api/git/repos').query({ refresh: 'true' });
    expect(forced.body.scanning).toBe(true);
  });
});
