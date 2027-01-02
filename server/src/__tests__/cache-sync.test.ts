/**
 * The pages read projects from /projects/cached. These tests pin down that
 * the cache answer stays in step with what the user just did - saved a tag,
 * starred or hid a project - without waiting for (or forcing) a full rescan,
 * and that a failed launch neither lies nor takes the server down.
 */
import request from 'supertest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createTestApp, createTestCacheManager, createTestUserData } from './test-helpers';
import { ProjectAnalyzer } from '../services/project-analyzer';
import { GitAnalyzer } from '../services/git-analyzer';
import { spawnDetached } from '../routes/actions';
import type { Project } from '../types';

/** A cached project as a scan would have stored it (Node.js project => auto tags development + backend). */
function cachedProject(dir: string, over: Partial<Project> = {}): Project {
  return {
    name: path.basename(dir),
    path: dir,
    description: path.basename(dir),
    status: 'Development',
    technologies: 'Node.js',
    category: 'Node.js Project',
    tags: ['development', 'backend'],
    userTags: [],
    hasReadme: false,
    hasClaude: false,
    hasVenv: false,
    isGitHub: false,
    gitHubUrl: null,
    lastCommitDate: null,
    githubActions: null,
    localVsRemote: null,
    lastUpdated: '2026',
    isFavorite: false,
    isScanned: true,
    dateScanned: new Date().toISOString(),
    ...over,
  };
}

const tagsUrl = (dir: string) => `/api/projects/${encodeURIComponent(dir)}/tags`;

