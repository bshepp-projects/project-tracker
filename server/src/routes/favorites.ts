import { Router } from 'express';
import type { UserData } from '../services/user-data';
import type { CacheManager } from '../services/cache-manager';
import { isPathWithinScanDirs } from '../utils';

export function createFavoritesRouter(
  userData: UserData,
  validationPaths: () => string[],
  cacheManager?: CacheManager
): Router {
  const router = Router();

  // /projects/cached reports isFavorite per project; keep it in step with
  // user data instead of leaving it stale until the next rescan.
  const syncCache = async (projectPath: string): Promise<void> => {
    const isFavorite = userData.isFavorite(projectPath);
    await cacheManager?.patchProjects((p) =>
      p.path === projectPath && p.isFavorite !== isFavorite ? { isFavorite } : null
    );
  };

  router.get('/favorites', (_req, res) => {
    res.json({ success: true, favorites: userData.favorites });
  });

  router.post('/favorites', async (req, res) => {
    try {
      const { projectPath } = req.body;

      if (!projectPath || typeof projectPath !== 'string') {
        res.status(400).json({ success: false, error: 'Project path is required' });
        return;
      }

      if (!isPathWithinScanDirs(projectPath, validationPaths())) {
        res.status(403).json({ success: false, error: 'Path is outside the configured scan directories' });
        return;
      }

      if (await userData.update(() => userData.addFavorite(projectPath))) {
        console.log(`⭐ Added favorite: ${projectPath}`);
      }
      await syncCache(projectPath);

      res.json({ success: true, message: 'Favorite added', favorites: userData.favorites });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error adding favorite:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  router.delete('/favorites', async (req, res) => {
    try {
      const { projectPath } = req.body;

      if (!projectPath || typeof projectPath !== 'string') {
        res.status(400).json({ success: false, error: 'Project path is required' });
        return;
      }

      // Anything already stored may always be removed (so favorites orphaned
      // by a scan-config change stay deletable); otherwise apply the same
      // containment check as POST.
      if (
        !userData.favorites.includes(projectPath) &&
        !isPathWithinScanDirs(projectPath, validationPaths())
      ) {
        res.status(403).json({ success: false, error: 'Path is outside the configured scan directories' });
        return;
      }

      if (await userData.update(() => userData.removeFavorite(projectPath))) {
        console.log(`⭐ Removed favorite: ${projectPath}`);
      }
      await syncCache(projectPath);

      res.json({ success: true, message: 'Favorite removed', favorites: userData.favorites });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error removing favorite:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  return router;
}
