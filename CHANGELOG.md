# Changelog

All notable changes to the Project Tracker will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Buttons and refreshes: a click-through audit of all three pages
Every control was exercised in a real browser against a scratch set of projects. What did not do what it said:

- **🔄 Refresh did not rescan.** On the Project page it only re-read the cache, so a commit made a minute ago never showed; when the cache was old it started a scan but displayed the old data and stopped. Refresh (and Ctrl+R) now forces a rescan, keeps the current cards on screen, and swaps in the new data by itself when the scan finishes. The same on the Git page, which had a 15-second window where Refresh did nothing.
- **Hiding a project emptied the page** until a full rescan finished (seconds locally, minutes over a network share). Hide/unhide now take effect at once and nothing else moves; adding or clearing pinned projects no longer blanks the list either.
- **Saved tags vanished on reload**, and never appeared on the Git page's cards or in a reopened tag manager, until the next rescan: saving wrote `user-data.json` but not the cache the pages read. The cache is now updated with the save.
- **"Cancel" in the tag manager kept the edits** on the Project page. All three pages now share one tag manager that edits a working copy; closing without saving discards (and says so).
- **Removing an auto-detected tag only appeared to work** — it came back on the next scan. Auto-detected tags are now shown locked 🔒; only your own tags are stored (saving used to copy the auto tags into your tag list).
- **Copy buttons were dead on a plain-http LAN address** (a reverse-proxied deployment): `navigator.clipboard` does not exist there and the call threw before any fallback. All copying now goes through one helper with a working fallback.
- **📋 Copy popped an alert box** saying "Path copied" instead of flashing the button.
- **The Claude page showed "Sync: Local", "CI/CD: N/A" and "Last Commit: Unknown" for every project**, never showed a GitHub button or tag tiles, and its search ignored technology and tags: the Claude scan does not return those fields. They are now filled in from the project scan; until that has reached a project the card says "Scanning…".
- The Claude page threw instead of showing sample data when the backend was unreachable.
- **A favorite was not re-sorted to the top** until something else redrew the list, and a favorite the server failed to save still showed as starred. It now re-sorts at once and rolls back with a message on failure.
- Project search did not match the path, though its placeholder said it did.
- Git Fetch / Pull / Push copied `cd "…" && git …`, which Windows PowerShell rejects; they now copy `git -C "…" fetch`, which works in any shell.
- Per-card 🔄 Refresh gave no sign it had finished (the "Updated!" label was written to a button that had just been replaced); it now confirms with a notification.
- README / CLAUDE.md / settings paths were copied with a `/` glued onto a Windows path.
- A project that is not a git repository was described as "Local repository only (no remote configured)"; "No upstream" hid uncommitted changes.
- Tag tiles counted hidden projects; warning notifications had no colour of their own; a few tooltips described things the buttons do not do.

### Fixed (server)
- **Launching a program that is not installed crashed the server.** With the action bridge on, a missing `wt.exe` / `xdg-open` / `x-terminal-emulator` raised an unhandled error event — after the request had already been answered "launched". It now returns an error and the page copies the command instead.
- `/projects/cached` compared the cache with discovery by count; it now compares the set of paths, drops projects that are no longer configured straight away, and no longer rescans on every request when a project cannot be analyzed or the configuration is empty.
- A tag or favorite saved while a long scan was running could be overwritten by that scan's result.
- A discovery walk cut short by the folder limit is now reported instead of silently showing a partial list.
- `DELETE /api/tags/:name` reports when the tag is still auto-detected rather than claiming it is gone.
- New: `GET /api/projects/scan-status`, `autoTags` on each project.

### Security
- **A git remote could run script in the page.** A folder's `.git/config` can name a remote such as `javascript:...//github.com/x`. It counted as GitHub because it contains "github.com", and the Project and Claude pages handed it to `window.open` unchanged. The server now parses the remote and rebuilds `https://github.com/owner/repo` (anything else is not GitHub, and credentials embedded in an https remote no longer end up in the link). All three pages share one `openGitHub` that refuses anything but an https GitHub address.
- **A folder name could run commands when a copied command was pasted.** Copied commands put the path in double quotes, where a shell still expands `$(...)`, backticks and (cmd) `%VAR%`. Paths are now quoted so the shell takes them literally, on the pages and in the commands the server builds. The quoting also allows for PowerShell, which ends a quoted string at a curly quote and runs on Linux and macOS too. A name that cannot be quoted safely in every shell gets no command, and the page says why.

### Dependencies
- Cleared all 7 Dependabot alerts (cross-spawn ×3, minimatch ×2, glob, esbuild) — all in the dev/test toolchain, none in the running server. `npm audit` reports 0. jest still pins vulnerable glob/minimatch ranges, so the patched versions are forced with npm `overrides`; tsx was bumped for esbuild.
- The patched glob/minimatch need **Node 20+** for development and CI (was 18, long out of support). CI now runs on Node 22.