describe('cache stays in step with user actions', () => {
  let dirA: string;
  let dirB: string;

  beforeEach(async () => {
    dirA = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-sync-a-'));
    dirB = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-sync-b-'));
  });
  afterEach(async () => {
    await fs.rm(dirA, { recursive: true, force: true });
    await fs.rm(dirB, { recursive: true, force: true });
  });

  /** An app whose cache is a fresh scan of dirA + dirB. */
  function freshApp(over: { exclude?: string[] } = {}) {
    const cacheManager = createTestCacheManager();
    const userData = createTestUserData();
    cacheManager.cache.projects = [cachedProject(dirA), cachedProject(dirB)];
    cacheManager.cache.tags = new Set(['development', 'backend']);
    cacheManager.cache.timestamp = Date.now();
    const app = createTestApp({
      cacheManager,
      userData,
      scanDirectories: [dirA, dirB],
      scanExclude: over.exclude ?? [],
    });
    return { app, cacheManager, userData };
  }

  describe('tags', () => {
    it('a saved tag is in /projects/cached immediately, without a rescan or a new cache age', async () => {
      const { app, cacheManager } = freshApp();
      const scannedAt = cacheManager.cache.timestamp;

      const save = await request(app).post(tagsUrl(dirA)).send({ tags: ['mine'] });
      expect(save.status).toBe(200);

      const res = await request(app).get('/api/projects/cached');
      const a = res.body.projects.find((p: Project) => p.path === dirA);
      const b = res.body.projects.find((p: Project) => p.path === dirB);
      expect(a.tags).toEqual(['development', 'backend', 'mine']);
      expect(a.userTags).toEqual(['mine']);
      expect(a.autoTags).toEqual(['development', 'backend']);
      expect(b.tags).toEqual(['development', 'backend']); // untouched
      expect(res.body.scanning).toBe(false);
      expect(cacheManager.cache.timestamp).toBe(scannedAt);

      const all = await request(app).get('/api/tags');
      expect(all.body.tags).toContain('mine');
    });

    it('clearing a project\'s user tags removes them from the cache but keeps the auto-detected ones', async () => {
      const { app } = freshApp();
      await request(app).post(tagsUrl(dirA)).send({ tags: ['mine', 'development'] });
      await request(app).post(tagsUrl(dirA)).send({ tags: [] });

      const res = await request(app).get('/api/projects/cached');
      const a = res.body.projects.find((p: Project) => p.path === dirA);
      expect(a.tags).toEqual(['development', 'backend']);
      expect(a.userTags).toEqual([]);
      const all = await request(app).get('/api/tags');
      expect(all.body.tags).not.toContain('mine');
    });

    it('reports autoTags even for a cache written before they were stored', async () => {
      const { app } = freshApp();
      const res = await request(app).get('/api/projects/cached');
      expect(res.body.projects[0].autoTags).toEqual(['development', 'backend']);
    });

    it('DELETE /tags says when a tag is still auto-detected instead of claiming it is gone', async () => {
      const { app, userData } = freshApp();
      userData.setTagsForProject(dirA, ['development', 'mine']);

      const auto = await request(app).delete('/api/tags/development');
      expect(auto.body.removedFromCount).toBe(1);
      expect(auto.body.stillAutoDetected).toBe(2);
      expect(auto.body.message).toMatch(/still auto-detected on 2 project/);

      const user = await request(app).delete('/api/tags/mine');
      expect(user.body.stillAutoDetected).toBe(0);
      expect(user.body.message).not.toMatch(/auto-detected/);
    });

    it('tags and favorites saved while a scan was running are not lost from its result', () => {
      const userData = createTestUserData();
      const analyzer = new ProjectAnalyzer(new GitAnalyzer(), userData);
      // What the scan read when it started...
      const analyzed = cachedProject(dirA);
      // ...then the user saved these before it finished.
      userData.setTagsForProject(dirA, ['late']);
      userData.addFavorite(dirA);

      const result = analyzer.withUserData(analyzed);

      expect(result.tags).toEqual(['development', 'backend', 'late']);
      expect(result.userTags).toEqual(['late']);
      expect(result.isFavorite).toBe(true);
    });
  });

  describe('favorites', () => {
    it('adding and removing a favorite updates isFavorite in the cache', async () => {
      const { app, cacheManager } = freshApp();
      const scannedAt = cacheManager.cache.timestamp;
      const isFav = async () =>
        (await request(app).get('/api/projects/cached')).body.projects.find(
          (p: Project) => p.path === dirA
        ).isFavorite;

      await request(app).post('/api/favorites').send({ projectPath: dirA });
      expect(await isFav()).toBe(true);

      await request(app).delete('/api/favorites').send({ projectPath: dirA });
      expect(await isFav()).toBe(false);
      expect(cacheManager.cache.timestamp).toBe(scannedAt);
    });
  });

  describe('hide / unhide', () => {
    it('shows at once in /projects/cached and leaves every other project in place', async () => {
      const { app, cacheManager } = freshApp();
      const flags = async () => {
        const res = await request(app).get('/api/projects/cached');
        return {
          hidden: Object.fromEntries(res.body.projects.map((p: Project) => [p.path, p.hidden])),
          hiddenCount: res.body.discovery.hiddenCount,
          scanning: res.body.scanning,
        };
      };

      expect(await flags()).toEqual({
        hidden: { [dirA]: false, [dirB]: false },
        hiddenCount: 0,
        scanning: false,
      });

      const hide = await request(app).delete('/api/directories').send({ directory: dirA });
      expect(hide.status).toBe(200);
      // Not emptied, not rescanned - just flagged.
      expect(cacheManager.cache.projects).toHaveLength(2);
      expect(await flags()).toEqual({
        hidden: { [dirA]: true, [dirB]: false },
        hiddenCount: 1,
        scanning: false,
      });

      const unhide = await request(app).post('/api/directories/restore').send({ directory: dirA });
      expect(unhide.status).toBe(200);
      expect(await flags()).toEqual({
        hidden: { [dirA]: false, [dirB]: false },
        hiddenCount: 0,
        scanning: false,
      });
    });

    it('a stale hidden flag in the cache does not override the live exclude list', async () => {
      const { app, cacheManager } = freshApp({ exclude: [] });
      cacheManager.cache.projects[0].hidden = true; // left over from an earlier scan

      const res = await request(app).get('/api/projects/cached');
      expect(res.body.projects.find((p: Project) => p.path === dirA).hidden).toBe(false);
    });
  });

  describe('staleness', () => {
    it('a fresh cache that matches discovery is served without starting a scan', async () => {
      const { app } = freshApp();
      const res = await request(app).get('/api/projects/cached');
      expect(res.body.projects).toHaveLength(2);
      expect(res.body.scanning).toBe(false);
    });

    it('?refresh=true starts a rescan even when the cache is fresh', async () => {
      const { app, cacheManager } = freshApp();
      const before = cacheManager.cache.timestamp as number;
      await new Promise((r) => setTimeout(r, 5));

      const res = await request(app).get('/api/projects/cached').query({ refresh: 'true' });
      expect(res.body.scanning).toBe(true);
      expect(res.body.projects).toHaveLength(2); // still answered from the cache

      // The scan lands in the background and replaces the cache.
      for (let i = 0; i < 100 && cacheManager.isScanning; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(cacheManager.isScanning).toBe(false);
      expect(cacheManager.cache.timestamp as number).toBeGreaterThan(before);

      const after = await request(app).get('/api/projects/cached');
      expect(after.body.scanning).toBe(false);
      expect(after.body.projects).toHaveLength(2);
    });

    it('GET /projects/scan-status reports the scan without starting one', async () => {
      const { app, cacheManager } = freshApp();
      const scannedAt = cacheManager.cache.timestamp as number;

      const idle = await request(app).get('/api/projects/scan-status');
      expect(idle.body).toEqual({
        success: true,
        scanning: false,
        scanTime: new Date(scannedAt).toISOString(),
      });
      expect(cacheManager.isScanning).toBe(false);

      await request(app).get('/api/projects/cached').query({ refresh: 'true' });
      const busy = await request(app).get('/api/projects/scan-status');
      expect(busy.body.scanning).toBe(true);
      for (let i = 0; i < 100 && cacheManager.isScanning; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
    });

    it('scan-status has no scan time before the first scan', async () => {
      const res = await request(createTestApp()).get('/api/projects/scan-status');
      expect(res.body).toEqual({ success: true, scanning: false, scanTime: null });
    });

    it('an empty configuration is not reported as forever scanning', async () => {
      const app = createTestApp(); // no roots, no pins, empty cache
      const res = await request(app).get('/api/projects/cached');
      expect(res.body.projects).toEqual([]);
      expect(res.body.scanning).toBe(false);
    });

    it('a project removed from the scan config disappears at once, and a rescan is started', async () => {
      const cacheManager = createTestCacheManager();
      cacheManager.cache.projects = [cachedProject(dirA), cachedProject(dirB)];
      cacheManager.cache.timestamp = Date.now();
      const app = createTestApp({ cacheManager, scanDirectories: [dirA] }); // dirB no longer configured

      const res = await request(app).get('/api/projects/cached');
      expect(res.body.projects.map((p: Project) => p.path)).toEqual([dirA]);
      expect(res.body.scanning).toBe(true);
      for (let i = 0; i < 100 && cacheManager.isScanning; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
    });

    it('a project that cannot be analyzed does not cause a rescan on every request', async () => {
      const cacheManager = createTestCacheManager();
      const ghost = path.join(dirA, 'does-not-exist'); // discovery lists it, analysis fails
      const app = createTestApp({ cacheManager, scanDirectories: [dirA, ghost] });

      const first = await request(app).get('/api/projects/cached');
      expect(first.body.scanning).toBe(true);
      for (let i = 0; i < 100 && cacheManager.isScanning; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }

      const second = await request(app).get('/api/projects/cached');
      expect(second.body.projects.map((p: Project) => p.path)).toEqual([dirA]);
      expect(second.body.scanning).toBe(false);
    });
  });
});

describe('launching a program that is not installed', () => {
  it('rejects instead of crashing the process with an unhandled error event', async () => {
    await expect(spawnDetached('pt-definitely-not-a-real-program-xyz', [])).rejects.toThrow(/ENOENT/);
  });

  it('resolves once a real program has started', async () => {
    await expect(spawnDetached(process.execPath, ['-e', ''])).resolves.toBeUndefined();
  });

  it('the route reports the failure (so the page copies the command) rather than "launched"', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-act-'));
    try {
      const app = createTestApp({
        scanDirectories: [dir],
        localActions: { enabled: true, hostIsLoopback: true },
        spawnAction: () => Promise.reject(new Error('spawn wt.exe ENOENT')),
        platform: 'win32',
      });

      const res = await request(app).post('/api/actions/open-terminal').send({ projectPath: dir });

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.launchFailed).toBe(true);
      expect(res.body.error).toMatch(/Could not start wt\.exe/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
