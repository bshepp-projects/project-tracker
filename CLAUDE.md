# CLAUDE.md

Guidance for Claude Code when working with this repository.

## Working style — match effort to stakes

This is a personal home tool. Default to making changes directly: for small
or contained work (a single button/function/copy change, a localized bug
fix, a config edit), just make the change, run the relevant tests, and
report. Do NOT run the brainstorming → spec → writing-plans →
subagent-execution → multi-stage-review pipeline, and do not run proactive
security audits, for work like this. Reserve that full process for work that
is genuinely large, architectural, cross-cutting, or security-sensitive — or
when explicitly asked. When unsure which bucket a request is in, ask one
quick question before escalating. This takes precedence over skill defaults
(superpowers kept available, not auto-invoked for small changes).

## What This Is

Project Tracker is a local web tool for organizing projects. It has:

- **Frontend**: HTML files (`project-tracker.html`, `claude-tracker.html`, `git-tracker.html`) with shared CSS/JS in `shared/`
- **Backend**: TypeScript Express server in `server/src/`, compiled to `server/dist/`

## Commands

```bash
# Install and run
cd server && npm install && npm start
# Server runs on http://localhost:3001

# Development mode (auto-reloads on changes)
cd server && npm run dev

# Build TypeScript only
cd server && npm run build

# Run tests
cd server && npm test

# Open frontend (served by the backend; file:// pages are refused by default)
open http://localhost:3001/

# Frontend smoke test against a running server (needs puppeteer or puppeteer-core)
node scripts/frontend-smoke.js
```

## Architecture

### Backend (`server/src/`)

TypeScript source compiled to `server/dist/`. Entry point: `src/index.ts` wires up services and starts the server. `src/app.ts` creates the Express app (separated for testability): a Host/Origin gate first, then CORS, JSON parsing, an allowlist of static frontend files (`STATIC_FILES` + `shared/` — never the repo root), then the API routers.

Instance-based service classes (constructor-injected dependencies):
- `CacheManager` (`services/cache-manager.ts`) - File-based project cache. `patchProjects()` / `replaceProject()` update entries (tags, favorite, one re-analyzed project) without resetting the cache's age
- `ProjectAnalyzer` (`services/project-analyzer.ts`) - Scans directories, detects tech stacks, generates tags. `withUserData()` re-derives a project's user-data fields (tags, favorite); `autoTagsFor()` recomputes its auto tags from cached fields, no rescan
- `ClaudeAnalyzer` (`services/claude-analyzer.ts`) - Detects CLAUDE.md files and .claude directories
- `GitAnalyzer` (`services/git-analyzer.ts`) - Git status, branch info, GitHub detection (uses `execFile`, never a shell)
- `ProjectDiscovery` (`services/project-discovery.ts`) - Walks configured roots to find project dirs by marker; reports skipped paths
- `UserData` (`services/user-data.ts`) - Persists tags and favorites. Routes mutate through `update()`, which saves atomically and rolls back in memory if the save fails. A corrupt file sets `loadError` and blocks saving (so it is never overwritten); the error is surfaced via `discovery.skipped`.

`services/action-command.ts` is a pure builder (action name + path → spawn spec or copy text) used by the local action bridge.

Route handlers are in `src/routes/` (one file per resource: projects, directories, tags, favorites, git, claude, health, actions).

Tag generation uses data-driven rules from `src/config/tag-rules.json` (editable without code changes).

Types are defined in `src/types.ts`.

Data files (in `server/`, not `src/`):
- `directories.json` - Scan config: `roots` (parents auto-scanned for projects), `directories` (explicit project pins, legacy key), `exclude` (extra basenames to skip), `maxDepth` (default 3). All keys optional; legacy `{ "directories": [...] }` still works. Gitignored — local-only, not committed.
- `user-data.json` - Tags and favorites (persistent). Gitignored — it holds local paths.
- `projects-cache.json` - Cached scan results

