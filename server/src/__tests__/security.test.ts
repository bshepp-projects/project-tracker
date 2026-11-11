import request from 'supertest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createTestApp, createTestUserData } from './test-helpers';
import { UserData } from '../services/user-data';
import { hostnameOf, isAllowedHost, writeFileAtomic } from '../utils';
import { normalizeTags } from '../routes/tags';

describe('Host allowlist (DNS-rebinding guard)', () => {
  it('parses hostnames out of Host header values', () => {
    expect(hostnameOf('localhost:3001')).toBe('localhost');
    expect(hostnameOf('127.0.0.1')).toBe('127.0.0.1');
    expect(hostnameOf('[::1]:3001')).toBe('::1');
    expect(hostnameOf('EXAMPLE.com:80')).toBe('example.com');
    expect(hostnameOf(undefined)).toBeNull();
  });

  it('allows loopback names and configured extras only', () => {
    expect(isAllowedHost('localhost:3001')).toBe(true);
    expect(isAllowedHost('127.0.0.1:3001')).toBe(true);
    expect(isAllowedHost('[::1]:3001')).toBe(true);
    expect(isAllowedHost('evil.com')).toBe(false);
    expect(isAllowedHost('localhost.evil.com')).toBe(false);
    expect(isAllowedHost(undefined)).toBe(false);
    expect(isAllowedHost('magus.lan', ['Magus.lan'])).toBe(true);
  });

  it('refuses a request whose Host is a rebound attacker domain', async () => {
    const app = createTestApp();
    const res = await request(app).get('/api/health').set('Host', 'attacker.example:3001');
    expect(res.status).toBe(403);
    expect(res.body.error).toContain('ALLOWED_HOSTS');
  });

  it('serves a configured extra host (reverse-proxy deployment)', async () => {
    const app = createTestApp({ security: { allowedHosts: ['tracker.lan'] } });
    const res = await request(app)
      .post('/api/favorites')
      .set('Host', 'tracker.lan')
      .set('Origin', 'http://tracker.lan')
      .send({});
    expect(res.status).toBe(400); // reached the route (missing path), not blocked
  });
});

describe('Origin enforcement', () => {
  it('refuses (does not merely hide the reply to) a state-changing request from another site', async () => {
    const userData = createTestUserData();
    const dir = process.cwd();
    const app = createTestApp({ userData, scanDirectories: [dir] });

    const res = await request(app)
      .post('/api/favorites')
      .set('Origin', 'https://evil.com')
      .send({ projectPath: dir });

    expect(res.status).toBe(403);
    expect(userData.favorites).toEqual([]);
  });

  it('refuses the "null" origin by default (sandboxed iframes on any site send it)', async () => {
    const spawnAction = jest.fn();
    const dir = process.cwd();
    const app = createTestApp({
      scanDirectories: [dir],
      localActions: { enabled: true, hostIsLoopback: true },
      spawnAction,
    });

    const res = await request(app)
      .post('/api/actions/launch-claude-yolo')
      .set('Origin', 'null')
      .send({ projectPath: dir });

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('ALLOW_FILE_ORIGIN');
    expect(spawnAction).not.toHaveBeenCalled();
  });

  it('accepts the "null" origin only when file:// pages are explicitly allowed', async () => {
    const app = createTestApp({ security: { allowFileOrigin: true } });
    const res = await request(app).get('/api/health').set('Origin', 'null');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('null');
  });
});

describe('Static frontend', () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');

  it('serves the pages and shared assets from the server', async () => {
    const app = createTestApp({ staticRoot: repoRoot });

    const root = await request(app).get('/');
    expect(root.status).toBe(302);
    expect(root.headers.location).toBe('project-tracker.html');

    const page = await request(app).get('/project-tracker.html');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');

    const js = await request(app).get('/shared/shared.js');
    expect(js.status).toBe(200);
  });

  it('does not expose anything else in the repo', async () => {
    const app = createTestApp({ staticRoot: repoRoot });
    for (const p of [
      '/server/user-data.json',
      '/server/directories.json',
      '/server/package.json',
      '/.git/config',
      '/shared/../server/package.json',
      '/shared/%2e%2e/server/package.json',
    ]) {
      const res = await request(app).get(p);
      expect(res.status).toBe(404);
    }
  });
});

describe('Tag validation', () => {
  it('cleans a valid list (trim + de-duplicate)', () => {
    expect(normalizeTags([' web ', 'ai', 'web'])).toEqual(['web', 'ai']);
  });

  it('rejects non-arrays, non-strings, empty, oversized and control characters', () => {
    expect(typeof normalizeTags('web')).toBe('string');
    expect(typeof normalizeTags([1])).toBe('string');
    expect(typeof normalizeTags(['  '])).toBe('string');
    expect(typeof normalizeTags(['x'.repeat(51)])).toBe('string');
    expect(typeof normalizeTags(['a\nb'])).toBe('string');
    expect(typeof normalizeTags(new Array(51).fill(0).map((_, i) => `t${i}`))).toBe('string');
  });

  it('POST tags rejects a non-string tag with 400', async () => {
    const dir = process.cwd();
    const app = createTestApp({ scanDirectories: [dir] });
    const res = await request(app)
      .post(`/api/projects/${encodeURIComponent(dir)}/tags`)
      .send({ tags: [{ evil: true }] });
    expect(res.status).toBe(400);
  });
});

