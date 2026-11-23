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
                   type === 'error' ? 'var(--notification-error)' : 'var(--notification-info)';
    notification.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        background: ${bgColor};
        color: white;
        padding: 15px 20px;
        border-radius: 8px;
        z-index: 1000;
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

function copyToClipboardSafe(text) {
    return navigator.clipboard.writeText(text).catch(() => {
        showNotification(`Command: ${text}`, 'info');
    });
}

function copyToClipboard(text, message = 'Copied to clipboard!') {
    navigator.clipboard.writeText(text).then(() => {
        showNotification(message, 'success');
    }).catch(() => {
        // Fallback for older browsers
        const textArea = document.createElement('textarea');
        textArea.value = text;
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
        showNotification(message, 'success');
    });
}

// Close any open modal (used by the pages' Escape handlers).
function closeOpenModals() {
    document.querySelectorAll('.modal:not(.modal-hidden)').forEach((modal) => {
        modal.classList.add('modal-hidden');
    });
}

// Executes an action via the backend bridge when enabled; otherwise (or on
// any failure) copies the equivalent command. Always honest about which
// actually happened.
async function runProjectAction(actionName, path, legacyCommand) {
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
                    await copyToClipboardSafe(data.text);
                    showNotification(`📋 Copied: ${data.text}`, 'success');
                } else {
                    showNotification('▶️ Launched on this machine', 'success');
                }
                return;
            }
        } catch (e) {
            // fall through to clipboard fallback
        }
    }
    await copyToClipboardSafe(legacyCommand);
    showNotification(
        `📋 Copied command${localActionsEnabled ? '' : ' (local actions off)'}: ${legacyCommand}`,
        localActionsEnabled ? 'warning' : 'info'
    );
}

// --- Copy-fallback commands ---
// Used when the action bridge is off (the default) or fails. Chosen by the
// shape of the project path, not the browser's OS: behind a reverse proxy the
// browser may be on Windows while the projects live on a Linux box.

