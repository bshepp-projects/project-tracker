// Shared JavaScript for Project Tracker, Claude Tracker, and Git Tracker

// The pages are normally served by the backend itself (http://localhost:3001/)
// or sit behind a reverse proxy (e.g. magus's nginx /tracker/); either way the
// API is at ./api relative to the page, so requests are same-origin.
// Opened straight from disk (file://) there is no origin to be relative to, so
// fall back to the default dev server. The server refuses file:// pages unless
// it was started with ALLOW_FILE_ORIGIN=1 - see warnIfFileOriginBlocked().
const API_BASE_URL =
    location.protocol === 'file:'
        ? 'http://localhost:3001/api'
        : new URL('api', location.href).href;

// --- XSS Sanitization ---

function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Escapes a value for use inside a quoted JS string literal that itself sits
// inside an HTML attribute (onclick="fn('...')"). The HTML parser runs first:
// it ends the attribute at a raw quote and decodes entities such as &#39;
// back into quotes, so backslash-escaping quotes is not enough. Every
// character that is special to either parser is therefore emitted as a JS
// \xNN / \uNNNN escape, which is inert in HTML and decodes correctly in JS.
function escapeJsStr(str) {
    if (str == null) return '';
    return String(str).replace(/[\\'"`&<>=\u0000-\u001f\u007f\u2028\u2029]/g, (ch) => {
        const code = ch.charCodeAt(0);
        return code < 0x100
            ? '\\x' + code.toString(16).padStart(2, '0')
            : '\\u' + code.toString(16).padStart(4, '0');
    });
}

// --- Notifications ---

function showNotification(message, type = 'info') {
    const notification = document.createElement('div');
    const bgColor = type === 'success' ? 'var(--notification-success)' :
                   type === 'error' ? 'var(--notification-error)' :
                   type === 'warning' ? 'var(--button-warning)' : 'var(--notification-info)';
    notification.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        background: ${bgColor};
        color: white;
        padding: 15px 20px;
        border-radius: 8px;
        z-index: 1100;
        max-width: min(560px, calc(100vw - 40px));
        overflow-wrap: anywhere;
        box-shadow: 0 4px 12px var(--card-hover-shadow);
        font-weight: 500;
    `;
    notification.textContent = message;
    document.body.appendChild(notification);
    setTimeout(() => notification.remove(), 3000);
}

// --- Theme ---

function initializeTheme() {
    const savedTheme = localStorage.getItem('theme') || 'light';
    document.documentElement.setAttribute('data-theme', savedTheme);
    updateThemeIcon(savedTheme);
}

function toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme');
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', newTheme);
    localStorage.setItem('theme', newTheme);
    updateThemeIcon(newTheme);
    showNotification(`Switched to ${newTheme} mode`, 'info');
}

function updateThemeIcon(theme) {
    const themeIcon = document.querySelector('.theme-icon');
    if (themeIcon) {
        themeIcon.textContent = theme === 'dark' ? '☀️' : '🌙';
    }
}

// --- Navigation ---

function scrollToTop() {
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// --- Local Action Bridge ---

// True only when the backend reports the localhost-gated action bridge is
// usable (flag on + loopback). Otherwise actions fall back to clipboard.
let localActionsEnabled = false;

async function probeLocalActions() {
    try {
        const r = await fetch(`${API_BASE_URL}/actions/status`);
        if (r.ok) {
            const d = await r.json();
            localActionsEnabled = !!d.enabled;
        }
    } catch (e) {
        localActionsEnabled = false; // backend down → clipboard fallback
    }
}
document.addEventListener('DOMContentLoaded', probeLocalActions);

// A page opened from disk has Origin "null", which the server rejects by
// default (any website can forge that origin). Say so plainly instead of
// leaving the user with a generic "backend unreachable" and sample data.
async function warnIfFileOriginBlocked() {
    if (location.protocol !== 'file:') return;
    try {
        const r = await fetch(`${API_BASE_URL}/health`);
        if (r.ok) return; // server was started with ALLOW_FILE_ORIGIN=1
    } catch (e) {
        // blocked or not running - either way point at the served URL
    }
    const banner = document.createElement('div');
    banner.style.cssText = 'position:sticky;top:0;z-index:1001;padding:12px 16px;' +
        'background:var(--notification-error);color:white;font-weight:500;text-align:center;';
    banner.append('This page was opened as a file, so it cannot reach the backend. Start the server and open ');
    const link = document.createElement('a');
    link.href = 'http://localhost:3001/';
    link.textContent = 'http://localhost:3001/';
    link.style.color = 'white';
    banner.append(link, ' instead.');
    document.body.prepend(banner);
}
document.addEventListener('DOMContentLoaded', warnIfFileOriginBlocked);

// Copies text and resolves to whether it worked. navigator.clipboard only
// exists on secure origins (https, or http://localhost): a tracker opened by
// LAN address or hostname has none, and calling it there threw before any
// fallback could run - every copy button was silently dead. So try the async
// API when it exists, then the selection-based copy, which works on plain
// http as long as it runs from a click.
async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (e) {
            // permission denied / document not focused - try the fallback
        }
    }
    try {
        const textArea = document.createElement('textarea');
        textArea.value = text;
        textArea.setAttribute('readonly', '');
        textArea.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
        document.body.appendChild(textArea);
        textArea.select();
        const ok = document.execCommand('copy');
        textArea.remove();
        return ok;
    } catch (e) {
        return false;
    }
}

// Copy with feedback that is true either way: a success message only when
// the text really is on the clipboard, otherwise a box to copy it from.
async function copyToClipboard(text, message = 'Copied to clipboard!') {
    if (await copyText(text)) {
        showNotification(message, 'success');
        return true;
    }
    window.prompt('Could not copy automatically - copy it from here:', text);
    return false;
}

// Close any open modal (used by the pages' Escape handlers).
function closeOpenModals() {
    document.querySelectorAll('.modal:not(.modal-hidden)').forEach((modal) => {
        if (modal.id === 'tagModal') {
            toggleTagManager(); // so unsaved tag changes are reported, not silently dropped
        } else {
            modal.classList.add('modal-hidden');
        }
    });
}

// Executes an action via the backend bridge when enabled; otherwise (or on
// any failure) copies the equivalent command. Always honest about which
// actually happened. legacyCommand is null when no command can be built
// safely from this path (see shellQuotePath).
async function runProjectAction(actionName, path, legacyCommand) {
    let failure = null; // why the bridge did not do it, when it was meant to
    if (localActionsEnabled) {
        try {
            const res = await fetch(`${API_BASE_URL}/actions/${actionName}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ projectPath: path })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) {
                if (data.mode === 'copy' && data.text) {
                    await copyToClipboard(data.text, `📋 Copied: ${data.text}`);
                } else {
                    showNotification('▶️ Launched on this machine', 'success');
                }
                return;
            }
            failure = data.error || `HTTP ${res.status}`;
        } catch (e) {
            failure = 'backend unreachable';
        }
    }
    if (legacyCommand === null) {
        showNotification(`⚠️ ${failure ? `Could not launch (${failure}), and no` : 'No'} command copied: ${UNSAFE_PATH_NOTE}`, 'warning');
        return;
    }
    if (!(await copyText(legacyCommand))) {
        window.prompt('Could not copy automatically - copy the command from here:', legacyCommand);
        return;
    }
    if (failure) {
        showNotification(`⚠️ Could not launch (${failure}) — copied the command instead: ${legacyCommand}`, 'warning');
    } else {
        showNotification(`📋 Copied command (local actions off): ${legacyCommand}`, 'info');
    }
}

