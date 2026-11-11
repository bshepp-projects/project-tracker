import { Router } from 'express';
import path from 'path';
import type { ProjectAnalyzer } from '../services/project-analyzer';
import type { CacheManager } from '../services/cache-manager';
import type { DiscoveryResult } from '../services/project-discovery';
import type { Project } from '../types';
import { isPathWithinScanDirs, mapLimit, SCAN_CONCURRENCY } from '../utils';

/**
 * /projects/cached serves whatever is cached immediately and refreshes it in
 * the background once it is older than this (stale-while-revalidate). The
 * CacheManager's 1-hour TTL only decides whether a cache loaded from disk is
 * usable at all.
 */
const BACKGROUND_REFRESH_AFTER_MS = 2 * 60 * 1000;

interface DiscoverySummary {
  rootsScanned: number;
  projectsFound: number;
  hiddenCount: number;
  skipped: DiscoveryResult['skipped'];
}

export function createProjectsRouter(
  projectAnalyzer: ProjectAnalyzer,
  cacheManager: CacheManager,
  resolveProjects: () => Promise<DiscoveryResult>,
  validationPaths: () => string[] = () => []
): Router {
  const router = Router();

  async function scanAllProjects(): Promise<{ projects: Project[]; discovery: DiscoverySummary }> {
    const discovered = await resolveProjects();
    const allProjects: Project[] = [];

    const entries = [
      ...discovered.projects.map((p) => ({ p, hidden: false })),
      ...discovered.hidden.map((p) => ({ p, hidden: true })),
    ];

    const analyzed = await mapLimit(entries, SCAN_CONCURRENCY, async ({ p: projectPath, hidden }) => {
      try {
        const project = await projectAnalyzer.analyzeProject(projectPath, path.basename(projectPath));
        if (project) project.hidden = hidden;
        return project;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.warn(`Could not analyze ${projectPath}:`, msg);
        return null;
      }
    });
    for (const project of analyzed) {
      if (project) allProjects.push(project);
    }

    return {
      projects: allProjects,
      discovery: {
        rootsScanned: discovered.rootsScanned,
        projectsFound: allProjects.length,
        hiddenCount: allProjects.filter((p) => p.hidden).length,
        skipped: discovered.skipped,
      },
    };
  }

  router.get('/projects/cached', async (_req, res) => {
    try {
      const forceRefresh = _req.query.refresh === 'true';
      // Discovery is a cheap stat/readdir walk (no git) — run it for the
      // up-to-date "found vs skipped" summary even on the cached path.
      const discovered = await resolveProjects();
      const totalDiscovered = discovered.projects.length + discovered.hidden.length;
      const discovery: DiscoverySummary = {
        rootsScanned: discovered.rootsScanned,
        projectsFound: totalDiscovered,
        hiddenCount: discovered.hidden.length,
        skipped: discovered.skipped,
      };

      const cacheCount = (cacheManager.cache.projects || []).length;
      const ageMs = cacheManager.getCacheAge();
      // Refresh in the background when the cache is missing, expired, older
      // than BACKGROUND_REFRESH_AFTER_MS, or out of sync with what discovery
      // now finds (e.g. after a directories.json change). Never block the
      // response on the scan.
      const stale =
        forceRefresh ||
        !cacheManager.isCacheValid() ||
        cacheCount !== totalDiscovered ||
        ageMs > BACKGROUND_REFRESH_AFTER_MS;

      if (stale && !cacheManager.isScanning) {
        cacheManager.isScanning = true;
        console.log('🔄 Starting background project scan...');
        scanAllProjects()
          .then(async ({ projects }) => {
            await cacheManager.updateProjectsCache(projects);
            cacheManager.isScanning = false;
            console.log(`✅ Background scan complete: ${projects.length} projects cached`);
          })
          .catch((error) => {
            console.error('Background scan error:', error);
            cacheManager.isScanning = false;
          });
      }

      res.json({
        success: true,
        projects: cacheManager.cache.projects || [],
        fromCache: true,
        scanning: cacheManager.isScanning,
        cacheAge: ageMs,
        scanTime: cacheManager.cache.timestamp
          ? new Date(cacheManager.cache.timestamp).toISOString()
          : null,
        discovery,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error with cached projects:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  router.get('/projects', async (req, res) => {
    try {
      // ?path=<project> re-analyzes just that project (the card's 🔄 button)
      // instead of rescanning everything.
      if (typeof req.query.path === 'string' && req.query.path) {
        const target = path.resolve(req.query.path);
        if (!isPathWithinScanDirs(target, validationPaths())) {
          res.status(403).json({ success: false, error: 'Path is outside the configured scan directories' });
          return;
        }
        const cached = cacheManager.cache.projects.find((p) => p.path === target);
        const project = await projectAnalyzer.analyzeProject(target, path.basename(target));
        if (!project) {
          res.status(404).json({ success: false, error: 'Project could not be analyzed' });
          return;
        }
        project.hidden = cached?.hidden ?? false;
        if (cached) {
          // Keep the cache's age: one fresh card must not make the whole
          // cache look freshly scanned.
          await cacheManager.replaceProject(project);
        }
        res.json({ success: true, projects: [project], scanTime: new Date().toISOString() });
        return;
      }

      console.log('🔍 Scanning for projects...');
      const { projects, discovery } = await scanAllProjects();

      console.log(
        `✅ Found ${projects.length} projects (${discovery.hiddenCount} hidden, ${discovery.rootsScanned} roots, ${discovery.skipped.length} skipped)`
      );
      await cacheManager.updateProjectsCache(projects);

      res.json({
        success: true,
        projects,
        scanTime: new Date().toISOString(),
        discovery,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error scanning projects:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  return router;
}
