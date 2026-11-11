import { Router } from 'express';
import path from 'path';
import type { ClaudeAnalyzer } from '../services/claude-analyzer';
import type { DiscoveryResult } from '../services/project-discovery';
import type { ClaudeProject } from '../types';
import { mapLimit, SCAN_CONCURRENCY } from '../utils';

export function createClaudeRouter(
  claudeAnalyzer: ClaudeAnalyzer,
  resolveProjects: () => Promise<DiscoveryResult>
): Router {
  const router = Router();

  router.get('/claude/projects', async (_req, res) => {
    try {
      console.log('🤖 Scanning for Claude projects...');
      const discovered = await resolveProjects();

      const analyzed = await mapLimit(discovered.projects, SCAN_CONCURRENCY, async (projectPath) => {
        try {
          return await claudeAnalyzer.analyzeClaudeProject(projectPath, path.basename(projectPath));
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          console.warn(`Could not scan ${projectPath} for Claude projects:`, msg);
          return null;
        }
      });
      const allClaudeProjects = analyzed.filter((p): p is ClaudeProject => p !== null);

      console.log(`🤖 Found ${allClaudeProjects.length} Claude projects`);
      res.json({
        success: true,
        projects: allClaudeProjects,
        scanTime: new Date().toISOString(),
        discovery: {
          rootsScanned: discovered.rootsScanned,
          projectsFound: discovered.projects.length,
          skipped: discovered.skipped,
        },
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error('Error scanning Claude projects:', error);
      res.status(500).json({ success: false, error: msg });
    }
  });

  return router;
}
