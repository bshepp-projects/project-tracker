import fs from 'fs/promises';
import path from 'path';
import type { Project, TagRule } from '../types';
import { fileExists } from '../utils';
import type { GitAnalyzer } from './git-analyzer';
import type { UserData } from './user-data';

/**
 * Turn a GitHub remote (ssh or https, with or without a trailing `.git`)
 * into its browsable https URL. Only a *trailing* `.git` is stripped - the
 * old first-occurrence replace mangled names like `user.github.io`.
 */
export { toGitHubWebUrl } from '../utils';
import { toGitHubWebUrl } from '../utils';

/**
 * Split a project or file name into lowercase word tokens:
 * "my-APIServer_v2.prod.yml" -> my, api, server, v2, prod, yml.
 * Heuristics match whole tokens, because substring matching called "main"
 * and "email" AI projects (they contain "ai") and "product.js" production.
 */
export function nameTokens(name: string): Set<string> {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return new Set(spaced.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}

const hasAny = (tokens: Set<string>, words: string[]): boolean => words.some((w) => tokens.has(w));

/** Directory names checked, in order, for a Python virtual environment. */
export const VENV_DIR_CANDIDATES = ['venv', '.venv', 'env'];

/** Name of the project's virtualenv directory (one containing pyvenv.cfg), or null. */
export async function findVenvDir(projectPath: string): Promise<string | null> {
  for (const dir of VENV_DIR_CANDIDATES) {
    if (await fileExists(path.join(projectPath, dir, 'pyvenv.cfg'))) return dir;
  }
  return null;
}

export class ProjectAnalyzer {
  private tagRules: TagRule[] = [];

  constructor(
    private gitAnalyzer: GitAnalyzer,
    private userData: UserData
  ) {}

  loadTagRules(rules: TagRule[]): void {
    this.tagRules = rules;
  }

  async analyzeProject(projectPath: string, projectName: string): Promise<Project | null> {
    try {
      const files = await this.getFilesRecursively(projectPath);
      const fileNames = files.map((f) => path.basename(f).toLowerCase());
      const extensions = files
        .map((f) => path.extname(f).toLowerCase().slice(1))
        .filter((ext) => ext);

      const hasReadme = fileNames.some((name) => name.startsWith('readme'));
      const hasClaude = fileNames.includes('claude.md');
      // A real virtualenv on disk - not merely a requirements.txt, which used
      // to light up a "Venv" button that copied a path that did not exist.
      const venvDir = await findVenvDir(projectPath);
      const hasVenv = venvDir !== null;

      const technologies = this.detectTechnologies(extensions, fileNames);
      const category = this.detectCategory(extensions, fileNames, projectName);
      const status = this.detectStatus(fileNames);

      const stats = await fs.stat(projectPath);
      const lastModified = stats.mtime.getFullYear().toString();

      const gitPath = path.join(projectPath, '.git');
      let gitHubUrl: string | null = null;
      let isGitHub = false;
      let lastCommitDate: string | null = null;
      let githubActions = null;
      let localVsRemote = null;

      try {
        if (await fileExists(gitPath)) {
          const [remoteUrl, lastCommit, gitStatus] = await Promise.all([
            this.gitAnalyzer.getRemoteUrl(projectPath),
            this.gitAnalyzer.getLastCommit(projectPath),
            this.gitAnalyzer.getStatus(projectPath),
          ]);
          const { tree: workingTreeStatus, branch: branchStatus } = gitStatus;
          if (this.gitAnalyzer.isGitHubRepo(remoteUrl)) {
            isGitHub = true;
            gitHubUrl = toGitHubWebUrl(remoteUrl!);
            githubActions = await this.gitAnalyzer.getGitHubActions(projectPath);
          }
          if (lastCommit?.date) {
            lastCommitDate = lastCommit.date;
          }

          localVsRemote = {
            isSynced: workingTreeStatus.isClean === true && branchStatus.isSynced,
            hasUncommittedChanges: workingTreeStatus.isClean === false,
            aheadCount: branchStatus.aheadCount || 0,
            behindCount: branchStatus.behindCount || 0,
            description: branchStatus.description || 'Unknown status',
          };
        }
      } catch {
        // Ignore git errors
      }

      const autoTags = this.generateTags(status, technologies, category, projectName, projectPath);
      const userTags = this.userData.getTagsForProject(projectPath);
      const mergedTags = [...new Set([...autoTags, ...userTags])];

      return {
        name: projectName,
        path: projectPath,
        description: projectName,
        status,
        technologies,
        category,
        tags: mergedTags,
        userTags,
        autoTags,
        hasReadme,
        hasClaude,
        hasVenv,
        venvDir,
        isGitHub,
        gitHubUrl,
        lastCommitDate,
        githubActions,
        localVsRemote,
        lastUpdated: lastModified,
        isFavorite: this.userData.isFavorite(projectPath),
        isScanned: true,
        dateScanned: new Date().toISOString(),
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`Error analyzing project ${projectName}:`, msg);
      return null;
    }
  }

  /**
   * The auto-detected tags of an already-analyzed project. They depend only
   * on fields the cache stores, so a cached project's tags can be recombined
   * with new user tags without rescanning it.
   */
  autoTagsFor(project: Pick<Project, 'status' | 'technologies' | 'category' | 'name' | 'path'>): string[] {
    return this.generateTags(
      project.status ?? '',
      project.technologies ?? '',
      project.category ?? '',
      project.name ?? '',
      project.path ?? ''
    );
  }

  /**
   * Re-derive the fields that come from user data (tags, favorite) for an
   * analyzed project. Used when user data changes after the analysis - a tag
   * saved while a slow scan is running, or a cached entry being brought up to
   * date - so the result never reports tags that are no longer on disk.
   */
  withUserData(project: Project): Project {
    const autoTags = this.autoTagsFor(project);
    const userTags = this.userData.getTagsForProject(project.path);
    return {
      ...project,
      autoTags,
      userTags,
      tags: [...new Set([...autoTags, ...userTags])],
      isFavorite: this.userData.isFavorite(project.path),
    };
  }

  private async getFilesRecursively(dir: string, files: string[] = []): Promise<string[]> {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);

        if (entry.name.startsWith('.') && !entry.name.startsWith('.env')) continue;
        if (entry.name === 'node_modules') continue;
        if (entry.name === '__pycache__') continue;
        if (entry.name === '.git') continue;

        if (entry.isDirectory()) {
          if (files.length < 1000) {
            await this.getFilesRecursively(fullPath, files);
          }
        } else {
          files.push(fullPath);
        }
      }
    } catch {
      // Skip directories we can't read
    }

    return files;
  }

  detectTechnologies(extensions: string[], fileNames: string[]): string {
    const techMap: Record<string, string> = {
      py: 'Python',
      js: 'JavaScript',
      ts: 'TypeScript',
      html: 'HTML',
      css: 'CSS',
      java: 'Java',
      cpp: 'C++',
      c: 'C',
      rs: 'Rust',
      go: 'Go',
      php: 'PHP',
      rb: 'Ruby',
      swift: 'Swift',
      kt: 'Kotlin',
      vue: 'Vue.js',
      jsx: 'React',
      tsx: 'React',
    };

    const detected = new Set<string>();

    for (const ext of extensions) {
      if (techMap[ext]) {
        detected.add(techMap[ext]);
      }
    }

    if (fileNames.includes('package.json')) detected.add('Node.js');
    if (fileNames.includes('cargo.toml')) detected.add('Rust');
    if (fileNames.includes('requirements.txt') || fileNames.includes('setup.py'))
      detected.add('Python');
    if (fileNames.includes('dockerfile')) detected.add('Docker');
    if (fileNames.includes('docker-compose.yml')) detected.add('Docker');
    if (fileNames.includes('pom.xml')) detected.add('Maven');
    if (fileNames.includes('build.gradle')) detected.add('Gradle');

    return Array.from(detected).join(', ') || 'Mixed';
  }

  detectCategory(extensions: string[], fileNames: string[], projectName: string): string {
    const t = nameTokens(projectName);

    if (
      hasAny(t, ['web', 'website', 'site', 'webapp', 'frontend']) ||
      fileNames.includes('index.html')
    ) {
      return 'Web Application';
    }
    if (hasAny(t, ['ai', 'ml', 'neural', 'llm', 'gpt', 'nlp'])) {
      return 'AI/ML Project';
    }
    if (hasAny(t, ['api', 'server', 'backend', 'service'])) {
      return 'Backend Service';
    }
    if (hasAny(t, ['mobile', 'android', 'ios'])) {
      return 'Mobile Application';
    }
    if (hasAny(t, ['bot', 'discord', 'telegram'])) {
      return 'Bot/Automation';
    }
    if (hasAny(t, ['game', 'games', 'unity', 'godot'])) {
      return 'Game Development';
    }
    if (fileNames.includes('setup.py') || fileNames.includes('__init__.py')) {
      return 'Python Package';
    }
    if (fileNames.includes('package.json')) {
      return 'Node.js Project';
    }
    if (extensions.includes('unity') || extensions.includes('cs')) {
      return 'Game Development';
    }

    return 'General Project';
  }

  detectStatus(fileNames: string[]): string {
    if (
      fileNames.includes('dockerfile') ||
      fileNames.includes('docker-compose.yml') ||
      fileNames.some((name) => hasAny(nameTokens(name), ['prod', 'production']))
    ) {
      return 'Production';
    }
    return 'Development';
  }

  generateTags(
    status: string,
    technologies: string,
    category: string,
    projectName: string = '',
    projectPath: string = ''
  ): string[] {
    const tags = new Set<string>();

    // Status-based tags
    if (status.toLowerCase() === 'production') tags.add('production');
    if (status.toLowerCase() === 'development') tags.add('development');

    // Technology-based tags (generic, stays in code)
    if (technologies.includes('JavaScript') || technologies.includes('HTML')) tags.add('web');
    if (technologies.includes('React')) tags.add('frontend');
    if (technologies.includes('Node.js')) tags.add('backend');
    if (technologies.includes('Python') && (category.includes('AI') || category.includes('ML')))
      tags.add('ai');
    if (technologies.includes('Python') && !tags.has('ai')) tags.add('backend');
    if (category.includes('Web')) tags.add('web');
    if (technologies.includes('Docker')) tags.add('production');

    // Data-driven tag rules from config
    const nameLower = projectName.toLowerCase();
    const pathLower = projectPath.toLowerCase();

    for (const rule of this.tagRules) {
      const nameMatch = rule.namePatterns.some((p) => nameLower.includes(p));
      const pathMatch = rule.pathPatterns.some((p) => pathLower.includes(p));
      if (nameMatch || pathMatch) {
        tags.add(rule.tag);
      }
    }

    // Category-based AI tag
    if (category.includes('AI') || category.includes('ML')) {
      tags.add('ai');
    }

    return Array.from(tags);
  }
}
