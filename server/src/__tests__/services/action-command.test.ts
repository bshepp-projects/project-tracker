import { buildActionCommand, quotePathForShell } from '../../services/action-command';

describe('buildActionCommand', () => {
  const P = '/home/user/projects/demo';

  it('open-folder uses the right opener per platform, path as a lone arg', () => {
    expect(buildActionCommand('open-folder', P, 'win32')).toEqual({
      kind: 'spawn',
      file: 'explorer.exe',
      args: [P],
    });
    expect(buildActionCommand('open-folder', P, 'darwin')).toEqual({
      kind: 'spawn',
      file: 'open',
      args: [P],
    });
    expect(buildActionCommand('open-folder', P, 'linux')).toEqual({
      kind: 'spawn',
      file: 'xdg-open',
      args: [P],
    });
  });

  it('launch-claude on Windows opens a terminal in the dir running claude', () => {
    const cmd = buildActionCommand('launch-claude', P, 'win32');
    expect(cmd.kind).toBe('spawn');
    if (cmd.kind !== 'spawn') throw new Error('expected spawn');
    expect(cmd.file).toBe('wt.exe');
    // path is its own argv element, not concatenated into a command string
    expect(cmd.args).toContain(P);
    expect(cmd.args).toContain('claude');
    expect(cmd.args.some((a) => a.includes('claude') && a.includes(P))).toBe(false);
  });

  it('launch-claude-yolo adds the skip-permissions flag as its own arg', () => {
    const cmd = buildActionCommand('launch-claude-yolo', P, 'win32');
    if (cmd.kind !== 'spawn') throw new Error('expected spawn');
    expect(cmd.args).toContain('--dangerously-skip-permissions');
  });

  it('launch-claude on macOS falls back to a copy command (AppleScript out of scope)', () => {
    const cmd = buildActionCommand('launch-claude', P, 'darwin');
    expect(cmd.kind).toBe('copy');
    if (cmd.kind !== 'copy') throw new Error('expected copy');
    expect(cmd.text).toContain(P);
    expect(cmd.text).toContain('claude');
  });

  it('activate-venv is always a copy action, OS-correct', () => {
    const win = buildActionCommand('activate-venv', 'C:\\proj\\app', 'win32');
    expect(win).toEqual({ kind: 'copy', text: 'C:\\proj\\app\\venv\\Scripts\\activate' });

    const nix = buildActionCommand('activate-venv', P, 'linux');
    expect(nix).toEqual({ kind: 'copy', text: `source '${P}/venv/bin/activate'` });
  });

  // A copied command is pasted into a shell by the user, and a project path
  // is whatever a folder on disk happens to be called.
  describe('copied commands take the path literally', () => {
    it('POSIX: single quotes, so $(...) and backticks in a folder name do not run', () => {
      const evil = '/home/u/$(touch pwned)`id`';
      expect(buildActionCommand('launch-claude', evil, 'darwin')).toEqual({
        kind: 'copy',
        text: `cd '${evil}' && claude`,
      });
      expect(buildActionCommand('activate-venv', evil, 'linux')).toEqual({
        kind: 'copy',
        text: `source '${evil}/venv/bin/activate'`,
      });
    });

    it('POSIX: a name with an apostrophe is double-quoted when nothing in it expands there', () => {
      expect(quotePathForShell("/home/u/bob's app", false)).toBe(`"/home/u/bob's app"`);
    });

    it('POSIX: refuses a name that cannot be quoted safely in every shell', () => {
      expect(quotePathForShell("/home/u/it's $(id)", false)).toBeNull();
      expect(quotePathForShell("/home/u/a\\'; id #", false)).toBeNull();
      expect(quotePathForShell('/home/u/line\nbreak', false)).toBeNull();
      expect(buildActionCommand('launch-claude-yolo', "/home/u/it's $(id)", 'darwin').kind).toBe('refused');
    });

    // PowerShell runs on Linux and macOS too, and it ends a quoted string at a
    // curly quote just as it does at a straight one.
    it('POSIX: a curly quote never sits inside single quotes', () => {
      for (const q of ['\u2018', '\u2019', '\u201a', '\u201b']) {
        const quoted = quotePathForShell(`/home/u/a${q}; id; ${q}b`, false);
        expect(quoted).toBe(`"/home/u/a${q}; id; ${q}b"`); // literal inside double quotes
      }
      // ...and a curly double quote never sits inside double quotes.
      for (const q of ['\u201c', '\u201d', '\u201e']) {
        expect(quotePathForShell(`/home/u/it's a${q}b`, false)).toBeNull();
      }
      expect(quotePathForShell('/home/u/bob\u2019s app', false)).toBe('"/home/u/bob\u2019s app"');
    });

    it('POSIX: refuses a trailing backslash and line-separator characters', () => {
      expect(quotePathForShell('/home/u/a\\', false)).toBeNull();
      for (const c of ['\u0085', '\u2028', '\u2029']) {
        expect(quotePathForShell(`/home/u/a${c}b`, false)).toBeNull();
      }
    });

    it('Windows: double quotes for an ordinary path, spaces and & included', () => {
      expect(quotePathForShell('C:\\my proj & co', true)).toBe('"C:\\my proj & co"');
    });

    it('Windows: a curly single quote is literal inside double quotes', () => {
      expect(quotePathForShell('C:\\bob\u2019s app', true)).toBe('"C:\\bob\u2019s app"');
    });

    it('Windows: refuses what still expands inside double quotes ($ ` % ! and stray quotes)', () => {
      for (const bad of ['C:\\a$(calc)', 'C:\\a`b', 'C:\\a%PATH%b', 'C:\\a!PATH!b', 'C:\\a"b', 'C:\\a\u201cb', 'C:\\']) {
        expect(quotePathForShell(bad, true)).toBeNull();
      }
    });

    it('Windows venv: bare path when plain, PowerShell call form when it needs quoting, refused when unsafe', () => {
      expect(buildActionCommand('activate-venv', 'C:\\proj\\app', 'win32', '.venv')).toEqual({
        kind: 'copy',
        text: 'C:\\proj\\app\\.venv\\Scripts\\activate',
      });
      expect(buildActionCommand('activate-venv', 'C:\\my proj\\app', 'win32')).toEqual({
        kind: 'copy',
        text: '& "C:\\my proj\\app\\venv\\Scripts\\activate"',
      });
      expect(buildActionCommand('activate-venv', 'C:\\a$(calc)', 'win32').kind).toBe('refused');
    });
  });

  it('open-terminal opens a terminal at the path', () => {
    expect(buildActionCommand('open-terminal', P, 'win32')).toEqual({
      kind: 'spawn',
      file: 'wt.exe',
      args: ['-d', P],
    });
  });

  it('throws on an unknown action', () => {
    expect(() => buildActionCommand('rm-rf' as never, P, 'linux')).toThrow(/unknown action/i);
  });

  it('keeps a hostile path as a single argv element (no shell, no split)', () => {
    const evil = 'C:\\a b\\x" && calc & rem';
    const cmd = buildActionCommand('open-folder', evil, 'win32');
    if (cmd.kind !== 'spawn') throw new Error('expected spawn');
    expect(cmd.args).toEqual([evil]); // exactly one element, verbatim
  });
});