### Git Tracker accuracy, sorting and filtering
- **A failed GitHub Actions run was shown as passed** on all three pages: any completed run was reported as `success`. The run's conclusion is now used (passed / failed / cancelled / running).
- **A git failure no longer reads as "clean, up to date".** When `git status` fails (timeout, "dubious ownership", damaged repo) the repository carries `gitError` and the card says so.
- "Up to date" is shown only for a branch that tracks a remote branch; otherwise the card says "no upstream", "upstream gone" or "local only". Ahead/behind is labelled as being as of the last fetch (the tracker never fetches).
- "Clean" no longer depends on the ahead count; a tree with only untracked files no longer shows "0 uncommitted".
- Branch count is local branches only (it used to include remote-tracking refs and the `origin/HEAD` pointer).
- Commit subjects containing `|` or quotes are no longer truncated or altered.
- The GitHub button opens the repository (it used to copy a URL, and mangled names containing `.git`).
- Search now really covers what its placeholder says: name, path, branch, commit message, tag, technology.
- **New:** status / remote / tag filters, seven sort orders, clickable count tiles, remembered between visits. Tags are shown on the cards.

### Security
- **Host and Origin checks**: requests are now refused (403) unless the `Host` header is loopback or in `ALLOWED_HOSTS`, and unless any `Origin` header is likewise trusted. Previously an untrusted origin only lost the CORS header — the request still ran — and there was no defence against DNS rebinding.
- **`file://` pages are refused by default.** Their `Origin: null` can be produced by any website through a sandboxed iframe, which let arbitrary sites read the project list and call write endpoints (and the action bridge, when enabled). Opt back in with `ALLOW_FILE_ORIGIN=1`.
- **Inline-handler escaping**: `escapeJsStr()` now escapes for both the HTML and JS parsers. A folder or tag name containing an entity such as `&#39;` could previously break out of an `onclick` string.
- Tag lists are validated server-side (strings only, length and count limits).
- `npm audit fix`: 0 known advisories in runtime dependencies.

### Changed
- **The server now serves the frontend.** Open `http://localhost:3001/` instead of the HTML file. Pages call the API relative to their own URL, so changing `PORT` or running behind a reverse proxy needs no frontend edit.
- **Reverse-proxy deployments must set `ALLOWED_HOSTS`** to the hostname/IP users browse to.
- Directory manager shows the whole scan config (roots, pins, hidden projects, skipped names). "Remove" is now "Hide"/"Unhide", matching what the backend does; "Reset to Defaults" is now "Clear Pinned Projects".
- `hasVenv` means a real virtualenv directory exists (and which one, `venvDir`); a bare `requirements.txt` no longer shows the Venv button.
- Category/status heuristics match whole words: "email" and "main" are no longer AI projects, `product.js` no longer marks a project Production, and "app" alone no longer means Mobile.
- Copy-fallback commands no longer `source venv/bin/activate` unconditionally and use PowerShell-compatible syntax for Windows paths.

### Fixed
- Failed saves were reported as success: config and user-data writes now return a 500 and roll back in-memory state.
- A corrupt `user-data.json` was silently replaced by empty data on the next save; it is now left untouched, reported in the UI, and blocks saving until repaired.
- Data files are written atomically (temp file + rename). `user-data.json` is now gitignored.
- Tag routes failed (500) or mis-addressed projects whose path contains `%` (the path was URL-decoded twice).
- Per-card 🔄 Refresh: the backend ignored `?path=`, so the Projects page ran a full scan and discarded it, and the Git page overwrote the card with a *different* repository. Both endpoints now refresh just the requested item.
- Git page no longer shows results one scan behind; `/api/git/repos` reports `scanning` truthfully and no longer starts a full scan on every poll.
- An empty scan result showed sample projects and polled for four minutes; it now shows an empty state.
- GitHub URLs for repos with `.git` inside the name (e.g. `user.github.io`) were mangled.

### Performance
- Projects are analyzed 6 at a time with per-project git queries in parallel. Full scan of 169 projects on the development machine: 134s → 18s.

### CI
- Replaced the Puppeteer jobs that loaded the page via `setContent` (so `shared/` never loaded) and an accessibility job that could not fail, with a smoke test against the running server (`scripts/frontend-smoke.js`).

## [2.0.0] - 2026-02-19

### Major Release: TypeScript Conversion, Frontend Modularization & Test Suite

A comprehensive tech debt refactoring addressing 8 pain points across the full stack.

### Added
- **TypeScript Backend**: Entire backend converted from JavaScript to TypeScript
  - Strict type checking with shared interfaces in `src/types.ts`
  - Instance-based service classes with constructor-injected dependencies
  - Modular file structure: `src/services/`, `src/routes/`, `src/config/`
  - Development mode with auto-reload (`npm run dev` via tsx)
  - Backward-compatible shim in `server.js` for existing scripts

