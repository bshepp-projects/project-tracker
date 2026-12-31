/**
 * Pure translation of an allowlisted action + project path into either a
 * process to spawn (no shell, path as a standalone argv element) or a
 * command string for the client to copy. The client never supplies a
 * command — only the action name and path — so there is no path from user
 * input to a shell.
 */

export const ACTION_NAMES = [
  'open-folder',
  'open-terminal',
  'launch-claude',
  'launch-claude-yolo',
  'activate-venv',
] as const;

export type ActionName = (typeof ACTION_NAMES)[number];

export type ActionCommand =
  | { kind: 'spawn'; file: string; args: string[] }
  | { kind: 'copy'; text: string }
  /** No command can be built safely from this path (see quotePathForShell). */
  | { kind: 'refused'; reason: string };

const UNSAFE_PATH_REASON =
  'This folder\'s name contains characters (such as $, `, % or quotes) that are not safe to paste into a shell';

/**
 * Quote a path so that a shell takes it literally, or return null when no
 * quoting is safe in every shell the command might be pasted into.
 *
 * A "copy" command is pasted into a terminal by the user, and a project path
 * is whatever a folder on disk happens to be called - including one that
 * arrived in a downloaded archive. Inside double quotes a shell still expands
 * $(...), `...` and (cmd) %VAR%, so `cd "<path>" && claude` ran whatever such
 * a name spelled. shared/shared.js applies the same rules (shellQuotePath).
 */
export function quotePathForShell(target: string, isWindows: boolean): string | null {
  // Control characters and line separators: a pasted line break runs whatever precedes it.
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(target)) return null;
  if (isWindows) {
    // Double quotes are understood by PowerShell, cmd and Git Bash alike.
    // Inside them $ and ` expand (PowerShell, bash), % and ! can in cmd,
    // PowerShell also ends the string at a curly double quote, and a
    // trailing \ swallows the closing quote.
    return /[$`"%!\u201c\u201d\u201e]|\\$/.test(target) ? null : `"${target}"`;
  }
  // Single quotes are literal in sh, bash, zsh and fish - bar a quote itself.
  // PowerShell, which also runs on Linux and macOS, ends a single-quoted
  // string at a curly quote as well, and fish reads a final backslash as
  // escaping the closing quote. None of those may sit inside single quotes.
  if (!/['\u2018\u2019\u201a\u201b]|\\$/.test(target)) return `'${target}'`;
  // Otherwise double quotes, if nothing in the name expands or ends them there.
  return /[$`"\\!\u201c\u201d\u201e]/.test(target) ? null : `"${target}"`;
}

export function isActionName(value: string): value is ActionName {
  return (ACTION_NAMES as readonly string[]).includes(value);
}

/** A copy command around a literally-quoted path, or a refusal when it cannot be quoted. */
function copyCommand(
  target: string,
  isWindows: boolean,
  build: (quoted: string) => string
): ActionCommand {
  const quoted = quotePathForShell(target, isWindows);
  return quoted === null
    ? { kind: 'refused', reason: UNSAFE_PATH_REASON }
    : { kind: 'copy', text: build(quoted) };
}

export function buildActionCommand(
  action: ActionName,
  projectPath: string,
  platform: NodeJS.Platform,
  /** Name of the project's virtualenv directory (activate-venv only). */
  venvDir: string = 'venv'
): ActionCommand {
  const isWin = platform === 'win32';
  const isMac = platform === 'darwin';

  switch (action) {
    case 'open-folder':
      if (isWin) return { kind: 'spawn', file: 'explorer.exe', args: [projectPath] };
      if (isMac) return { kind: 'spawn', file: 'open', args: [projectPath] };
      return { kind: 'spawn', file: 'xdg-open', args: [projectPath] };

    case 'open-terminal':
      if (isWin) return { kind: 'spawn', file: 'wt.exe', args: ['-d', projectPath] };
      if (isMac) return { kind: 'spawn', file: 'open', args: ['-a', 'Terminal', projectPath] };
      return {
        kind: 'spawn',
        file: 'x-terminal-emulator',
        args: ['--working-directory', projectPath],
      };

    case 'launch-claude':
      if (isWin) {
        return { kind: 'spawn', file: 'wt.exe', args: ['-d', projectPath, 'cmd', '/k', 'claude'] };
      }
      if (isMac) return copyCommand(projectPath, false, (q) => `cd ${q} && claude`);
      return {
        kind: 'spawn',
        file: 'x-terminal-emulator',
        args: ['--working-directory', projectPath, '-e', 'claude'],
      };

    case 'launch-claude-yolo':
      if (isWin) {
        return {
          kind: 'spawn',
          file: 'wt.exe',
          args: ['-d', projectPath, 'cmd', '/k', 'claude', '--dangerously-skip-permissions'],
        };
      }
      if (isMac) {
        return copyCommand(projectPath, false, (q) => `cd ${q} && claude --dangerously-skip-permissions`);
      }
      return {
        kind: 'spawn',
        file: 'x-terminal-emulator',
        args: ['--working-directory', projectPath, '-e', 'claude', '--dangerously-skip-permissions'],
      };

    case 'activate-venv':
      // Cannot inject into the user's shell — always a copy, OS-correct.
      if (isWin) {
        const script = `${projectPath}\\${venvDir}\\Scripts\\activate`;
        // A bare path runs in both cmd and PowerShell. One that needs quoting
        // (a space, say) has to use PowerShell's call operator.
        if (/^[\w.:\\-]+$/.test(script)) return { kind: 'copy', text: script };
        return copyCommand(script, true, (q) => `& ${q}`);
      }
      return copyCommand(`${projectPath}/${venvDir}/bin/activate`, false, (q) => `source ${q}`);

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}
