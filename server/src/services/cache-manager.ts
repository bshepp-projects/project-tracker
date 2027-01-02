import fs from 'fs/promises';
import { writeFileAtomic } from '../utils';
import type { CacheData, Project, ClaudeProject, GitRepo } from '../types';

const CACHE_VERSION = '1.0.0';
const CACHE_MAX_AGE = 1000 * 60 * 60; // 1 hour

export class CacheManager {
  cache: CacheData = {
    version: CACHE_VERSION,
    timestamp: null,
    projects: [],
    claudeProjects: [],
    gitRepos: [],
    tags: new Set(),
  };

  isScanning = false;

  constructor(private cacheFilePath: string) {}

  async loadCache(): Promise<boolean> {
    try {
      const data = await fs.readFile(this.cacheFilePath, 'utf8');
      const loaded = JSON.parse(data);

      if (loaded.version === CACHE_VERSION) {
        this.cache = {
          ...loaded,
          tags: new Set(loaded.tags || []),
        };
        console.log(
          `📦 Loaded cache with ${this.cache.projects.length} projects (age: ${this.getCacheAge()}ms)`
        );
        return true;
      }
    } catch {
      console.log('📦 No valid cache found, will scan on first request');
    }
    return false;
  }

  async saveCache(opts: { keepTimestamp?: boolean } = {}): Promise<void> {
    try {
      const toSave = {
        ...this.cache,
        tags: Array.from(this.cache.tags),
        timestamp: opts.keepTimestamp ? this.cache.timestamp : Date.now(),
      };
      await writeFileAtomic(this.cacheFilePath, JSON.stringify(toSave, null, 2));
      console.log(`💾 Saved cache with ${this.cache.projects.length} projects`);
    } catch (error) {
      console.error('Error saving cache:', error);
    }
  }

  getCacheAge(): number {
    if (!this.cache.timestamp) return Infinity;
    return Date.now() - this.cache.timestamp;
  }

  isCacheValid(maxAge: number = CACHE_MAX_AGE): boolean {
    return this.cache.projects.length > 0 && this.getCacheAge() < maxAge;
  }

  /** Recompute the tag vocabulary from the cached projects. */
  private rebuildTags(): void {
    this.cache.tags = new Set<string>();
    for (const project of this.cache.projects) {
      if (project.tags && Array.isArray(project.tags)) {
        for (const tag of project.tags) {
          this.cache.tags.add(tag);
        }
      }
    }
  }

  async updateProjectsCache(projects: Project[]): Promise<void> {
    this.cache.projects = projects;
    this.cache.timestamp = Date.now();
    this.rebuildTags();
    await this.saveCache();
  }

  /** Swap one project's entry in place without resetting the cache's age. */
  async replaceProject(project: Project): Promise<void> {
    const idx = this.cache.projects.findIndex((p) => p.path === project.path);
    if (idx === -1) return;
    this.cache.projects[idx] = project;
    this.rebuildTags();
    await this.saveCache({ keepTimestamp: true });
  }

  /**
   * Apply a small change (tags, favorite) to cached projects without
   * resetting the cache's age. `change` returns the fields to overwrite, or
   * null to leave that project alone. Without this a saved tag was missing
   * from /projects/cached - and so from every page - until the next rescan.
   */
  async patchProjects(change: (project: Project) => Partial<Project> | null): Promise<number> {
    let changed = 0;
    this.cache.projects = this.cache.projects.map((project) => {
      const patch = change(project);
      if (!patch) return project;
      changed++;
      return { ...project, ...patch };
    });
    if (changed > 0) {
      this.rebuildTags();
      await this.saveCache({ keepTimestamp: true });
    }
    return changed;
  }

  async updateClaudeCache(claudeProjects: ClaudeProject[]): Promise<void> {
    this.cache.claudeProjects = claudeProjects;
    await this.saveCache();
  }

  async updateGitCache(gitRepos: GitRepo[]): Promise<void> {
    this.cache.gitRepos = gitRepos;
    await this.saveCache();
  }

  async invalidateCache(): Promise<void> {
    this.cache = {
      version: CACHE_VERSION,
      timestamp: null,
      projects: [],
      claudeProjects: [],
      gitRepos: [],
      tags: new Set(),
    };
    try {
      await fs.unlink(this.cacheFilePath);
      console.log('🗑️ Cache invalidated');
    } catch {
      // File might not exist
    }
  }
}