- **Test Suite**: Comprehensive Jest test suite with 78 tests across 9 suites
  - Unit tests for all 5 service classes (CacheManager, ProjectAnalyzer, ClaudeAnalyzer, GitAnalyzer, UserData)
  - API integration tests for routes using supertest (health, favorites, tags, directories)
  - Test helpers for creating isolated test instances

- **Shared Frontend Assets**: Extracted duplicated CSS/JS into `shared/` directory
  - `shared/shared.css` -- common styles (reset, nav, modals, theme, responsive)
  - `shared/shared.js` -- common JS (escapeHtml, theme toggle, notifications, directory/tag management)
  - Each HTML file reduced from ~2500 lines to page-specific code only

- **Data-Driven Tag Rules**: Tag detection now uses `src/config/tag-rules.json`
  - Editable without code changes -- add patterns to auto-detect project tags
  - Technology-based and status-based tags remain in code (generic logic)

- **XSS Protection**: All `innerHTML` injection sites sanitized with `escapeHtml()` and `escapeJsStr()`

- **CI Backend Job**: GitHub Actions workflow now builds TypeScript and runs Jest tests

### Fixed
- **DELETE /api/tags/:tagName**: Was a no-op stub returning success without deleting; now removes tags from user data and cache
- **XSS Vulnerability**: ~15 unsanitized `innerHTML` injection sites across 3 HTML files now properly escaped

### Changed
- Backend classes converted from static to instance-based (proper dependency injection)
- Route handlers split from monolithic `server.js` into 7 separate route files
- GitHub Actions bumped from actions/checkout@v3 and actions/setup-node@v3 to v4

### Removed
- Dead frontend code: `analyzeProjectFolder()`, `detectTechnologies()`, `detectCategory()`, `detectStatus()`, `generateTags()`, `getHardcodedProjects()` (~150 lines per HTML file)
- Duplicated CSS and JS across HTML files (moved to `shared/`)

### Technical
- Backend entry point: `src/index.ts` wires services and starts server; `src/app.ts` creates Express app (testable)
- `UserData` class extracted from top-level `userData` object and `loadUserData()`/`saveUserData()` functions
- `fileExists()` utility extracted from 3 duplicated implementations
- `CacheManager.removeTag()` method added for proper tag cleanup

### Added (Previous Unreleased)
- **Back to Top Button**: Added back-to-top navigation button in all tracker interfaces
  - Positioned next to theme toggle in navigation bar with consistent styling
  - Smooth scrolling animation with hover effects
  - Available in Project Tracker, Claude Tracker, and Git Tracker HTML files
  - Enhances navigation experience for long project lists

## [1.6.3] - 2025-08-26

### Fixed
- **Sync Status Detection**: Completely overhauled sync status logic to show accurate repository information
  - Fixed backend `GitAnalyzer.getBranchStatus()` to include `isSynced` field and compatibility aliases  
  - Improved frontend `getSyncStatus()` to prioritize specific issues over generic "Unknown" status
  - Added proper handling for "No upstream" branches
  - Projects now show accurate sync information instead of confusing "❓ Unknown" status

### Enhanced  
- **Claude Tracker Feature Parity**: Added missing features to match main Project Tracker
  - **Favorites System**: Complete favorites functionality with star icons and localStorage persistence
  - **Permission Display**: Shows permission count in Claude project info cards
  - **Individual Refresh**: Fixed to properly use Claude API endpoint for accurate project updates
  - **Favorites-First Sorting**: Favorite projects automatically appear at top of lists

### Documentation
- **Version Consistency**: Updated README.md and FUTURE_IMPROVEMENTS.md version references from v1.6.0 to v1.6.2
- **File Size Claims**: Replaced inaccurate "under 50KB" claim with realistic description

## [1.6.2] - 2025-08-24

### HTML Validation & CI/CD Fixes

### Fixed
- **GitHub Actions CI/CD Pipeline**: Resolved HTML validation failures
  - Removed final inline styles from tag management modal
  - Replaced `style` attributes with proper CSS classes (`tag-assignment-help`, `changes-summary`)
  - All HTML files now pass html-validate standards completely
  - GitHub Actions workflows now pass all validation tests

### Technical
- Updated server package version to v1.6.2
- Complete elimination of inline styles across all HTML files
- Enhanced CI/CD reliability with consistent HTML validation

## [1.6.1] - 2025-08-24

### Project Cleanup & Infrastructure Improvements

