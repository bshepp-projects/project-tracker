import { Router } from 'express';
import path from 'path';
import type { GitAnalyzer } from '../services/git-analyzer';
import type { DiscoveryResult } from '../services/project-discovery';
import type { GitRepo } from '../types';
import { isPathWithinScanDirs, mapLimit, SCAN_CONCURRENCY } from '../utils';

/**
 * Don't start another full git scan if one finished this recently. Pages poll
 * this endpoint while a scan is running; without the window every poll (and
 * every page load) kicked off a fresh scan of every repo.
 */
const MIN_RESCAN_INTERVAL_MS = 15 * 1000;

export function createGitRouter(
  gitAnalyzer: GitAnalyzer,
  resolveProjects: () => Promise<DiscoveryResult>,
  validationPaths: () => string[] = () => []
): Router {
  const router = Router();

  // Scanning N repos × several git calls each is slow and unbounded; doing
  // it synchronously per request timed out behind the reverse proxy once
  // discovery found many projects. Same fix as /projects/cached: serve the
  // last result instantly and refresh in the background. In-memory is fine —
  // git status is live data, cheap to recompute after a restart.
  let cache: GitRepo[] = [];
  let cacheTime = 0;
  let discovery: DiscoveryResult | null = null;
  let scanning = false;

  async function scan(): Promise<void> {
    const discovered = await resolveProjects();
    const analyzed = await mapLimit(discovered.projects, SCAN_CONCURRENCY, async (projectPath) => {
      try {
        return await gitAnalyzer.analyzeGitRepo(projectPath, path.basename(projectPath));
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.warn(`Could not scan ${projectPath} for git repos:`, msg);
        return null;
      }
    });
    const repos = analyzed.filter((r): r is GitRepo => r !== null);
    cache = repos;
    cacheTime = Date.now();
    discovery = discovered;
    console.log(`🔀 Git scan complete: ${repos.length} repositories`);
  }

  router.get('/git/repos', async (req, res) => {
    try {
      // ?path=<repo> re-analyzes just that repository (the card's 🔄 button).
      if (typeof req.query.path === 'string' && req.query.path) {
        const target = path.resolve(req.query.path);
        if (!isPathWithinScanDirs(target, validationPaths())) {
          res.status(403).json({ success: false, error: 'Path is outside the configured scan directories' });
          return;
        }
        const repo = await gitAnalyzer.analyzeGitRepo(target, path.basename(target));
        if (!repo) {
          res.status(404).json({ success: false, error: 'Not a git repository' });
          return;
        }
        const idx = cache.findIndex((r) => r.path === target);
        if (idx !== -1) cache[idx] = repo;
        res.json({ success: true, repositories: [repo], scanTime: new Date().toISOString() });
        return;
      }

      const forceRefresh = req.query.refresh === 'true';
      const recentlyScanned = cacheTime > 0 && Date.now() - cacheTime < MIN_RESCAN_INTERVAL_MS;
      if (!scanning && (forceRefresh || !recentlyScanned)) {
        scanning = true;
        scan()
          .then(() => {
            scanning = false;
          })
          .catch((error) => {
            console.error('Git scan error:', error);
            scanning = false;
          });
      }

      res.json({
        success: true,
        repositories: cache,
        fromCache: cacheTime > 0,
        scanning,
        scanTime: cacheTime > 0 ? new Date(cacheTime).toISOString() : null,
        discovery: discovery
          ? {
              rootsScanned: discovery.rootsScanned,
              projectsFound: discovery.projects.length,
              skipped: discovery.skipped,
            }
          : { rootsScanned: 0, projectsFound: 0, skipped: [] },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error scanning git repositories:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  return router;
}
