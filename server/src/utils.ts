import fs from 'fs/promises';
import path from 'path';

import type { DirectoriesConfig } from './types';

/**
 * Parse directories.json content. Tolerates a leading UTF-8 BOM (what
 * PowerShell writes as "UTF-8") and rejects non-object payloads, so a
 * corrupt file throws a clear error instead of silently emptying the
 * scan config. (0xFEFF spelled numerically to keep this file ASCII.)
 */
export function parseDirectoriesConfig(raw: string): DirectoriesConfig {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const parsed = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('directories config must be a JSON object');
  }
  return parsed as DirectoriesConfig;
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Directories that are never treated as scannable projects.
 * Single source of truth — previously copy-pasted across four route files
 * (the git route's copy was missing the dot-directory clause).
 */
export function shouldSkipDirectory(dirName: string): boolean {
  return (
    dirName.startsWith('$Temp') ||
    dirName.endsWith('.tmp') ||
    dirName === '$RECYCLE.BIN' ||
    dirName === 'System Volume Information' ||
    (dirName.startsWith('.') && dirName !== '.claude')
  );
}

/**
 * True only if `targetPath` is one of the configured scan directories or
 * lives inside one. Used to reject client-supplied paths that would let the
 * API read/write user data keyed to arbitrary filesystem locations.
 */
export function isPathWithinScanDirs(targetPath: string, scanDirs: string[]): boolean {
  const resolvedTarget = path.resolve(targetPath);
  return scanDirs.some((dir) => {
    const resolvedDir = path.resolve(dir);
    return (
      resolvedTarget === resolvedDir ||
      resolvedTarget.startsWith(resolvedDir + path.sep)
    );
  });
}

/** Hostnames that always refer to this machine. */
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

export interface OriginPolicy {
  /** Extra hostnames to trust (ALLOWED_HOSTS) - e.g. a reverse proxy's name. */
  extraHosts?: string[];
  /** Trust Origin "null" (file:// pages). Off by default - see isAllowedOrigin. */
  allowNullOrigin?: boolean;
}

/** Lowercased hostname of a `host[:port]` value, IPv6 brackets stripped; null if unparseable. */
export function hostnameOf(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

function isTrustedHostname(hostname: string, extraHosts: string[] = []): boolean {
  return (
    LOCAL_HOSTNAMES.has(hostname) || extraHosts.some((h) => h.toLowerCase() === hostname)
  );
}

/**
 * Host-header allowlist. Defeats DNS rebinding: a hostile site that re-points
 * its own domain at 127.0.0.1 still sends its own name in `Host`, so the
 * request is refused even though the browser considers it same-origin.
 */
export function isAllowedHost(hostHeader: string | undefined, extraHosts: string[] = []): boolean {
  const hostname = hostnameOf(hostHeader);
  return hostname !== null && isTrustedHostname(hostname, extraHosts);
}

/**
 * Origin allowlist for this localhost tool. Permits non-browser /
 * same-origin GETs (no Origin), localhost/127.0.0.1/::1 on any port, and
 * any configured extra hosts. Everything else is denied.
 *
 * Origin "null" is what file:// pages send - but it is also what ANY website
 * can send from a sandboxed iframe, so trusting it lets arbitrary sites call
 * the API. It is therefore opt-in (ALLOW_FILE_ORIGIN); the pages are served
 * by this server instead, which makes them same-origin.
 */
export function isAllowedOrigin(origin: string | undefined, policy: OriginPolicy = {}): boolean {
  if (!origin) return true;
  if (origin === 'null') return policy.allowNullOrigin === true;
  try {
    const hostname = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return isTrustedHostname(hostname, policy.extraHosts);
  } catch {
    return false;
  }
}

/**
 * Write a file via a temp file + rename so a crash or full disk mid-write
 * cannot leave a truncated JSON file behind. Throws on failure.
 */
export async function writeFileAtomic(filePath: string, data: string): Promise<void> {
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, filePath);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

/**
 * True if `addr` is an IPv4/IPv6 loopback address. Used to gate the local
 * action bridge so it only ever fires for requests from the same machine.
 * Node may report loopback as `::1` or the IPv4-mapped `::ffff:127.0.0.1`.
 */
export function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  if (addr === '::1' || addr === '::ffff:127.0.0.1') return true;
  const v4 = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/**
 * Normalize a client-supplied path: trim, convert a Windows drive path to a
 * WSL `/mnt/<drive>` path when running on Linux, expand a leading `~/`, then
 * resolve to an absolute path. Shared by the directories route (POST/DELETE/
 * restore) so path matching is consistent. Pure; `platform` is injectable
 * for testing.
 */
export function normalizeInputPath(
  input: string,
  platform: NodeJS.Platform = process.platform
): string {
  let p = input.trim();
  if (platform === 'linux') {
    const m = p.match(/^([A-Za-z]):[\\/]/);
    if (m) {
      const drive = m[1].toLowerCase();
      const rest = p.substring(2).replace(/\\/g, '/');
      p = `/mnt/${drive}${rest}`;
    }
  }
  if (p.startsWith('~/')) {
    const home = process.env.HOME || process.env.USERPROFILE || '';
    p = path.join(home, p.substring(2));
  }
  return path.resolve(p);
}

/**
 * Map over `items` running at most `limit` calls at once, preserving order.
 * Scans spawn several git processes per project; unbounded Promise.all over
 * a hundred projects would fork hundreds of processes at the same moment.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

/** How many projects to analyze at once during a scan. */
export const SCAN_CONCURRENCY = 6;

// owner / repository as GitHub allows them; a lone "." or ".." is not a name.
const GH_NAME = '(?!\\.{1,2}(?:/|$))[A-Za-z0-9._-]+';
const GH_TAIL = `(${GH_NAME})/(${GH_NAME}?)(?:\\.git)?/?$`;
/** git@github.com:owner/repo(.git) */
const GH_SCP_REMOTE = new RegExp(`^(?:[A-Za-z0-9._-]+@)?github\\.com:/?${GH_TAIL}`, 'i');
/** https://[user[:token]@]github.com[:port]/owner/repo(.git), also ssh:// and git:// */
const GH_URL_REMOTE = new RegExp(
  `^(?:https?|ssh|git|git\\+ssh)://(?:[^@/\\s]+@)?(?:www\\.)?github\\.com(?::\\d+)?/${GH_TAIL}`,
  'i'
);

/**
 * The GitHub web URL of a git remote, or null when the remote is not a
 * github.com repository.
 *
 * The remote is read from a scanned folder's .git/config - written by whoever
 * made that folder - and the pages open the result in the browser. So it is
 * rebuilt from a parsed owner/repo and never passed through: a remote such as
 * "javascript:...//github.com/x" used to count as GitHub (it "includes
 * github.com") and reach window.open unchanged, and credentials embedded in an
 * https remote used to survive into the link.
 */
export function toGitHubWebUrl(remoteUrl: string | null | undefined): string | null {
  if (!remoteUrl) return null;
  const remote = remoteUrl.trim();
  const match = GH_SCP_REMOTE.exec(remote) ?? GH_URL_REMOTE.exec(remote);
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}