### Added
- **Comprehensive Ignore File System**: Complete audit and creation of ignore files
  - `.agentignore`: Optimized for AI agents (Claude Code) to ignore large files, dependencies, secrets
  - `serverless/.gitignore`: SAM artifacts, Lambda packages, AWS configurations
  - `serverless/.samignore`: Deployment exclusions for SAM packaging
  - Lambda function `.gitignore` files: Individual dependency management for each function

### Enhanced
- **.gitignore Improvements**: Added AWS/serverless patterns and server runtime files
  - AWS and serverless deployment artifacts (`.aws-sam/`, `samconfig.toml`, etc.)
  - Server runtime files (`projects-cache.json`, `server.log`, `directories.json`)
  - Updated package-lock.json handling for CI/CD compatibility

- **.dockerignore Optimization**: Comprehensive container build exclusions
  - Organized sections for development, documentation, and deployment files
  - Better performance for Docker builds by excluding unnecessary files

### Fixed
- **Runtime File Cleanup**: Removed auto-generated cache files from git tracking
  - Removed `server/projects-cache.json` from version control
  - Cleaned up duplicate Claude settings files with name conflicts
  - Prevented future accidental commits of cache/log files

- **UI Improvements Recovery**: Restored UI enhancements from git history
  - Recovered individual refresh buttons for each project card
  - Restored YOLO mode for Claude projects with --dangerously-skip-permissions
  - Rebuilt comprehensive tooltip system for all buttons and status indicators
  - Maintained enhanced transitions and professional styling

### Security
- **Enhanced Security**: Comprehensive protection against credential exposure
  - AWS credentials and configuration files
  - Environment variables and secrets
  - API keys and certificates

## [1.6.0] - 2025-08-24

### Major Release: Complete Serverless Architecture & CI/CD Fixes

### Added
- **Complete AWS Serverless Architecture**: 90% cost reduction from container deployment
  - 6 specialized Lambda functions for different operations
  - DynamoDB tables with caching and TTL for optimal performance  
  - API Gateway with caching and CORS configuration
  - SAM template for infrastructure as code
  - GitHub Actions CI/CD pipeline for automated deployment
  - Production and development environment support

- **Enhanced Branch Strategy**: Clear separation of deployment targets
  - `main`: Local development version (clean, no AWS dependencies)
  - `develop`: Development and testing branch
  - `aws-deployment`: Complete serverless architecture with live deployment

- **Live Serverless API**: Deployed and operational
  - Health Check: https://vw7uzdw9kc.execute-api.us-east-1.amazonaws.com/dev/api/health
  - Projects: https://vw7uzdw9kc.execute-api.us-east-1.amazonaws.com/dev/api/projects
  - Claude Projects: https://vw7uzdw9kc.execute-api.us-east-1.amazonaws.com/dev/api/claude/projects
  - Full CRUD operations with tag management

### Fixed
- **HTML Validation Issues**: Removed all inline styles to pass validation
  - Replaced inline styles with proper CSS classes (`tag-assignment-help`, `changes-summary`)
  - All HTML files now pass html-validate standards
  - CI/CD pipelines validate HTML structure automatically

- **npm Dependency Management**: Resolved package-lock.json issues
  - Added server/package-lock.json for proper dependency caching
  - Fixed npm audit ENOLOCK errors in GitHub Actions
  - Enabled proper Node.js setup caching in CI/CD

- **API Gateway Path Conflicts**: Fixed CloudFormation deployment issues
  - Changed conflicting path `/api/projects/{projectPath+}/tags` to `/api/project-tags`
  - Updated Lambda functions to handle new path structure
  - Successful CloudFormation stack deployment and rollout

- **GitHub Actions Workflows**: All CI/CD pipelines now functional
  - HTML validation with html-validate
  - Security scanning with npm audit
  - Dependency caching for faster builds
  - Multi-environment deployment support

### Technical Details
- **Cost Optimization**: $2.50-8/month vs $40-75/month for container deployment
- **Performance**: 50-100ms cached responses, 2-5s fresh scans
- **Scalability**: 0-1000+ concurrent Lambda executions with auto-scaling
- **Reliability**: Multi-AZ deployment with DynamoDB persistence

### Infrastructure
- **Lambda Functions**: 6 specialized functions (128MB-1024MB)
  - project-scanner: Full filesystem scanning
  - claude-analyzer: Claude project filtering  
  - config-manager: Directory configuration
  - tag-manager: Tag operations and relationships
  - health-check: System health monitoring
  - git-analyzer: Git repository analysis

- **DynamoDB Tables**: 3 tables with optimal indexing
  - project-tracker-projects-dev: Project data with TTL
  - project-tracker-config-dev: Configuration persistence
  - project-tracker-tags-dev: Tag relationships

## [1.5.3] - 2025-08-20

### Added
- **Industry-Standard Caching**: Fast project loading with persistent cache
  - CacheManager class for centralized cache operations
  - File-based cache persistence (projects-cache.json)
  - Background scanning with immediate cached results
  - Cache invalidation on directory changes
  - `/api/projects/cached` endpoint for instant response