### Frontend

HTML files link shared assets from `shared/`:
- `shared/shared.css` - Common styles (reset, nav, modals, theme, responsive)
- `shared/shared.js` - Common JS: escapeHtml/escapeJsStr, theme, notifications, clipboard (`copyText` / `copyToClipboard`), the action bridge client, favorites, the git summaries shown on cards (`getCICDStatus` / `getSyncStatus`), scan waiting (`waitForProjectScan`, `fetchProjectMeta`), and the directory and tag managers used by all three pages

A page plugs into the shared pieces through optional hooks it defines: `tagManagerItems()` (what the tag manager lists), `onTagsSaved()`, `onFavoritesChanged()`.

Never call `navigator.clipboard` directly: it does not exist on a plain-http LAN address (how a reverse-proxied deployment is browsed), so every copy goes through `copyText()`, which falls back to a selection-based copy.

The Claude and Git pages list their own things (`/claude/projects`, `/git/repos`) and borrow tags, technologies and the git summary from `/projects/cached` via `fetchProjectMeta()`. A project the cache has not reached yet is shown as "Scanning…", never as "no remote" / "no CI".

Each HTML file has only page-specific CSS and JS. All dynamic data is sanitized via `escapeHtml()` / `escapeJsStr()` before `innerHTML` injection.

Pages are served by the backend and call the API at `./api` relative to the page (same-origin, also correct behind a reverse proxy). Opened via `file://` they target `http://localhost:3001/api`, which the server refuses unless `ALLOW_FILE_ORIGIN=1`; a banner says so. Sample data is shown only when the backend is unreachable — an empty result from a reachable backend is shown as empty.

`escapeJsStr()` is for values placed in a quoted JS string inside an inline handler attribute (`onclick="fn('...')"`). It emits `\xNN` escapes for everything special to HTML *or* JS, because the HTML parser decodes entities like `&#39;` before the JS runs. Do not replace it with backslash-escaping.

## API Endpoints