describe('Tag routes and "%" in paths', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pt 100%done-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('round-trips tags for a project whose path contains a literal %', async () => {
    const app = createTestApp({ scanDirectories: [dir] });
    const url = `/api/projects/${encodeURIComponent(dir)}/tags`;

    const post = await request(app).post(url).send({ tags: ['web'] });
    expect(post.status).toBe(200);
    expect(post.body.projectPath).toBe(dir);

    const get = await request(app).get(url);
    expect(get.status).toBe(200);
    expect(get.body.tags).toEqual(['web']);
  });
});

describe('UserData durability', () => {
  let tmpDir: string;
  let file: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'userdata-durable-'));
    file = path.join(tmpDir, 'user-data.json');
  });
  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('refuses to overwrite a corrupt file, and reports it', async () => {
    const corrupt = '{ "tags": { "/p": ["keep-me"] }, "favorites": [';
    await fs.writeFile(file, corrupt);

    const ud = new UserData(file);
    await ud.load();
    expect(ud.loadError).toBeTruthy();

    await expect(ud.update(() => ud.addFavorite('/p'))).rejects.toThrow(/invalid/);
    expect(ud.favorites).toEqual([]); // rolled back
    expect(await fs.readFile(file, 'utf8')).toBe(corrupt); // untouched
  });

  it('rejects a file with the wrong shape instead of adopting it', async () => {
    await fs.writeFile(file, JSON.stringify({ tags: [], favorites: 'nope' }));
    const ud = new UserData(file);
    await ud.load();
    expect(ud.loadError).toBeTruthy();
  });

  it('tolerates a UTF-8 BOM', async () => {
    await fs.writeFile(file, '﻿' + JSON.stringify({ tags: {}, favorites: ['/a'] }));
    const ud = new UserData(file);
    await ud.load();
    expect(ud.loadError).toBeNull();
    expect(ud.favorites).toEqual(['/a']);
  });

  it('rolls back and throws when the write fails', async () => {
    const ud = new UserData(path.join(tmpDir, 'missing-dir', 'user-data.json'));
    await expect(ud.update(() => ud.addFavorite('/p'))).rejects.toThrow();
    expect(ud.favorites).toEqual([]);
  });

  it('API reports a failed save as a 500, not success', async () => {
    const ud = new UserData(path.join(tmpDir, 'missing-dir', 'user-data.json'));
    const dir = process.cwd();
    const app = createTestApp({ userData: ud, scanDirectories: [dir] });

    const res = await request(app).post('/api/favorites').send({ projectPath: dir });

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    const list = await request(app).get('/api/favorites');
    expect(list.body.favorites).toEqual([]);
  });

  it('writeFileAtomic replaces the file and leaves no temp file behind', async () => {
    await fs.writeFile(file, 'old');
    await writeFileAtomic(file, 'new');
    expect(await fs.readFile(file, 'utf8')).toBe('new');
    expect(await fs.readdir(tmpDir)).toEqual(['user-data.json']);
  });
});

describe('Directories config save failures', () => {
  const failingSave = async () => {
    throw new Error('disk full');
  };

  it('hide reports the failure and does not leave the project hidden in memory', async () => {
    const dir = process.cwd();
    const app = createTestApp({ scanDirectories: [dir], saveDirectories: failingSave });

    const res = await request(app).delete('/api/directories').send({ directory: dir });

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    const cfg = await request(app).get('/api/config');
    expect(cfg.body.exclude).toEqual([]);
  });

  it('restore reports the failure and keeps the project hidden', async () => {
    const dir = path.resolve(process.cwd());
    const app = createTestApp({
      scanDirectories: [dir],
      scanExclude: [dir],
      saveDirectories: failingSave,
    });

    const res = await request(app).post('/api/directories/restore').send({ directory: dir });

    expect(res.status).toBe(500);
    const cfg = await request(app).get('/api/config');
    expect(cfg.body.exclude).toEqual([dir]);
  });

  it('add reports the failure and does not keep the pin', async () => {
    const app = createTestApp({ scanDirectories: [], saveDirectories: failingSave });

    const res = await request(app).post('/api/directories').send({ directory: process.cwd() });

    expect(res.status).toBe(500);
    const cfg = await request(app).get('/api/config');
    expect(cfg.body.scanDirectories).toEqual([]);
  });
});