### Fixed
- **Display Bug**: Fixed undefined `displayProjects()` function call
- **Path Handling**: Improved cross-platform path support in WSL
  - Windows path to WSL path conversion (C:\ → /mnt/c/)
  - Tilde expansion for home directory paths
  - Support for both backslash and forward slash formats

### Changed
- **Performance**: Projects now load instantly from cache (<100ms)
- **Background Updates**: Scans run in background while showing cached data

## [1.5.2] - 2025-08-18

### Added
- **GitHub Repository Integration**: Complete GitHub repository detection and access
  - GitHub repository URL detection for all projects with git remotes
  - New "GitHub" button on project cards for GitHub repositories
  - Opens GitHub repositories in new browser window/tab
  - GitHub-themed button styling with hover effects
  - Automatic conversion of git URLs to web URLs
  - Visual notifications when opening GitHub repositories

- **Last Commit Date Display**: Real-time git commit information
  - Replaced Virtual Environment info field with Last Commit date
  - Shows relative time since last commit (e.g., "43 minutes ago", "3 days ago")
  - Displays "❓ Unknown" for projects without git repositories
  - Integrated with existing GitAnalyzer for accurate commit detection
  - Available in both Project Tracker and Claude Tracker interfaces

- **Cross-Platform Directory Path Support**: Universal path compatibility
  - Backend path normalization using Node.js path.resolve() for proper handling
  - Support for Windows backslash (C:\path\to\project) and forward slash paths
  - Support for Linux/macOS absolute paths (/home/user/project)
  - Support for relative paths (../project, ./projects/my-app)
  - Client-side path normalization removes quotes, trailing slashes, converts separators
  - Enhanced UI guidance with cross-platform examples in all tracker interfaces
  - Automatic path resolution eliminates format confusion

- **Favorites System**: Complete favorites functionality with persistent storage
  - Star icon in upper right corner of each project card (☆ empty, ★ filled gold)
  - Click to toggle favorite status with instant visual feedback
  - Favorites automatically sorted to the top of project list
  - Persistent storage using localStorage across browser sessions
  - Hover effects with background highlight and scale animation
  - Smart sorting: favorites first, then alphabetical within each group

- **Unified Stats Bar**: Standardized dynamic stats across all three tracker applications
  - Consistent "Total Projects/Repos + Top 10 Tags" format across Project, Claude, and Git trackers
  - Clickable tag filtering with visual active states
  - Compact flexbox layout with responsive design
  - Real-time tag counting and sorting by frequency

- **Comprehensive Tag Management System**: Complete tag interface with individual project saves
  - Enhanced tag generation with 19 smart tag categories
  - Individual save buttons for incremental tag updates
  - Visual change indicators for projects with unsaved changes
  - Tag Management API endpoints (`GET /api/tags`, `POST /api/projects/:path/tags`, `DELETE /api/tags/:name`)
  - Real-time UI updates and smart tag detection

### Changed
- **Simplified Search Interface**: Removed filter buttons, expanded search bar to full width with enhanced tag searching
- **Enhanced Project Sorting**: Projects now sorted with favorites first, then alphabetically
- **Standardized UI Components**: Consistent button heights, text, and styling across all tracker interfaces
- Enhanced project analysis with improved tag generation algorithm
- Updated `generateTags()` function to accept project name and path parameters for smarter tag assignment

## [1.5.2] - 2025-08-16

### Fixed
- **Dark Mode Improvements**
  - Fixed popup windows (manage directories modal) not following dark/light mode theme switching
  - Added complete dark mode support to Claude Tracker with theme toggle functionality
  - Modal backgrounds and borders now properly use CSS variables for consistent theming

- **Navigation Banner Consistency**
  - Standardized navigation banner dimensions, padding, and positioning across all tracker pages
  - Fixed Claude Tracker banner shape and location to match Project Tracker and Git Tracker
  - Ensured consistent nav-container styling with proper alignment and visual effects
  - All navigation bars now have identical responsive behavior and professional appearance

- **Claude Code Detection Major Bug Fix**
  - Fixed fundamental bug where detection was looking for Python packages instead of npm packages
  - Claude Code CLI is installed via npm (`@anthropic-ai/claude-code`), not pip
  - Removed incorrect Python site-packages detection logic
  - Added proper npm package detection in `node_modules/@anthropic-ai/claude-code`
  - Added detection for Claude executables in `node_modules/.bin/`
  - Added package.json dependency checking for claude-code packages

