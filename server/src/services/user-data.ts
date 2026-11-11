import fs from 'fs/promises';
import type { UserDataStore } from '../types';
import { writeFileAtomic } from '../utils';

export class UserData {
  private data: UserDataStore = { tags: {}, favorites: [] };

  constructor(private filePath: string) {}

  get tags(): Record<string, string[]> {
    return this.data.tags;
  }

  get favorites(): string[] {
    return this.data.favorites;
  }

  /**
   * Set when the file exists but could not be read as user data. While set,
   * save() refuses to run: writing the (empty) in-memory state would destroy
   * whatever tags/favorites are still recoverable from the file.
   */
  loadError: string | null = null;

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        console.log('👤 No user data file found, starting fresh');
      } else {
        this.loadError = error instanceof Error ? error.message : String(error);
        console.error(`⚠️ Could not read user data (${this.filePath}): ${this.loadError}`);
      }
      return;
    }
    try {
      const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
      const loaded = JSON.parse(text);
      if (typeof loaded !== 'object' || loaded === null || Array.isArray(loaded)) {
        throw new Error('user data must be a JSON object');
      }
      const tags = loaded.tags ?? {};
      const favorites = loaded.favorites ?? [];
      if (typeof tags !== 'object' || tags === null || Array.isArray(tags)) {
        throw new Error('"tags" must be an object');
      }
      if (!Array.isArray(favorites)) {
        throw new Error('"favorites" must be an array');
      }
      this.data = { tags, favorites };
      this.loadError = null;
      console.log(
        `👤 Loaded user data: ${Object.keys(this.data.tags).length} projects with custom tags, ${this.data.favorites.length} favorites`
      );
    } catch (error) {
      this.loadError = error instanceof Error ? error.message : String(error);
      console.error(`⚠️ Invalid user data file (${this.filePath}): ${this.loadError}`);
    }
  }

  /** Persist to disk (atomically). Throws if the write cannot be done. */
  async save(): Promise<void> {
    if (this.loadError) {
      throw new Error(
        `Not saving user data: the existing file is invalid and would be overwritten (${this.loadError})`
      );
    }
    await writeFileAtomic(this.filePath, JSON.stringify(this.data, null, 2));
    console.log('💾 Saved user data');
  }

  /**
   * Apply a mutation and persist it. If the save fails the in-memory state
   * is rolled back, so the API never reports state that is not on disk.
   */
  async update<T>(mutate: () => T): Promise<T> {
    const before = JSON.stringify(this.data);
    const result = mutate();
    if (JSON.stringify(this.data) === before) return result; // nothing changed
    try {
      await this.save();
    } catch (error) {
      this.data = JSON.parse(before);
      throw error;
    }
    return result;
  }

  getTagsForProject(projectPath: string): string[] {
    return this.data.tags[projectPath] || [];
  }

  setTagsForProject(projectPath: string, tags: string[]): void {
    this.data.tags[projectPath] = tags;
  }

  removeTagFromAll(tagName: string): number {
    let removedFromCount = 0;
    for (const projectPath of Object.keys(this.data.tags)) {
      const tags = this.data.tags[projectPath];
      const index = tags.indexOf(tagName);
      if (index !== -1) {
        tags.splice(index, 1);
        removedFromCount++;
      }
    }
    return removedFromCount;
  }

  isFavorite(projectPath: string): boolean {
    return this.data.favorites.includes(projectPath);
  }

  addFavorite(projectPath: string): boolean {
    if (!this.data.favorites.includes(projectPath)) {
      this.data.favorites.push(projectPath);
      return true;
    }
    return false;
  }

  removeFavorite(projectPath: string): boolean {
    const index = this.data.favorites.indexOf(projectPath);
    if (index > -1) {
      this.data.favorites.splice(index, 1);
      return true;
    }
    return false;
  }
}