// --- Copy-fallback commands ---
// Used when the action bridge is off (the default) or fails. Chosen by the
// shape of the project path, not the browser's OS: behind a reverse proxy the
// browser may be on Windows while the projects live on a Linux box.
//
// These are pasted into a terminal by the user, and a project path is
// whatever a folder on disk happens to be called - including one that came
// out of a downloaded archive. Inside double quotes a shell still expands
// $(...), `...` and (cmd) %VAR%, so `cd "<path>" && claude` would run whatever
// such a name spelled. Every builder below therefore quotes the path so it is
// taken literally (shellQuotePath) and returns null when that cannot be done.

function isWindowsPath(path) {
    return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

const UNSAFE_PATH_NOTE = 'this folder\'s name contains characters (such as $, `, % or quotes) ' +
    'that are not safe to paste into a shell — use 📋 Copy and open it by hand';

// Quotes a path so a shell takes it literally; null when no quoting is safe
// in every shell the command might be pasted into. The server applies the
// same rules to the commands it builds (quotePathForShell in action-command.ts).
function shellQuotePath(path) {
    const p = String(path);
    // Control characters and line separators: a pasted line break runs whatever precedes it.
    if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(p)) return null;
    if (isWindowsPath(p)) {
        // Double quotes are understood by PowerShell, cmd and Git Bash alike.
        // Inside them $ and ` expand (PowerShell, bash), % and ! can in cmd,
        // PowerShell also ends the string at a curly double quote, and a
        // trailing \ swallows the closing quote.
        return /[$`"%!\u201c\u201d\u201e]|\\$/.test(p) ? null : `"${p}"`;
    }
    // Single quotes are literal in sh, bash, zsh and fish - bar a quote itself.
    // PowerShell, which also runs on Linux and macOS, ends a single-quoted
    // string at a curly quote as well, and fish reads a final backslash as
    // escaping the closing quote. None of those may sit inside single quotes.
    if (!/['\u2018\u2019\u201a\u201b]|\\$/.test(p)) return `'${p}'`;
    // Otherwise double quotes, if nothing in the name expands or ends them there.
    return /[$`"\\!\u201c\u201d\u201e]/.test(p) ? null : `"${p}"`;
}

function claudeFallbackCommand(path, yolo) {
    const quoted = shellQuotePath(path);
    if (quoted === null) return null;
    const cmd = 'claude' + (yolo ? ' --dangerously-skip-permissions' : '');
    // ';' rather than '&&' on Windows: Windows Terminal defaults to Windows
    // PowerShell, which does not understand '&&'.
    return isWindowsPath(path) ? `cd ${quoted}; ${cmd}` : `cd ${quoted} && ${cmd}`;
}

// `git -C <dir>` runs the same in PowerShell, cmd and POSIX shells, which
// "cd ... && git ..." does not (Windows PowerShell rejects '&&').
// `subcommand` is always a literal from this code, never data.
function gitCommand(path, subcommand) {
    const quoted = shellQuotePath(path);
    return quoted === null ? null : `git -C ${quoted} ${subcommand}`;
}

// A file inside a project, using the separator the project path itself uses.
function joinProjectPath(path, ...parts) {
    const sep = isWindowsPath(path) ? '\\' : '/';
    return [path.replace(/[\\/]+$/, ''), ...parts].join(sep);
}

// Copies a project path and shows it worked on the button that was clicked.
async function copyPath(path, button) {
    const ok = await copyToClipboard(path, '📋 Path copied');
    if (!ok || !button || !button.isConnected) return;
    const originalText = button.textContent;
    button.textContent = '✅ Copied!';
    setTimeout(() => { button.textContent = originalText; }, 2000);
}

// Copies a command built by the helpers above, or says why there is none.
function copyShellCommand(command, message) {
    if (command === null) {
        showNotification(`⚠️ No command copied: ${UNSAFE_PATH_NOTE}`, 'warning');
        return Promise.resolve(false);
    }
    return copyToClipboard(command, message);
}

const VENV_DIR_NAMES = ['venv', '.venv', 'env'];

function venvFallbackCommand(path, venvDir) {
    // Only a directory name the server is known to report goes into a command.
    const dir = VENV_DIR_NAMES.includes(venvDir) ? venvDir : 'venv';
    if (isWindowsPath(path)) {
        const script = joinProjectPath(path.replace(/\//g, '\\'), dir, 'Scripts', 'activate');
        // A bare path runs in both cmd and PowerShell. One that needs quoting
        // (a space, say) has to use PowerShell's call operator.
        if (/^[\w.:\\-]+$/.test(script)) return script;
        const quoted = shellQuotePath(script);
        return quoted === null ? null : `& ${quoted}`;
    }
    const quoted = shellQuotePath(joinProjectPath(path, dir, 'bin', 'activate'));
    return quoted === null ? null : `source ${quoted}`;
}

// --- Folder Actions ---

function openFolder(path) {
    let opener;
    let target = path;
    if (isWindowsPath(path)) {
        opener = 'explorer';
        target = path.replace(/\//g, '\\');
    } else {
        opener = navigator.platform.indexOf('Mac') > -1 ? 'open' : 'xdg-open';
    }
    const quoted = shellQuotePath(target);
    runProjectAction('open-folder', path, quoted === null ? null : `${opener} ${quoted}`);
}

// The server only ever builds this address from a parsed github.com remote,
// but a remote URL starts life in a scanned folder's .git/config - so never
// hand window.open anything that is not a plain https GitHub address
// ("javascript:..." there would run in this page).
function openGitHub(url) {
    if (typeof url !== 'string' || !/^https:\/\/github\.com\/[^\s]+$/.test(url)) {
        showNotification('⚠️ No GitHub web address for this repository', 'warning');
        return;
    }
    window.open(url, '_blank', 'noopener');
}

// --- Path Normalization ---

function normalizePath(inputPath) {
    let p = inputPath.trim();
    if (p.includes('\\')) {
        p = p.replace(/\\/g, '/');
    }
    p = p.replace(/\/+$/, '');
    if ((p.startsWith('"') && p.endsWith('"')) ||
        (p.startsWith("'") && p.endsWith("'"))) {
        p = p.slice(1, -1);
    }
    return p;
}

// --- Directory Management ---

var currentDirectoriesData = [];
// Full scan config as reported by GET /api/config.
var scanConfigData = { pins: [], roots: [], exclude: [], maxDepth: 3 };

function toggleDirectoryManager() {
    const modal = document.getElementById('directoryModal');
    if (modal.classList.contains('modal-hidden')) {
        modal.classList.remove('modal-hidden');
        loadDirectoryConfig();
    } else {
        modal.classList.add('modal-hidden');
    }
}

async function loadDirectoryConfig() {
    try {
        const response = await fetch(`${API_BASE_URL}/config`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        scanConfigData = {
            pins: data.scanDirectories || [],
            roots: data.roots || [],
            exclude: data.exclude || [],
            maxDepth: data.maxDepth,
        };
        currentDirectoriesData = scanConfigData.pins;
        renderDirectoryList();
    } catch (error) {
        console.error('Failed to load directory config:', error);
        showNotification('Failed to load directory configuration', 'error');
    }
}

// Loose path identity for matching a pin against an exclude entry: the server
// stores excludes resolved (native separators), pins as they were entered.
function pathKey(p) {
    const k = String(p).replace(/\\/g, '/').replace(/\/+$/, '');
    return /^[A-Za-z]:/.test(k) ? k.toLowerCase() : k;
}

function isAbsolutePathEntry(p) {
    return isWindowsPath(p) || p.startsWith('/');
}

// The modal shows the whole scan config, not just pins: roots are where most
// projects come from, and "removing" a project hides it (reversibly) rather
// than deleting anything - so hidden entries are listed with a way back.
function renderDirectoryList() {
    const container = document.getElementById('currentDirectories');
    const { pins, roots, exclude } = scanConfigData;
    const hiddenKeys = new Set(exclude.filter(isAbsolutePathEntry).map(pathKey));
    const pinKeys = new Set(pins.map(pathKey));
    const hiddenOnly = exclude.filter((e) => isAbsolutePathEntry(e) && !pinKeys.has(pathKey(e)));
    const nameFilters = exclude.filter((e) => !isAbsolutePathEntry(e));

    const heading = (text, note) => `
        <div style="margin: 14px 0 6px; font-weight: 600; color: var(--text-primary);">${text}
            ${note ? `<span style="font-weight: 400; font-size: 12px; color: var(--text-secondary);"> — ${note}</span>` : ''}
        </div>`;
    const empty = (text) =>
        `<div class="directory-item"><div class="directory-path" style="color: var(--text-secondary);">${text}</div></div>`;
    const row = (path, button, dim) => `
        <div class="directory-item">
            <div class="directory-path"${dim ? ' style="opacity: 0.6;"' : ''}>${escapeHtml(path)}</div>
            ${button || ''}
        </div>`;
    const hideBtn = (p) =>
        `<button type="button" class="remove-directory-btn" onclick="hideDirectoryEntry('${escapeJsStr(p)}')" title="Hide this project (reversible)">🙈 Hide</button>`;
    const unhideBtn = (p) =>
        `<button type="button" class="remove-directory-btn" onclick="unhideDirectoryEntry('${escapeJsStr(p)}')" title="Show this project again">↩️ Unhide</button>`;

    let html = heading('Auto-scanned roots', `searched ${scanConfigData.maxDepth ?? 3} levels deep; edit <code>server/directories.json</code> to change`);
    html += roots.length ? roots.map((r) => row(r)).join('') : empty('No roots configured');

    html += heading('Pinned projects', 'added individually below');
    html += pins.length
        ? pins.map((p) => hiddenKeys.has(pathKey(p)) ? row(p, unhideBtn(p), true) : row(p, hideBtn(p))).join('')
        : empty('No pinned projects');

    if (hiddenOnly.length) {
        html += heading('Hidden projects', 'found by a root scan, hidden by you');
        html += hiddenOnly.map((p) => row(p, unhideBtn(p), true)).join('');
    }
    if (nameFilters.length) {
        html += heading('Skipped folder names', 'from <code>exclude</code> in directories.json');
        html += row(nameFilters.join(', '));
    }
    container.innerHTML = html;
}

async function addDirectory() {
    const input = document.getElementById('newDirectoryPath');
    const directory = normalizePath(input.value);
    if (!directory) {
        showNotification('Please enter a directory path', 'error');
        return;
    }
    try {
        const response = await fetch(`${API_BASE_URL}/directories`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ directory }),
        });
        const data = await response.json();
        if (data.success) {
            showNotification(`Added project: ${directory}`, 'success');
            input.value = '';
            loadDirectoryConfig();
        } else {
            showNotification(data.error, 'error');
        }
    } catch (error) {
        console.error('Error adding directory:', error);
        showNotification('Failed to add directory', 'error');
    }
}

async function postDirectoryChange(method, url, body, okMessage) {
    try {
        const response = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.success) {
            showNotification(okMessage, 'success');
            await loadDirectoryConfig();
            return true;
        }
        showNotification(data.error || `Request failed (HTTP ${response.status})`, 'error');
    } catch (error) {
        console.error('Directory change failed:', error);
        showNotification('Could not reach the backend', 'error');
    }
    return false;
}

// Hiding never deletes a pin or touches the folder: the path goes on the
// exclude list and can be brought back with Unhide.
function hideDirectoryEntry(directory) {
    return postDirectoryChange('DELETE', `${API_BASE_URL}/directories`, { directory }, `🙈 Hidden: ${directory}`);
}

function unhideDirectoryEntry(directory) {
    return postDirectoryChange('POST', `${API_BASE_URL}/directories/restore`, { directory }, `↩️ Restored: ${directory}`);
}

// Kept under its old name for the pages' existing buttons. There are no
// built-in defaults to reset to - this clears the pinned list, nothing else.
function resetToDefaults() {
    const count = scanConfigData.pins.length;
    if (count === 0) {
        showNotification('There are no pinned projects to clear', 'info');
        return;
    }
    if (!confirm(`Remove all ${count} pinned project${count === 1 ? '' : 's'} from the list?\n\nAuto-scanned roots and hidden projects are not affected, and no folders are deleted. This cannot be undone from here.`)) return;
    return postDirectoryChange('PUT', `${API_BASE_URL}/directories`, { directories: [] }, `Cleared ${count} pinned project${count === 1 ? '' : 's'}`);
}

// --- Favorites ---
// The server's list is the truth; localStorage only says what to show until
// it answers. A page may define onFavoritesChanged() to redraw itself.

const FAVORITES_KEY = 'projectFavorites';
let favorites = [];
try {
    favorites = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]') || [];
} catch (e) {
    favorites = [];
}

function storeFavorites(list) {
    favorites = list;
    try {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
    } catch (e) {
        // storage unavailable - favorites still work for this visit
    }
}

async function loadFavoritesFromServer() {
    try {
        const response = await fetch(`${API_BASE_URL}/favorites`);
        if (response.ok) {
            const data = await response.json();
            if (data.success && Array.isArray(data.favorites)) storeFavorites(data.favorites);
        }
    } catch (error) {
        console.log('Using locally remembered favorites (server unavailable)');
    }
}

function isFavorite(projectPath) {
    return favorites.includes(projectPath);
}

// Shows the change at once, then confirms it with the server. If the server
// does not save it the star is put back and the failure is reported, so the
// page never shows a favorite that would be gone after a reload.
async function toggleFavorite(projectPath) {
    const adding = !favorites.includes(projectPath);
    const apply = (add) => {
        storeFavorites(add
            ? [...favorites.filter((p) => p !== projectPath), projectPath]
            : favorites.filter((p) => p !== projectPath));
        if (typeof onFavoritesChanged === 'function') onFavoritesChanged();
    };
    apply(adding);
    try {
        const response = await fetch(`${API_BASE_URL}/favorites`, {
            method: adding ? 'POST' : 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectPath })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
        if (Array.isArray(data.favorites)) storeFavorites(data.favorites);
    } catch (error) {
        apply(!adding);
        showNotification(`❌ Could not ${adding ? 'add' : 'remove'} the favorite: ${error.message}`, 'error');
    }
}

// --- Git summaries on project cards (Project and Claude pages) ---

function getCICDStatus(project) {
    if (!project.githubActions) {
        return { text: '➖ N/A', tooltip: 'No GitHub Actions run found (not a GitHub repository, no workflows, or the gh CLI is unavailable)' };
    }

    const actions = project.githubActions;
    const name = actions.workflowName || 'GitHub Actions';

    if (actions.status === 'pending' || actions.status === 'in_progress' || actions.status === 'queued') {
        return { text: '🔄 Running', tooltip: `"${name}" is currently running` };
    }
    if (actions.status === 'success') {
        return { text: '✅ Passing', tooltip: `Latest "${name}" run succeeded (${actions.lastRun})` };
    }
    if (actions.status === 'failure') {
        return { text: '❌ Failing', tooltip: `Latest "${name}" run failed (${actions.lastRun})` };
    }
    if (actions.status === 'cancelled') {
        return { text: '⚠️ Cancelled', tooltip: `Latest "${name}" run was cancelled (${actions.lastRun})` };
    }
    return { text: '❓ Unknown', tooltip: `Latest "${name}" run ended as "${actions.status || 'unknown'}"` };
}

// Ahead/behind is as of the repository's last fetch - the tracker never fetches.
function getSyncStatus(project) {
    const sync = project.localVsRemote;
    if (!sync) {
        return { text: '➖ Not a repo', tooltip: 'Not a git repository' };
    }

    const dirty = sync.hasUncommittedChanges;
    const dirtyNote = dirty ? '; uncommitted local changes' : '';

    if (sync.description === 'Git command failed') {
        return { text: '⚠️ git failed', tooltip: 'git could not read this repository - see the Git Tracker page for the reason' };
    }
    if (sync.description === 'No upstream') {
        return {
            text: dirty ? '🔗 No upstream 📝' : '🔗 No upstream',
            tooltip: `The current branch does not track a remote branch${dirtyNote}`
        };
    }
    if (sync.description === 'Upstream branch is gone') {
        return {
            text: dirty ? '⚠️ Upstream gone 📝' : '⚠️ Upstream gone',
            tooltip: `The remote branch this branch tracked no longer exists${dirtyNote}`
        };
    }

    const parts = [];
    const tooltipParts = [];
    if (sync.aheadCount > 0) {
        parts.push(`↑${sync.aheadCount}`);
        tooltipParts.push(`${sync.aheadCount} unpushed commit${sync.aheadCount === 1 ? '' : 's'}`);
    }
    if (sync.behindCount > 0) {
        parts.push(`↓${sync.behindCount}`);
        tooltipParts.push(`${sync.behindCount} commit${sync.behindCount === 1 ? '' : 's'} behind the remote`);
    }
    if (dirty) {
        parts.push('📝');
        tooltipParts.push('uncommitted local changes');
    }
    if (parts.length > 0) {
        return { text: `⚠️ ${parts.join(' ')}`, tooltip: `${tooltipParts.join(', ')} (as of the last fetch)` };
    }
    if (sync.isSynced) {
        return { text: '✅ Synced', tooltip: 'Clean, and level with the remote as of the last fetch' };
    }
    return { text: '❓ Unknown', tooltip: `Unable to determine sync status: ${sync.description || 'Unknown'}` };
}

// "3 min ago" for a scan timestamp; '' when there is none.
function timeAgo(isoString) {
    const then = Date.parse(isoString);
    if (!isoString || isNaN(then)) return '';
    const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (seconds < 10) return 'just now';
    if (seconds < 60) return `${seconds} sec ago`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    return `${Math.round(hours / 24)} days ago`;
}

// --- Project scan (shared by all three pages) ---
// /projects/cached answers at once with the last scan and says whether a new
// one is running. While one is, pages wait on the cheap scan-status endpoint
// (re-reading the project list every few seconds re-walks every root) and
// load the list once more when it finishes.

const PROJECT_SCAN_POLL_MS = 2000;
const PROJECT_SCAN_WAIT_LIMIT_MS = 20 * 60 * 1000;
let projectScanPollTimer = null;

function cancelProjectScanWait() {
    clearTimeout(projectScanPollTimer);
}

// Calls onDone(stillScanning) when the scan has finished - or, with
// stillScanning true, once it has run past the wait limit.
function waitForProjectScan(onDone, startedAt = Date.now()) {
    clearTimeout(projectScanPollTimer);
    projectScanPollTimer = setTimeout(async () => {
        let scanning = false;
        try {
            const res = await fetch(`${API_BASE_URL}/projects/scan-status`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            scanning = (await res.json()).scanning === true;
        } catch (error) {
            // Backend went away mid-scan; whatever onDone loads will report it.
        }
        if (scanning && Date.now() - startedAt < PROJECT_SCAN_WAIT_LIMIT_MS) {
            waitForProjectScan(onDone, startedAt);
        } else {
            onDone(scanning);
        }
    }, PROJECT_SCAN_POLL_MS);
}

// The Claude and Git pages list their own things (CLAUDE.md projects, git
// repositories) and borrow the rest - tags, technologies, git summary - from
// the projects cache. Resolves to Map(path -> project). If a scan is running
// and onUpdate is given, onUpdate(map) is called again when it finishes.
async function fetchProjectMeta({ force = false, onUpdate } = {}) {
    cancelProjectScanWait();
    const res = await fetch(`${API_BASE_URL}/projects/cached${force ? '?refresh=true' : ''}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data.success || !Array.isArray(data.projects)) {
        throw new Error(data.error || 'Unexpected response from the backend');
    }
    if (data.scanning && typeof onUpdate === 'function') {
        waitForProjectScan(async () => {
            try {
                onUpdate(await fetchProjectMeta());
            } catch (error) {
                console.warn('Could not reload project details:', error.message);
            }
        });
    }
    return new Map(data.projects.map((p) => [p.path, p]));
}

// --- Tag Management ---
// One tag manager for all three pages, backed by the tags API. A page provides
// tagManagerItems(): [{path, name}] for the assignment list and may define
// onTagsSaved() to redraw itself.
//
// A project's tags are its auto-detected tags plus the ones the user gave it.
// Auto-detected tags are re-derived from the project's files on every scan, so
// removing one could only ever appear to work; they are shown locked instead.
// Only the user's tags are edited and saved. Edits are made on a working copy:
// closing the dialog without saving discards them.

const sharedTagManager = {
    allTags: new Set(),         // vocabulary: every tag on any project, plus ones added here
    autoEverywhere: new Set(),  // tags that are auto-detected on at least one project
    userTagsByPath: new Map(),  // working copy of each listed project's user tags
    savedTagsByPath: new Map(), // what is saved, to tell real changes from toggling back
    autoTagsByPath: new Map(),  // each listed project's auto-detected tags (read-only)
    names: new Map(),
    dirty: new Set(),           // paths with unsaved changes
    pending: 0,                 // listed projects the scan has not reached yet
};

function toggleTagManager() {
    const modal = document.getElementById('tagModal');
    if (modal.classList.contains('modal-hidden')) {
        modal.classList.remove('modal-hidden');
        loadTagManager();
        return;
    }
    modal.classList.add('modal-hidden');
    const unsaved = sharedTagManager.dirty.size;
    if (unsaved > 0) {
        sharedTagManager.dirty = new Set();
        showNotification(`Discarded unsaved tag changes for ${unsaved} project${unsaved === 1 ? '' : 's'}`, 'info');
    }
}

async function loadTagManager() {
    const state = sharedTagManager;
    state.allTags = new Set();
    state.autoEverywhere = new Set();
    state.userTagsByPath = new Map();
    state.savedTagsByPath = new Map();
    state.autoTagsByPath = new Map();
    state.names = new Map();
    state.dirty = new Set();
    state.pending = 0;

    const assignment = document.getElementById('projectTagAssignment');
    document.getElementById('currentTags').innerHTML = '';
    assignment.textContent = 'Loading tags…';
    updateChangesSummary();

    // The projects cache holds every project's tags - one request instead of
    // one per project - and the server keeps it current when tags are saved.
    const cached = new Map();
    try {
        const res = await fetch(`${API_BASE_URL}/projects/cached`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        (data.projects || []).forEach((p) => {
            cached.set(p.path, p);
            (p.tags || []).forEach((t) => state.allTags.add(t));
            (p.autoTags || []).forEach((t) => state.autoEverywhere.add(t));
        });
    } catch (e) {
        assignment.textContent = 'Tags could not be loaded.';
        showNotification(`⚠️ Could not load tags from the backend (${e.message})`, 'warning');
        return;
    }

    const items = typeof tagManagerItems === 'function' ? tagManagerItems() : [];
    items.forEach(({ path, name }) => {
        const project = cached.get(path);
        // Not in the projects cache yet (its first scan is still running): the
        // tags it already has are unknown here, so editing could wipe them.
        if (!project) {
            state.pending++;
            return;
        }
        const auto = Array.isArray(project.autoTags) ? project.autoTags : [];
        const user = (Array.isArray(project.userTags) ? project.userTags : []).filter((t) => !auto.includes(t));
        state.autoTagsByPath.set(path, auto);
        state.userTagsByPath.set(path, user);
        state.savedTagsByPath.set(path, [...user]);
        state.names.set(path, name);
    });

    renderCurrentTags();
    renderProjectTagAssignment();
}

// How many listed projects carry `tag` as one of the user's own tags.
function userTagCount(tag) {
    let count = 0;
    sharedTagManager.userTagsByPath.forEach((tags) => { if (tags.includes(tag)) count++; });
    return count;
}

function setWorkingTags(path, tags) {
    const state = sharedTagManager;
    state.userTagsByPath.set(path, tags);
    const saved = state.savedTagsByPath.get(path) || [];
    const same = saved.length === tags.length && saved.every((t) => tags.includes(t));
    if (same) state.dirty.delete(path); else state.dirty.add(path);
}

function renderCurrentTags() {
    const state = sharedTagManager;
    const container = document.getElementById('currentTags');
    container.innerHTML = Array.from(state.allTags).sort().map((tag) => {
        const locked = state.autoEverywhere.has(tag) && userTagCount(tag) === 0;
        const control = locked
            ? `<span title="Auto-detected from project files — it would come straight back on the next scan, so it cannot be removed" style="margin-left: 6px; cursor: help;">🔒</span>`
            : `<button type="button" class="tag-remove" onclick="removeTag('${escapeJsStr(tag)}')" title="Remove this tag from the listed projects">&times;</button>`;
        return `
        <div class="tag-item">
            <span>${escapeHtml(tag)}</span>
            ${control}
        </div>`;
    }).join('');
}

function renderProjectTagAssignment() {
    const state = sharedTagManager;
    const container = document.getElementById('projectTagAssignment');
    const vocabulary = Array.from(state.allTags).sort();
    const notice = (text) =>
        `<div style="margin-bottom: 15px; color: var(--text-secondary); font-size: 14px;">${text}</div>`;

    let html = '';
    if (state.pending > 0) {
        html += notice(`⏳ ${state.pending} listed project${state.pending === 1 ? ' is' : 's are'} still being scanned and can be tagged once the scan finishes.`);
    }
    if (state.userTagsByPath.size === 0 && state.pending === 0) {
        html += notice('No projects in the current view to tag.');
    }
    html += Array.from(state.userTagsByPath.entries()).map(([path, userTags]) => {
        const auto = state.autoTagsByPath.get(path) || [];
        const ePath = escapeJsStr(path);
        const isDirty = state.dirty.has(path);
        const chips = vocabulary.map((tag) => {
            if (auto.includes(tag)) {
                return `<span class="predefined-tag selected"
                    onclick="explainAutoTag('${escapeJsStr(tag)}')"
                    title="Auto-detected from this project's files — cannot be removed"
                    style="margin: 2px; background: var(--button-primary); color: white; opacity: 0.6; cursor: help;">🔒 ${escapeHtml(tag)}</span>`;
            }
            const on = userTags.includes(tag);
            return `<span class="predefined-tag ${on ? 'selected' : ''}"
                onclick="toggleProjectTag('${ePath}', '${escapeJsStr(tag)}')"
                style="margin: 2px; ${on ? 'background: var(--button-primary); color: white;' : ''}">${escapeHtml(tag)}</span>`;
        }).join('');
        return `
            <div style="margin-bottom: 15px; padding: 15px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--card-bg);">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
                    <div style="font-weight: 600; color: var(--text-primary);">${escapeHtml(state.names.get(path) || path)}</div>
                    <button type="button" class="tag-add-btn" onclick="saveIndividualProject('${ePath}')"
                        style="padding: 6px 12px; font-size: 12px; ${isDirty ? '' : 'opacity: 0.5; cursor: not-allowed;'}" ${isDirty ? '' : 'disabled'}
                        title="${isDirty ? 'Save changes for this project' : 'No changes to save'}">💾 Save</button>
                </div>
                <div style="font-size: 12px; color: var(--text-secondary); margin-bottom: 10px;">
                    ${escapeHtml(path)}${isDirty ? '<span style="color: var(--button-warning); font-weight: 500;"> • Unsaved changes</span>' : ''}
                </div>
                <div style="line-height: 1.6;">${chips}</div>
            </div>
        `;
    }).join('');
    container.innerHTML = html;
    updateChangesSummary();
}

function updateChangesSummary() {
    const summary = document.getElementById('changesSummary');
    const count = sharedTagManager.dirty.size;
    if (count === 0) {
        summary.textContent = 'No unsaved changes';
        summary.style.color = 'var(--text-secondary)';
    } else {
        summary.textContent = `${count} project${count === 1 ? '' : 's'} with unsaved changes`;
        summary.style.color = 'var(--button-warning)';
    }
}

function explainAutoTag(tagName) {
    showNotification(`🔒 "${tagName}" is auto-detected from this project's files, so it cannot be removed here`, 'info');
}

function addTagToVocabulary(tagName) {
    if (sharedTagManager.allTags.has(tagName)) {
        showNotification('Tag already exists', 'error');
        return false;
    }
    sharedTagManager.allTags.add(tagName);
    renderCurrentTags();
    renderProjectTagAssignment();
    showNotification(`Added tag "${tagName}" — click it on a project below to assign it`, 'success');
    return true;
}

function addNewTag() {
    const input = document.getElementById('newTagInput');
    const tagName = input.value.trim().toLowerCase();
    if (!tagName) { showNotification('Please enter a tag name', 'error'); return; }
    if (tagName.length > 20) { showNotification('Tag name too long (max 20 characters)', 'error'); return; }
    if (addTagToVocabulary(tagName)) input.value = '';
}

function addPredefinedTag(tagName) {
    addTagToVocabulary(tagName);
}

function removeTag(tagName) {
    const state = sharedTagManager;
    const count = userTagCount(tagName);
    const stays = state.autoEverywhere.has(tagName);
    if (count > 0 && !confirm(
        `Remove tag "${tagName}" from ${count} listed project${count === 1 ? '' : 's'}?` +
        (stays ? '\n\nIt stays on projects where it is auto-detected.' : '') +
        '\n\nNothing is saved until you click Save.'
    )) return;
    state.userTagsByPath.forEach((tags, path) => {
        if (tags.includes(tagName)) setWorkingTags(path, tags.filter((t) => t !== tagName));
    });
    if (!stays) state.allTags.delete(tagName);
    renderCurrentTags();
    renderProjectTagAssignment();
}

function toggleProjectTag(path, tagName) {
    const state = sharedTagManager;
    const tags = state.userTagsByPath.get(path);
    if (!tags) return;
    if ((state.autoTagsByPath.get(path) || []).includes(tagName)) {
        explainAutoTag(tagName);
        return;
    }
    setWorkingTags(path, tags.includes(tagName) ? tags.filter((t) => t !== tagName) : [...tags, tagName]);
    renderCurrentTags();
    renderProjectTagAssignment();
}

async function saveProjectTags(path) {
    const tags = sharedTagManager.userTagsByPath.get(path) || [];
    const res = await fetch(`${API_BASE_URL}/projects/${encodeURIComponent(path)}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
    sharedTagManager.savedTagsByPath.set(path, [...tags]);
    sharedTagManager.dirty.delete(path);
}

async function saveIndividualProject(path) {
    const name = sharedTagManager.names.get(path) || path;
    try {
        await saveProjectTags(path);
        renderProjectTagAssignment();
        showNotification(`✅ Saved tags for ${name}`, 'success');
        if (typeof onTagsSaved === 'function') onTagsSaved();
    } catch (error) {
        showNotification(`❌ Failed to save tags for ${name}: ${error.message}`, 'error');
    }
}

async function saveTagChanges() {
    const paths = Array.from(sharedTagManager.dirty);
    if (paths.length === 0) { showNotification('No changes to save', 'info'); return; }
    const results = await Promise.allSettled(paths.map(saveProjectTags));
    const failed = results.filter((r) => r.status === 'rejected');
    const saved = paths.length - failed.length;
    if (saved > 0 && typeof onTagsSaved === 'function') onTagsSaved();
    if (failed.length > 0) {
        // Leave the dialog open with the failed projects still marked unsaved.
        renderProjectTagAssignment();
        showNotification(
            `❌ ${failed.length} of ${paths.length} project${paths.length === 1 ? '' : 's'} could not be saved: ${failed[0].reason.message}`,
            'error'
        );
        return;
    }
    showNotification(`✅ Saved tag changes for ${saved} project${saved === 1 ? '' : 's'}`, 'success');
    toggleTagManager();
}

// --- Initial Loader ---

function hideInitialLoader() {
    const loader = document.getElementById('initialLoader');
    if (loader) {
        loader.classList.add('loader-hidden');
        setTimeout(() => {
            if (loader && loader.parentNode) {
                loader.parentNode.removeChild(loader);
            }
        }, 500);
    }
}