function isWindowsPath(path) {
    return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

function claudeFallbackCommand(path, yolo) {
    const cmd = 'claude' + (yolo ? ' --dangerously-skip-permissions' : '');
    // ';' rather than '&&' on Windows: Windows Terminal defaults to Windows
    // PowerShell, which does not understand '&&'.
    return isWindowsPath(path) ? `cd "${path}"; ${cmd}` : `cd "${path}" && ${cmd}`;
}

function venvFallbackCommand(path, venvDir) {
    const dir = venvDir || 'venv';
    return isWindowsPath(path)
        ? `${path.replace(/\//g, '\\')}\\${dir}\\Scripts\\activate`
        : `source "${path}/${dir}/bin/activate"`;
}

// --- Folder Actions ---

function openFolder(path) {
    const isWindows = navigator.platform.indexOf('Win') > -1;
    const isMac = navigator.platform.indexOf('Mac') > -1;
    const legacy = isWindows ? `explorer "${path.replace(/\//g, '\\')}"`
                 : isMac ? `open "${path}"`
                 : `xdg-open "${path}"`;
    runProjectAction('open-folder', path, legacy);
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

// --- Tag Management ---
// Generic tag manager backed by the real tags API. claude-tracker and
// git-tracker use it as-is, providing tagManagerItems(): [{path, name}] for
// the assignment list. project-tracker.html declares its own versions of
// these functions, which override the shared ones on that page.

const sharedTagManager = {
    allTags: new Set(),    // tag vocabulary (every tag seen across projects)
    tagsByPath: new Map(), // working copy of each listed item's tags
    names: new Map(),
    dirty: new Set(),      // paths with unsaved changes
};

function toggleTagManager() {
    const modal = document.getElementById('tagModal');
    if (modal.classList.contains('modal-hidden')) {
        modal.classList.remove('modal-hidden');
        loadTagManager();
    } else {
        modal.classList.add('modal-hidden');
    }
}

async function loadTagManager() {
    const state = sharedTagManager;
    state.allTags = new Set();
    state.tagsByPath = new Map();
    state.names = new Map();
    state.dirty = new Set();

    // The projects cache holds every project's merged (auto + user) tags —
    // one request instead of one per project.
    const cachedTags = new Map();
    try {
        const res = await fetch(`${API_BASE_URL}/projects/cached`);
        if (res.ok) {
            const data = await res.json();
            (data.projects || []).forEach((p) => {
                cachedTags.set(p.path, p.tags || []);
                (p.tags || []).forEach((t) => state.allTags.add(t));
            });
        }
    } catch (e) {
        showNotification('⚠️ Could not load existing tags from the backend', 'warning');
    }

    const items = typeof tagManagerItems === 'function' ? tagManagerItems() : [];
    items.forEach(({ path, name }) => {
        state.tagsByPath.set(path, [...(cachedTags.get(path) || [])]);
        state.names.set(path, name);
    });

    renderCurrentTags();
    renderProjectTagAssignment();
}

function renderCurrentTags() {
    const container = document.getElementById('currentTags');
    container.innerHTML = Array.from(sharedTagManager.allTags).sort().map((tag) => `
        <div class="tag-item">
            <span>${escapeHtml(tag)}</span>
            <button type="button" class="tag-remove" onclick="removeTag('${escapeJsStr(tag)}')" title="Remove tag">&times;</button>
        </div>
    `).join('');
}

function renderProjectTagAssignment() {
    const state = sharedTagManager;
    const container = document.getElementById('projectTagAssignment');
    const vocabulary = Array.from(state.allTags).sort();
    container.innerHTML = Array.from(state.tagsByPath.entries()).map(([path, tags]) => {
        const ePath = escapeJsStr(path);
        const isDirty = state.dirty.has(path);
        const tagSpans = vocabulary.map((tag) => {
            const on = tags.includes(tag);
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
                <div style="line-height: 1.6;">${tagSpans}</div>
            </div>
        `;
    }).join('');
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

function addNewTag() {
    const input = document.getElementById('newTagInput');
    const tagName = input.value.trim().toLowerCase();
    if (!tagName) { showNotification('Please enter a tag name', 'error'); return; }
    if (tagName.length > 20) { showNotification('Tag name too long (max 20 characters)', 'error'); return; }
    if (sharedTagManager.allTags.has(tagName)) { showNotification('Tag already exists', 'error'); return; }
    sharedTagManager.allTags.add(tagName);
    input.value = '';
    renderCurrentTags();
    renderProjectTagAssignment();
}

function addPredefinedTag(tagName) {
    if (sharedTagManager.allTags.has(tagName)) { showNotification('Tag already exists', 'error'); return; }
    sharedTagManager.allTags.add(tagName);
    renderCurrentTags();
    renderProjectTagAssignment();
}

function removeTag(tagName) {
    if (!confirm(`Remove tag "${tagName}" from all listed projects?`)) return;
    const state = sharedTagManager;
    state.allTags.delete(tagName);
    state.tagsByPath.forEach((tags, path) => {
        if (tags.includes(tagName)) {
            state.tagsByPath.set(path, tags.filter((t) => t !== tagName));
            state.dirty.add(path);
        }
    });
    renderCurrentTags();
    renderProjectTagAssignment();
}

function toggleProjectTag(path, tagName) {
    const state = sharedTagManager;
    const tags = state.tagsByPath.get(path);
    if (!tags) return;
    state.tagsByPath.set(
        path,
        tags.includes(tagName) ? tags.filter((t) => t !== tagName) : [...tags, tagName]
    );
    state.dirty.add(path);
    renderProjectTagAssignment();
}

function saveProjectTags(path) {
    return fetch(`${API_BASE_URL}/projects/${encodeURIComponent(path)}/tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags: sharedTagManager.tagsByPath.get(path) || [] }),
    }).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
    });
}

async function saveIndividualProject(path) {
    try {
        await saveProjectTags(path);
        sharedTagManager.dirty.delete(path);
        renderProjectTagAssignment();
        showNotification(`✅ Saved tags for ${sharedTagManager.names.get(path) || path}`, 'success');
    } catch (error) {
        showNotification(`❌ Failed to save tags: ${error.message}`, 'error');
    }
}

async function saveTagChanges() {
    const paths = Array.from(sharedTagManager.dirty);
    if (paths.length === 0) { showNotification('No changes to save', 'info'); return; }
    try {
        await Promise.all(paths.map(saveProjectTags));
        paths.forEach((p) => sharedTagManager.dirty.delete(p));
        showNotification(`Saved tag changes for ${paths.length} project(s)`, 'success');
        toggleTagManager();
        // Pages that display tags can refresh them (optional hook).
        if (typeof onTagsSaved === 'function') onTagsSaved();
    } catch (error) {
        showNotification(`❌ Failed to save some tags: ${error.message}`, 'error');
    }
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