### Added
- **Enhanced Claude Detection Capabilities**
  - New ability to distinguish between local and system-wide Claude Code installations
  - Added `hasGlobalClaude` field to detect system-wide installations
  - Added `claudeLocation` field showing "none", "local", "global", or "both"
  - Enhanced `detectClaudeInstallations()` method returning detailed installation information
  - Maintains backward compatibility with existing `hasLocalClaude` field
  - Proper detection of global installations via `which claude` command
  - Smart filtering to exclude global paths from local detection

- **GitHub Actions CI/CD Pipeline Implementation**
  - Fixed HTML validation failures by adding missing `type="button"` attributes on all buttons
  - Removed inline styles and replaced with CSS classes for better maintainability
  - Fixed raw ampersand characters by encoding as `&amp;`
  - Removed trailing whitespace using sed for clean HTML structure
  - Added Chrome sandbox arguments (`--no-sandbox`, `--disable-setuid-sandbox`) for CI environment
  - Fixed deprecated Puppeteer `waitForTimeout()` API by replacing with native Promise setTimeout
  - Implemented comprehensive testing suite with 4 job categories:
    - **HTML Validation**: Ensures markup validity and standards compliance
    - **Console Error Detection**: Headless browser testing for JavaScript runtime errors
    - **Functionality Testing**: UI interaction testing (search, filters, refresh)
    - **Accessibility Testing**: axe-core integration for WCAG compliance scanning
    - **Lint Checks**: File structure validation and markdown linting
  - All CI tests now pass successfully with valuable quality assurance coverage

### Planned
- Enhanced project health dashboard  
- Real-time filesystem monitoring
- Mobile app version
- Advanced caching system
- Team collaboration features

## [1.5.0] - 2025-08-09

### Added
- **Git Repository Tracking & Management**
  - New Git Tracker interface (`git-tracker.html`) for comprehensive repository monitoring
  - Complete GitAnalyzer class in backend with detailed git repository analysis
  - `/api/git/repos` endpoint for repository data retrieval
  - Branch tracking: current branch, ahead/behind status, total branch count
  - Working tree analysis: clean/dirty status, uncommitted changes, untracked files
  - Last commit information: hash, message, author, relative timestamps
  - GitHub repository detection and integration
  - GitHub Actions workflow status monitoring via GitHub CLI integration
  - .gitignore presence detection for repository health assessment

- **Multi-Tab Navigation System**
  - Unified navigation bar across all interfaces
  - Three main tabs: Project Tracker, Claude Tracker, Git Tracker  
  - Consistent theme and styling across all interfaces
  - Seamless switching between different project management views

- **Enhanced Repository Operations**
  - Quick-copy git commands (fetch, pull, push) with clipboard integration
  - GitHub URL copying for easy repository access
  - Smart command generation based on repository status
  - Platform-specific folder opening commands
  - Repository status badges with visual indicators (ahead, behind, clean, dirty, etc.)

- **Improved UI/UX & Accessibility**
  - Enhanced dark mode text contrast for better readability
  - Separate CSS variables for light background text (`--text-light-bg`)
  - Improved contrast ratios across all interface elements
  - Better visual hierarchy with status badges and color coding
  - Responsive design improvements for repository cards

### Changed
- **Backend Architecture Enhancement**
  - Enhanced server.js with GitAnalyzer class for comprehensive repository analysis
  - Improved error handling for git operations and missing directories
  - Better timeout management for git commands (10s timeout)
  - GitHub CLI integration for Actions workflow status

- **CSS Variable System Improvements**
  - Added dedicated variables for light background text contrast
  - Improved theme consistency across all three interfaces
  - Better color accessibility in both light and dark modes

### Fixed
- **Text Contrast & Accessibility**
  - Fixed dark mode text being too dark to read in previous version
  - Resolved light background text being too light in dark mode
  - Improved readability of info boxes and card content
  - Better contrast ratios meeting accessibility standards

- **Git Integration Reliability**
  - Proper error handling for repositories without remotes
  - Graceful handling of detached HEAD states
  - Better parsing of git status output for accurate ahead/behind counts
  - Improved detection of GitHub vs. other git hosting services

### Technical
- Added comprehensive GitAnalyzer class with methods for:
  - Branch status analysis with ahead/behind counting
  - Working tree status detection
  - GitHub Actions integration via `gh run list`
  - Multi-platform git command execution
- Enhanced API architecture with new `/api/git/repos` endpoint
- Improved CSS architecture with accessibility-focused variables
- Better error handling and timeout management for external commands

## [1.4.0] - 2025-08-07

### Added
- **Dark Mode Implementation**
  - Complete dark/light theme system with CSS variables
  - Smooth transitions between themes (0.3s ease)
  - Persistent theme preferences using localStorage
  - Eye-friendly dark color palette (deep blues and grays)
  - Dynamic theme toggle button in navigation bar with animated icons
  - Theme-aware notifications and UI components

