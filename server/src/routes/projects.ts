import { Router } from 'express';
import path from 'path';
import type { ProjectAnalyzer } from '../services/project-analyzer';
import type { CacheManager } from '../services/cache-manager';
import type { DiscoveryResult } from '../services/project-discovery';
import type { Project } from '../types';
import { isPathWithinScanDirs, mapLimit, SCAN_CONCURRENCY } from '../utils';

/**
 * /projects/cached serves whatever is cached immediately and refreshes it in
 * the background once it is older than this (stale-while-revalidate).
 */
const BACKGROUND_REFRESH_AFTER_MS = 2 * 60 * 1000;

interface DiscoverySummary {
  rootsScanned: number;
  projectsFound: number;
  hiddenCount: number;
  skipped: DiscoveryResult['skipped'];
}

interface ScanResult {
  projects: Project[];
  discovery: DiscoverySummary;
}

export function createProjectsRouter(
  projectAnalyzer: ProjectAnalyzer,
  cacheManager: CacheManager,
  resolveProjects: () => Promise<DiscoveryResult>,
  validationPaths: () => string[] = () => [],
  /** Live "is this path on the exclude list" check; falls back to the stored flag. */
  isHiddenPath?: (projectPath: string) => boolean
): Router {
  const router = Router();

  // What the last completed scan looked at. A project that could not be
  // analyzed is in here but not in the cache, so comparing discovery against
  // this (rather than against the cache) does not rescan forever over it.
  let lastScan: { paths: Set<string>; cacheTimestamp: number | null } | null = null;
  let inFlight: Promise<ScanResult> | null = null;

  /**
   * A project as the API reports it. `hidden` comes from the live config, so
   * hiding or unhiding shows up at once without rescanning anything;
   * `autoTags` is filled in for caches written before it was stored.
   */
  const present = (project: Project): Project => ({
    ...project,
    hidden: isHiddenPath ? isHiddenPath(project.path) : project.hidden === true,
    autoTags: project.autoTags ?? projectAnalyzer.autoTagsFor(project),
  });

  async function scanAllProjects(): Promise<ScanResult & { attempted: string[] }> {
    const discovered = await resolveProjects();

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
    // A scan can take minutes; tags or favorites saved while it ran must
    // not be overwritten by what the scan read at its start.
    const allProjects = analyzed
      .filter((project): project is Project => project !== null)
      .map((project) => projectAnalyzer.withUserData(project));

    return {
      projects: allProjects,
      attempted: entries.map((e) => e.p),
      discovery: {
        rootsScanned: discovered.rootsScanned,
        projectsFound: allProjects.length,
        hiddenCount: allProjects.filter((p) => p.hidden).length,
        skipped: discovered.skipped,
      },
    };
  }

  /** Run a full scan and cache it. Concurrent callers share one scan. */
  function runScan(): Promise<ScanResult> {
    if (!inFlight) {
      cacheManager.isScanning = true;
      inFlight = scanAllProjects()
        .then(async ({ projects, discovery, attempted }) => {
          await cacheManager.updateProjectsCache(projects);
          lastScan = { paths: new Set(attempted), cacheTimestamp: cacheManager.cache.timestamp };
          return { projects, discovery };
        })
        .finally(() => {
          cacheManager.isScanning = false;
          inFlight = null;
        });
    }
    return inFlight;
  }

  // Cheap "is the scan still running" check. Pages poll this while a scan
  // is in flight instead of re-running discovery through /projects/cached
  // every few seconds, then fetch the list once when it finishes.
  router.get('/projects/scan-status', (_req, res) => {
    res.json({
      success: true,
      scanning: cacheManager.isScanning,
      scanTime: cacheManager.cache.timestamp
        ? new Date(cacheManager.cache.timestamp).toISOString()
        : null,
    });
  });

  router.get('/projects/cached', async (_req, res) => {
    try {
      const forceRefresh = _req.query.refresh === 'true';
      // Discovery is a cheap stat/readdir walk (no git) — run it for the
      // up-to-date "found vs skipped" summary even on the cached path.
      const discovered = await resolveProjects();
      const wanted = new Set([...discovered.projects, ...discovered.hidden]);
      const discovery: DiscoverySummary = {
        rootsScanned: discovered.rootsScanned,
        projectsFound: wanted.size,
        hiddenCount: discovered.hidden.length,
        skipped: discovered.skipped,
      };

      const cached = cacheManager.cache.projects || [];
      const ageMs = cacheManager.getCacheAge();
      // Is the cache a scan of exactly what discovery finds now? (It stops
      // being one after a directories.json change or a newly added pin.)
      const scanned =
        lastScan && lastScan.cacheTimestamp === cacheManager.cache.timestamp
          ? lastScan.paths
          : new Set(cached.map((p) => p.path));
      const inSync = scanned.size === wanted.size && [...wanted].every((p) => scanned.has(p));
      // Refresh in the background when asked to, when the cache is out of
      // step with discovery, or when it is older than
      // BACKGROUND_REFRESH_AFTER_MS. Never block the response on the scan,
      // and never scan for an empty configuration.
      const stale =
        forceRefresh || !inSync || (wanted.size > 0 && ageMs > BACKGROUND_REFRESH_AFTER_MS);

      if (stale && !cacheManager.isScanning) {
        console.log('🔄 Starting background project scan...');
        runScan()
          .then(({ projects }) => {
            console.log(`✅ Background scan complete: ${projects.length} projects cached`);
          })
          .catch((error) => {
            console.error('Background scan error:', error);
          });
      }

      res.json({
        success: true,
        // Only projects that are still configured: one removed from the scan
        // config disappears now, not when the rescan lands.
        projects: cached.filter((p) => wanted.has(p.path)).map(present),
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
        const analyzed = await projectAnalyzer.analyzeProject(target, path.basename(target));
        if (!analyzed) {
          res.status(404).json({ success: false, error: 'Project could not be analyzed' });
          return;
        }
        const project = present({ ...analyzed, hidden: cached?.hidden ?? false });
        if (cached) {
          // Keep the cache's age: one fresh card must not make the whole
          // cache look freshly scanned.
          await cacheManager.replaceProject(project);
        }
        res.json({ success: true, projects: [project], scanTime: new Date().toISOString() });
        return;
      }

      console.log('🔍 Scanning for projects...');
      const { projects, discovery } = await runScan();

      console.log(
        `✅ Found ${projects.length} projects (${discovery.hiddenCount} hidden, ${discovery.rootsScanned} roots, ${discovery.skipped.length} skipped)`
      );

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