### Projects
- `GET /api/projects` - Full scan. Response includes `discovery: { rootsScanned, projectsFound, skipped: [{path,reason}] }`
- `GET /api/projects?path=<project>` - Re-analyze one project (path-containment validated); returns `{ projects: [one] }` and updates its cache entry
- `GET /api/projects/cached` - Return cache, trigger background scan if stale (also returns `discovery`, `scanning`, `scanTime`). `?refresh=true` forces the background scan (the pages' 🔄 Refresh)
- `GET /api/projects/scan-status` - `{ scanning, scanTime }` with no discovery walk; pages poll this while a scan runs, then re-read `/projects/cached` once
- Each project reports `tags` (auto + user), `userTags` and `autoTags`

### Configuration
- `GET /api/config` - Full scan config (pins, roots, exclude, maxDepth)
- `POST /api/directories` - Add directory (validates path exists)
- `DELETE /api/directories` - Hide a project: adds its normalized path to `exclude` (path-containment validated)
- `POST /api/directories/restore` - Unhide a project: removes its path from `exclude` (path-containment validated)
- `PUT /api/directories` - Replace all directories

### User Data
- `GET /api/favorites` - List favorites
- `POST /api/favorites` - Add favorite `{ projectPath }`
- `DELETE /api/favorites` - Remove favorite `{ projectPath }`
- `GET /api/projects/:path/tags` - Get tags for project
- `POST /api/projects/:path/tags` - Save tags `{ tags: [] }`

### Local Actions (localhost-gated)
- `GET /api/actions/status` - `{ enabled }` — whether the bridge is usable
- `POST /api/actions/:action` - Run an allowlisted action `{ projectPath }`. Actions: `open-folder`, `open-terminal`, `launch-claude`, `launch-claude-yolo`, `activate-venv`. Returns `{ mode: 'launched' }` or `{ mode: 'copy', text }`.

### Other
- `GET /api/health` - Health check
- `GET /api/tags` - All tags across projects
- `DELETE /api/tags/:tagName` - Remove a tag from all projects
- `GET /api/claude/projects` - Projects with CLAUDE.md
- `GET /api/git/repos` - Git repository details. Returns the last scan immediately with an honest `scanning` flag; starts a background rescan unless one finished within 15s (`?refresh=true` forces one)
- `GET /api/git/repos?path=<repo>` - Re-analyze one repository; returns `{ repositories: [one] }`
- Each repository reports `hasUpstream`, `upstreamGone`, `gitHubUrl`, `lastCommit.timestamp` (ISO, for sorting) and `gitError` (set when git itself failed — never render such a repo as clean/up to date). `githubActions.status` is `success` / `failure` / `cancelled` / `pending` / other conclusion. Ahead/behind reflects the last fetch; the tracker never fetches.

## Key Behaviors

- Projects come from **discovery**: each `roots` entry is walked to `maxDepth`; a directory is a project if it contains a marker (`.git`, `package.json`, `pyproject.toml`, `requirements.txt`, `Cargo.toml`, `go.mod`, `CLAUDE.md`) and descent stops there. `directories` entries are explicit pins included regardless. (Pointing a root at a *parent* folder is now the intended usage — the old "each entry must be a single project root" rule no longer applies.)
- Missing/inaccessible roots and pins are reported in the `discovery.skipped` array and surfaced in the UI — never silently dropped.
- Discovery skips `node_modules`/`venv`/`__pycache__`/`dist`/`build`, anything in `exclude`, dot-dirs (except `.claude`), and does not follow symlinks (cycle-safe).
- `isPathWithinScanDirs` validates client-supplied paths (tags/favorites/actions) against pins + roots.
- `exclude` entries are matched by **basename** (relative entries — manual config-noise filters, never surfaced) **or full resolved path** (absolute entries — added by 🚫 Remove). Path-excluded projects are returned by `/api/projects` flagged `hidden:true` with `discovery.hiddenCount`, hidden in the UI by default, revealable via the "Show hidden" toggle (each revealed card has an ↩️ Unhide button). Removing never deletes a pin — it masks via `exclude` so the action is fully reversible.
- **Local action bridge** is off by default. It only executes when ALL hold: `ENABLE_LOCAL_ACTIONS` is set, the server is bound to loopback, and the request comes from a loopback address. Otherwise it 403s with `actionsDisabled` (so it is provably inert on a `0.0.0.0`/remote box like Magus). Commands are built by a fixed per-OS allowlist and spawned with no shell.
- WSL path conversion: Windows paths like `C:\...` become `/mnt/c/...`
- **Request gate**: every request must have a loopback `Host` (or one in `ALLOWED_HOSTS`), and any `Origin` header must be loopback or in `ALLOWED_HOSTS`; otherwise 403. Origin `null` (file:// pages, but also any site's sandboxed iframe) is refused unless `ALLOW_FILE_ORIGIN` is set. A reverse-proxied deployment (Magus) must set `ALLOWED_HOSTS` to the name/IP users browse to.
- Scans analyze `SCAN_CONCURRENCY` (6) projects at a time, with each project's git queries in parallel.
- `/projects/cached` is stale-while-revalidate: it returns the cache at once and rescans in the background when asked (`?refresh=true`), when the cache is older than 2 minutes, or when it is out of step with discovery (compared by path set). It returns only projects that are still configured, and never scans for an empty configuration.
- **Nothing invalidates the project cache.** Saving tags or a favorite patches the cached entry in place (`retagCached` / `patchProjects`), so the change is visible on every page and survives a reload without a rescan. Hiding/unhiding changes only the config: `hidden` is read from the live exclude list on every response (`isHiddenPath` in `app.ts`), never trusted from the cache. A scan that was already running when the user saved a tag re-applies user data when it finishes (`withUserData`).
- **Auto tags vs user tags**: a project's `tags` are its auto-detected tags (re-derived from its files on every scan) plus the user's. Only user tags are stored and editable; the tag manager shows auto tags locked, because removing one could only appear to work.
- A local action whose program cannot be started (no `wt.exe`, no `xdg-open`) returns 500 `launchFailed` and the page copies the command instead; it must never crash the server or answer "launched".
- **Scanned data is hostile**: folder names and git remotes come from whatever is on disk (a downloaded archive, say). Two places they leave the page need care beyond HTML escaping. (1) A GitHub link: `toGitHubWebUrl()` parses the remote and rebuilds `https://github.com/owner/repo`, returning null for anything else, and the shared `openGitHub()` refuses any non-https-GitHub address. Never test a remote with `includes('github.com')` or pass it through. (2) A command the user pastes into a shell: build it only through `shellQuotePath()` (shared.js) / `quotePathForShell()` (action-command.ts), which quote the path literally and return null when no quoting is safe in every shell. Never interpolate a path into `"..."`.
- Discovery stops after `maxVisits` (5000) folders; when that happens it is reported in `discovery.skipped`, not silently truncated.
- Config and user-data writes are atomic (temp file + rename) and a failed save is reported as a 500 with in-memory state rolled back — routes never claim a change that is not on disk.
- Name heuristics (category, production status) match whole word tokens (`nameTokens`), not substrings. `hasVenv` means a real virtualenv directory (`venv`/`.venv`/`env` containing `pyvenv.cfg`), reported as `venvDir`.
- Tag lists are validated server-side (`normalizeTags`): strings only, trimmed, max 50 chars, max 50 per project.
- Favorites and tags persist in `user-data.json`
- Tag rules in `src/config/tag-rules.json` drive project-specific tag detection

## Adding Features

### New detection in ProjectAnalyzer
1. Add to `detectTechnologies()` in `src/services/project-analyzer.ts` for file extensions
2. Add to `detectCategory()` for project types
3. Add to `generateTags()` for auto-tagging, or add a rule to `src/config/tag-rules.json`

### New API endpoint
1. Create a route file in `src/routes/`
2. Register it in `src/app.ts`
3. Add types to `src/types.ts` if needed

### Frontend changes
- Shared styles/logic: edit `shared/shared.css` or `shared/shared.js`
- Page-specific: edit the relevant HTML file's `<style>` or `<script>` block

## Testing

Tests use Jest with ts-jest. Test files are in `server/src/__tests__/`.

- **Unit tests** (`__tests__/services/` + `__tests__/utils.test.ts`): CacheManager, ProjectAnalyzer, ClaudeAnalyzer, GitAnalyzer (incl. a command-injection regression test), UserData, ProjectDiscovery, buildActionCommand, utils (path containment / CORS / loopback)
- **API tests** (`__tests__/routes/` + `cors.test.ts`): health, favorites, tags, directories, path-validation, claude, git, projects, actions (incl. an explicit "inert on a Magus-like 0.0.0.0 host" test), using supertest
- **Cross-cutting suites**: `security.test.ts` (Host/Origin gate, static allowlist, tag validation, `%` in paths, user-data durability, save-failure rollback), `scan-behaviour.test.ts` (`mapLimit`, heuristics, venv detection, `?path=` refresh, git rescan throttling) and `cache-sync.test.ts` (tags / favorites / hide show up in `/projects/cached` at once without a rescan, staleness rules, `scan-status`, a failed launch)
- **Test helpers** (`__tests__/test-helpers.ts`): factories for creating isolated test instances
- **Frontend**: `scripts/frontend-smoke.js` (headless Chrome against a running server; run by CI's `frontend` job). It renders hostile data into the project cards, the Claude cards, the git cards and the tag manager and proves nothing in it executes

Run `npm test` from `server/`.

## Dependencies

Runtime: `express`, `cors`
Dev: `typescript`, `tsx`, `jest`, `ts-jest`, `supertest` + type definitions

No database -- everything is JSON files.
