import { Router } from 'express';
import fs from 'fs/promises';
import type { UserData } from '../services/user-data';
import type { CacheManager } from '../services/cache-manager';
import type { ProjectAnalyzer } from '../services/project-analyzer';
import type { DiscoveryResult } from '../services/project-discovery';
import { isPathWithinScanDirs } from '../utils';

const MAX_TAG_LENGTH = 50;
const MAX_TAGS_PER_PROJECT = 50;

/**
 * Validate a client-supplied tag list. Returns the cleaned list (trimmed,
 * de-duplicated) or an error message. Tags are rendered into every page, so
 * the server refuses anything that is not a short plain string rather than
 * relying on each page to cope.
 */
export function normalizeTags(input: unknown): string[] | string {
  if (!Array.isArray(input)) return 'Tags must be an array';
  if (input.length > MAX_TAGS_PER_PROJECT) {
    return `Too many tags (max ${MAX_TAGS_PER_PROJECT})`;
  }
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string') return 'Each tag must be a string';
    const tag = raw.trim();
    if (!tag) return 'Tags cannot be empty';
    if (tag.length > MAX_TAG_LENGTH) return `Tag too long (max ${MAX_TAG_LENGTH} characters)`;
    if (/[\x00-\x1f\x7f]/.test(tag)) return 'Tags cannot contain control characters';
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

export function createTagsRouter(
  userData: UserData,
  cacheManager: CacheManager,
  projectAnalyzer: ProjectAnalyzer,
  resolveProjects: () => Promise<DiscoveryResult>,
  validationPaths: () => string[]
): Router {
  const router = Router();

  /**
   * Bring cached projects' tags back in line with user data. The pages read
   * tags from /projects/cached, so a save that only wrote user-data.json was
   * invisible (and looked lost on reload) until the next full rescan.
   */
  const retagCached = (onlyPath?: string): Promise<number> =>
    cacheManager.patchProjects((project) =>
      onlyPath !== undefined && project.path !== onlyPath
        ? null
        : projectAnalyzer.withUserData(project)
    );

  router.get('/tags', (_req, res) => {
    try {
      // Tags are already aggregated into the cache by the projects scan.
      // Re-deriving them here meant re-analyzing every project on each
      // request, which timed out once discovery found many projects.
      const tags = Array.from(cacheManager.cache.tags).sort();
      res.json({ success: true, tags, scanTime: new Date().toISOString() });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error getting tags:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  router.get('/projects/:projectPath/tags', (req, res) => {
    try {
      const decodedPath = req.params.projectPath; // Express has already URL-decoded it

      if (!isPathWithinScanDirs(decodedPath, validationPaths())) {
        res.status(403).json({ success: false, error: 'Path is outside the configured scan directories' });
        return;
      }

      const tags = userData.getTagsForProject(decodedPath);
      res.json({ success: true, projectPath: decodedPath, tags });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error getting project tags:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  router.post('/projects/:projectPath/tags', async (req, res) => {
    try {
      const tags = normalizeTags(req.body?.tags);

      if (typeof tags === 'string') {
        res.status(400).json({ success: false, error: tags });
        return;
      }

      const decodedPath = req.params.projectPath; // Express has already URL-decoded it

      if (!isPathWithinScanDirs(decodedPath, validationPaths())) {
        res.status(403).json({ success: false, error: 'Path is outside the configured scan directories' });
        return;
      }

      try {
        await fs.access(decodedPath);
      } catch {
        res.status(404).json({ success: false, error: 'Project directory not found' });
        return;
      }

      await userData.update(() => userData.setTagsForProject(decodedPath, tags));
      await retagCached(decodedPath);

      console.log(`🏷️ Saved tags for ${decodedPath}: ${tags.join(', ')}`);
      res.json({ success: true, message: 'Tags saved successfully', projectPath: decodedPath, tags });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error updating project tags:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  router.delete('/tags/:tagName', async (req, res) => {
    try {
      const { tagName } = req.params;
      console.log(`🗑️ Removing tag: ${tagName}`);

      const removedFromCount = await userData.update(() => userData.removeTagFromAll(tagName));
      await retagCached();

      // Only user-assigned tags can be removed: an auto-detected tag is
      // re-derived from the project on every scan, so say so instead of
      // reporting a removal that would silently undo itself.
      const stillAutoDetected = cacheManager.cache.projects.filter((p) =>
        (p.tags ?? []).includes(tagName)
      ).length;

      res.json({
        success: true,
        message:
          `Tag "${tagName}" removed from ${removedFromCount} project(s)` +
          (stillAutoDetected > 0
            ? `; still auto-detected on ${stillAutoDetected} project(s)`
            : ''),
        removedFromCount,
        stillAutoDetected,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error removing tag:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  return router;
}