- **Enhanced Directory Management**
  - Non-disruptive project addition (no automatic refresh interruptions)
  - Batched operations workflow with "Finish & Refresh Projects" button
  - Improved modal footer with clear action buttons
  - Better user feedback and workflow guidance
  - Informational tips for optimal usage patterns

- **UI/UX Improvements**
  - Enhanced navigation bar styling with rounded corners and improved spacing
  - Better visual separation between banner and main content
  - Constrained banner width to match main container
  - Professional modal design with footer actions
  - Improved button styling and hover effects

### Changed
- **Directory Scanning Behavior**: Now scans only individual project directories instead of all subdirectories
- **Project Addition Workflow**: Removed automatic refresh triggers during bulk operations
- **Modal Interface**: Added finish/cancel buttons for better control over refresh timing
- **Theme Integration**: All UI components now use CSS variables for consistent theming
- **Navigation Layout**: Theme toggle positioned with automatic spacing in nav bar

### Fixed
- **Directory Management**: Fixed issue where removing one project would remove entire parent directories
- **Bulk Operations**: Eliminated jarring refresh interruptions during multiple project additions
- **Theme Persistence**: Ensures no white flash when loading dark mode
- **UI Consistency**: All form inputs and components now respect theme settings

### Technical
- Implemented comprehensive CSS variable system for maintainable theming
- Added localStorage integration for cross-session preference persistence  
- Enhanced notification system with theme-aware colors
- Improved JavaScript architecture for theme management
- Added transition animations for smooth theme switching

## [1.3.0] - 2025-08-05

### Added
- **Backend API Service**
  - Node.js Express server for comprehensive filesystem scanning
  - RESTful API endpoints: `/api/projects`, `/api/health`, `/api/config`
  - Automatic project discovery on page load and refresh
  - Configurable scan directories in backend
  - Fallback system for offline backend scenarios
  - CORS support for secure frontend-backend communication

- **Enhanced Project Analysis**
  - Real-time filesystem analysis with recursive directory traversal
  - Intelligent depth limiting to prevent infinite loops
  - Advanced file type detection (15+ programming languages)
  - Smart project categorization based on file patterns
  - Production/Development status detection

- **Developer Experience**
  - Setup script (`setup.sh`) for easy installation
  - Updated documentation with backend setup instructions
  - Comprehensive error handling and user feedback
  - Toast notifications for API status updates

### Changed
- Frontend now uses backend API instead of browser-based File System Access API
- Projects automatically refresh from filesystem on page load
- Improved performance with server-side project analysis
- Enhanced reliability with fallback to cached projects

### Fixed
- Eliminated browser security limitations with File System Access API
- Improved cross-platform compatibility for project scanning
- Better error handling for inaccessible directories

## [1.2.0] - 2025-08-04

### Added
- **Dynamic Project Scanning**
  - New "Scan Folders" button for real-time project discovery
  - Browser-based folder selection using File System Access API
  - Multi-project scanning from parent directories
  - Hybrid system combining hardcoded projects with user-scanned projects

- **Intelligent Auto-Detection**
  - Automatic CLAUDE.md detection and marking
  - Virtual environment detection (venv/, .venv/, requirements.txt)
  - README file detection (README.md, readme.txt, etc.)
  - Technology stack analysis from file extensions
  - Smart project categorization based on structure and naming

- **Advanced Project Analysis**
  - Technology mapping for 15+ languages (Python, JavaScript, TypeScript, Java, C++, Rust, Go, etc.)
  - Framework detection (Node.js, Docker, Python packages)
  - Category classification (Web Application, AI/ML Project, Backend Service, Mobile App)
  - Status detection (Production vs Development based on Docker files, test files)
  - Automatic tag generation for enhanced filtering

- **Enhanced User Interface**
  - Custom favicon with folder and project dots design
  - Visual scanning feedback with button state changes
  - Success notification system with toast messages
  - Updated subtitle encouraging dynamic project discovery

### Improved
- **Enhanced Folder Opening**
  - Fixed folder opening to copy system commands instead of opening browser tabs
  - Better platform detection (Windows explorer, macOS open, Linux xdg-open)
  - Improved user feedback with clipboard integration

- **Project Data Management**
  - Seamless merging of hardcoded and scanned projects
  - Non-destructive scanning that preserves existing projects
  - Real-time project list updates without page refresh

### Technical
- Implemented browser File System Access API integration
- Added comprehensive file analysis engine
- Created intelligent project categorization algorithms
- Enhanced notification system with styled toast messages
- Improved data persistence and project state management

## [1.1.0] - 2025-08-04

### Added
- **CLAUDE.md Detection & Integration**
  - New `hasClaude` field in project data structure
  - Visual indicator on project cards showing CLAUDE.md presence
  - New "Claude" action button that copies `claude --continue` command to clipboard
  - Conditional rendering - Claude button only appears for projects with CLAUDE.md

