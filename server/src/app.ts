import express from 'express';
import cors from 'cors';

import path from 'path';

import { isAllowedHost, isAllowedOrigin } from './utils';

import type { DiscoveryResult } from './services/project-discovery';
import type { CacheManager } from './services/cache-manager';
import type { UserData } from './services/user-data';
import type { ProjectAnalyzer } from './services/project-analyzer';
import type { ClaudeAnalyzer } from './services/claude-analyzer';
import type { GitAnalyzer } from './services/git-analyzer';

import { createHealthRouter } from './routes/health';
import { createProjectsRouter } from './routes/projects';
import { createDirectoriesRouter } from './routes/directories';
import { createTagsRouter } from './routes/tags';
import { createFavoritesRouter } from './routes/favorites';
import { createClaudeRouter } from './routes/claude';
import { createGitRouter } from './routes/git';
import { createActionsRouter } from './routes/actions';

export interface AppDependencies {
  cacheManager: CacheManager;
  userData: UserData;
  projectAnalyzer: ProjectAnalyzer;
  claudeAnalyzer: ClaudeAnalyzer;
  gitAnalyzer: GitAnalyzer;
  getScanDirectories: () => string[];
  setScanDirectories: (dirs: string[]) => void;
  saveDirectories: () => Promise<void>;
  getScanExclude: () => string[];
  setScanExclude: (e: string[]) => void;
  /** Configured parent roots (for path-containment validation). */
  getProjectRoots: () => string[];
  /** Configured discovery depth (reported by GET /config). */
  getScanMaxDepth?: () => number;
  /** Run discovery: expand roots + pins into the effective project set. */
  resolveProjects: () => Promise<DiscoveryResult>;
  /** Local action bridge gating (off by default; inert unless loopback). */
  localActions: { enabled: boolean; hostIsLoopback: boolean };
  /** Request-origin policy. Defaults to loopback-only, no file:// pages. */
  security?: {
    /** Extra trusted hostnames (ALLOWED_HOSTS), e.g. a reverse proxy's name. */
    allowedHosts?: string[];
    /** Trust Origin "null" so file:// pages can call the API (ALLOW_FILE_ORIGIN). */
    allowFileOrigin?: boolean;
  };
  /** Repo root holding the HTML pages + shared/; when set they are served at /. */
  staticRoot?: string;
  /** Test seam: override the spawn runner. */
  spawnAction?: (file: string, args: string[]) => void | Promise<void>;
  /** Test seam: override the platform used to build commands. */
  actionPlatform?: NodeJS.Platform;
}

const STATIC_FILES = [
  'project-tracker.html',
  'claude-tracker.html',
  'git-tracker.html',
  'favicon.svg',
  'favicon-32x32.png',
];

export function createApp(deps: AppDependencies): express.Express {
  const app = express();
  const extraHosts = deps.security?.allowedHosts ?? [];
  const originPolicy = {
    extraHosts,
    allowNullOrigin: deps.security?.allowFileOrigin === true,
  };

  // Refuse - not merely withhold CORS headers from - any request that does
  // not come from a trusted place. Withholding headers only stops a hostile
  // page *reading* the reply; the request would still run. The Host check
  // additionally stops DNS rebinding, where the browser treats the attacker's
  // page as same-origin and so sends no cross-origin signal at all.
  app.use((req, res, next) => {
    if (!isAllowedHost(req.headers.host, extraHosts)) {
      res.status(403).json({
        success: false,
        error: `Host "${req.headers.host ?? ''}" is not allowed (add it to ALLOWED_HOSTS to permit it)`,
      });
      return;
    }
    const origin = req.headers.origin;
    if (!isAllowedOrigin(origin, originPolicy)) {
      res.status(403).json({
        success: false,
        error:
          origin === 'null'
            ? 'Requests from file:// pages are disabled - open the tracker from this server instead, or set ALLOW_FILE_ORIGIN=1'
            : `Origin "${origin}" is not allowed (add its host to ALLOWED_HOSTS to permit it)`,
      });
      return;
    }
    next();
  });

  app.use(
    cors({
      origin: (origin, callback) =>
        callback(null, isAllowedOrigin(origin ?? undefined, originPolicy)),
    })
  );
  app.use(express.json());

  // Serve the frontend so the pages are same-origin with the API. Only the
  // known pages and shared assets are exposed - never the repo root, which
  // also holds server/user-data.json and .git.
  if (deps.staticRoot) {
    const root = deps.staticRoot;
    app.get('/', (_req, res) => res.redirect('project-tracker.html'));
    for (const file of STATIC_FILES) {
      app.get(`/${file}`, (_req, res) => res.sendFile(file, { root }));
    }
    app.use('/shared', express.static(path.join(root, 'shared')));
  }

  const validationPaths = () => [...deps.getScanDirectories(), ...deps.getProjectRoots()];

  // A project is hidden exactly when its resolved path is an absolute entry
  // of `exclude` - the same rule discovery applies. Asking the live config
  // (rather than trusting a flag stored in the cache) means hide/unhide take
  // effect at once, with no rescan.
  const isHiddenPath = (projectPath: string): boolean => {
    const target = path.resolve(projectPath);
    return deps.getScanExclude().some((e) => path.isAbsolute(e) && path.resolve(e) === target);
  };

  app.use('/api', createHealthRouter());
  app.use(
    '/api',
    createProjectsRouter(
      deps.projectAnalyzer,
      deps.cacheManager,
      deps.resolveProjects,
      validationPaths,
      isHiddenPath
    )
  );
  app.use(
    '/api',
    createDirectoriesRouter(
      deps.getScanDirectories,
      deps.setScanDirectories,
      deps.saveDirectories,
      deps.getScanExclude,
      deps.setScanExclude,
      validationPaths,
      deps.getProjectRoots,
      deps.getScanMaxDepth
    )
  );
  app.use(
    '/api',
    createTagsRouter(deps.userData, deps.cacheManager, deps.projectAnalyzer, deps.resolveProjects, validationPaths)
  );
  app.use('/api', createFavoritesRouter(deps.userData, validationPaths, deps.cacheManager));
  app.use('/api', createClaudeRouter(deps.claudeAnalyzer, deps.resolveProjects));
  app.use('/api', createGitRouter(deps.gitAnalyzer, deps.resolveProjects, validationPaths));
  app.use(
    '/api',
    createActionsRouter({
      enabled: deps.localActions.enabled,
      hostIsLoopback: deps.localActions.hostIsLoopback,
      validationPaths,
      spawnAction: deps.spawnAction,
      platform: deps.actionPlatform,
    })
  );

  return app;
}