- **Virtual Environment Management**
  - New `hasVenv` field in project data structure
  - Visual 🐍 indicator showing virtual environment presence
  - New "🐍 Activate" action button that copies venv activation commands to clipboard
  - Platform-specific command generation (Linux/Mac vs Windows)

- **Enhanced Project Cards**
  - Expanded info grid from 2 to 3 columns for better information display
  - Added CLAUDE.md and Virtual Env status indicators
  - New action buttons with distinct color coding and hover effects
  - Smart conditional rendering based on project capabilities

### Improved
- **Enhanced Folder Opening**
  - Improved `openFolder()` function with better platform detection
  - Fallback to copying system-specific commands (`explorer`, `open`, `xdg-open`) 
  - Better error handling and user feedback with visual button states
  - Command copying as backup when direct folder opening fails

- **User Experience**
  - Enhanced button feedback with loading states and confirmation messages
  - Smooth animations for button state changes
  - Graceful handling of projects without hasClaude/hasVenv data (shows "❓ Unknown")
  - Color-coded action buttons for better visual organization

### Technical
- Added proper handling for undefined hasClaude and hasVenv fields
- Improved CSS grid layout for project information display
- Enhanced JavaScript functions with better error handling
- Added clipboard integration for command copying functionality

### Project Data Updates
- Updated key projects with hasClaude and hasVenv status:
  - 2014_CS102 Geometry Engine: Claude ✅, Venv ✅
  - nohCAPTCHA Authentication: Claude ✅, Venv ✅
  - Q Studio Backend: Claude ✅, Venv ✅
  - Fundo-matic: Claude ✅, Venv ✅
  - Data Retrieval System: Claude ❌, Venv ✅
  - Thing Counter: Claude ❌, Venv ✅

## [1.0.0] - 2025-08-04

### Added
- **Initial Release**
- Comprehensive project dashboard with visual cards
- Real-time search functionality across project names, descriptions, and technologies
- Category-based filtering system (All, Production, Development, AI/ML, Web)
- Project statistics dashboard showing totals and activity levels
- Interactive project cards with hover effects and animations
- One-click folder opening functionality
- README file viewing capability
- Copy-to-clipboard for project paths
- Responsive design supporting desktop and mobile devices
- Keyboard shortcuts (Ctrl+R for refresh)
- Modern, clean UI with gradient backgrounds and smooth transitions

### Project Database
- **51+ projects cataloged** across multiple categories:
  - 8 Utility Projects (data retrieval, analysis, automation)
  - 6 Consciousness/AI Research Projects
  - 4 Science Projects (physics, academic research)
  - 3 Experimental Projects (quantum AI, mobile apps)
  - 3 Art Projects (AI haiku, generative art)
  - 2 Gaming Projects (Minecraft AI, game research)
  - Multiple web properties and infrastructure tools

### Technical Features
- Single-file HTML application (no server required)
- Embedded CSS and JavaScript for portability
- Cross-browser compatibility (Chrome, Firefox, Safari, Edge)
- Fast loading with no external dependencies
- Local-only operation (privacy-focused)
- Error handling for file system operations

### Project Categories Supported
- **Production Ready**: 15 projects with live deployments
- **Development**: 25 projects in active development
- **AI/ML Projects**: 18 machine learning and AI projects
- **Quantum Computing**: 8 projects with quantum hardware integration
- **Web Applications**: 12 web projects from simple to complex

### User Experience
- Intuitive search with instant results
- Filter buttons with dynamic statistics updates
- Project cards showing comprehensive information:
  - Project name and description
  - Full file system path
  - Technology stack indicators
  - Status badges (Production/Development/Research)
  - README availability indicators
  - Last modified timestamps
- Smooth animations and transitions
- Accessibility considerations in design

### Documentation
- Comprehensive README with setup instructions
- Future improvements roadmap
- Version tracking with changelog
- Code organization and customization guide

---

## Version History Notes

### Release Naming Convention
- **Major versions (x.0.0)**: Significant feature additions or architectural changes
- **Minor versions (x.y.0)**: New features, enhancements, or substantial improvements
- **Patch versions (x.y.z)**: Bug fixes, minor improvements, or documentation updates

### Contribution Guidelines
All changes should be documented in this changelog following the format:
- **Added** for new features
- **Changed** for changes in existing functionality
- **Deprecated** for soon-to-be removed features
- **Removed** for now removed features
- **Fixed** for any bug fixes
- **Security** for vulnerability fixes

### Future Release Planning
- **v1.1.0**: Enhanced search and filtering capabilities
- **v1.2.0**: Git integration and project health indicators
- **v2.0.0**: Backend API and dynamic project scanning
- **v2.1.0**: Collaboration features and cloud sync
- **v3.0.0**: Mobile app and advanced analytics

---

*Last updated: February 19, 2026*