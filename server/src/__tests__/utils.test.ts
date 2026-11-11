import path from 'path';
import {
  shouldSkipDirectory,
  isPathWithinScanDirs,
  isAllowedOrigin,
  isLoopbackAddress,
  normalizeInputPath,
  parseDirectoriesConfig,
} from '../utils';

describe('shouldSkipDirectory', () => {
  it('skips Windows system / temp directories', () => {
    expect(shouldSkipDirectory('$RECYCLE.BIN')).toBe(true);
    expect(shouldSkipDirectory('System Volume Information')).toBe(true);
    expect(shouldSkipDirectory('$Temp123')).toBe(true);
    expect(shouldSkipDirectory('build.tmp')).toBe(true);
  });

  it('skips dot directories except .claude', () => {
    expect(shouldSkipDirectory('.git')).toBe(true);
    expect(shouldSkipDirectory('.vscode')).toBe(true);
    expect(shouldSkipDirectory('.claude')).toBe(false);
  });

  it('does not skip normal project directories', () => {
    expect(shouldSkipDirectory('my-project')).toBe(false);
    expect(shouldSkipDirectory('claude-tracker')).toBe(false);
  });
});

describe('isPathWithinScanDirs', () => {
  const scanDirs = [path.resolve('/scan/root'), path.resolve('/other/area')];

  it('allows a configured scan directory itself', () => {
    expect(isPathWithinScanDirs(path.resolve('/scan/root'), scanDirs)).toBe(true);
  });

  it('allows a path nested inside a scan directory', () => {
    expect(isPathWithinScanDirs(path.resolve('/scan/root/sub/proj'), scanDirs)).toBe(true);
  });

  it('rejects a sibling that merely shares a prefix', () => {
    expect(isPathWithinScanDirs(path.resolve('/scan/rootx'), scanDirs)).toBe(false);
  });

  it('rejects an unrelated absolute path', () => {
    expect(isPathWithinScanDirs(path.resolve('/etc/passwd'), scanDirs)).toBe(false);
  });

  it('rejects traversal that escapes the scan directory', () => {
    expect(isPathWithinScanDirs(path.resolve('/scan/root/../../etc/passwd'), scanDirs)).toBe(false);
  });

  it('rejects everything when no scan directories are configured', () => {
    expect(isPathWithinScanDirs(path.resolve('/scan/root'), [])).toBe(false);
  });
});

describe('isAllowedOrigin', () => {
  it('allows requests with no Origin (curl, same-origin, server-to-server)', () => {
    expect(isAllowedOrigin(undefined)).toBe(true);
  });

  it('rejects the null origin unless file:// pages are explicitly allowed', () => {
    // Any website can produce Origin "null" from a sandboxed iframe.
    expect(isAllowedOrigin('null')).toBe(false);
    expect(isAllowedOrigin('null', { allowNullOrigin: true })).toBe(true);
  });

  it('allows the IPv6 loopback origin and configured extra hosts', () => {
    expect(isAllowedOrigin('http://[::1]:3001')).toBe(true);
    expect(isAllowedOrigin('http://tracker.lan')).toBe(false);
    expect(isAllowedOrigin('http://tracker.lan', { extraHosts: ['tracker.lan'] })).toBe(true);
  });

  it('allows localhost / 127.0.0.1 origins on any port', () => {
    expect(isAllowedOrigin('http://localhost:3001')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:5500')).toBe(true);
  });

  it('rejects arbitrary external origins', () => {
    expect(isAllowedOrigin('https://evil.com')).toBe(false);
    expect(isAllowedOrigin('http://localhost.evil.com')).toBe(false);
  });
});

describe('isLoopbackAddress', () => {
  it('accepts IPv4 / IPv6 loopback (incl. IPv4-mapped)', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('127.5.6.7')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
  });

  it('rejects non-loopback and missing addresses', () => {
    expect(isLoopbackAddress('10.0.0.48')).toBe(false);
    expect(isLoopbackAddress('192.168.1.5')).toBe(false);
    expect(isLoopbackAddress('0.0.0.0')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
    expect(isLoopbackAddress('')).toBe(false);
  });
});

describe('normalizeInputPath', () => {
  it('converts a Windows drive path to a /mnt path when platform is linux', () => {
    const out = normalizeInputPath('C:\\Users\\me\\proj', 'linux');
    expect(out).toBe(path.resolve('/mnt/c/Users/me/proj'));
  });

  it('trims and resolves without WSL conversion off-linux', () => {
    const out = normalizeInputPath('  /a/b/../c  ', 'darwin');
    expect(out).toBe(path.resolve('/a/b/../c'));
  });

  it('expands a leading ~/ using HOME/USERPROFILE', () => {
    const prev = process.env.HOME;
    process.env.HOME = path.resolve('/home/tester');
    try {
      expect(normalizeInputPath('~/work', 'darwin')).toBe(path.resolve('/home/tester/work'));
    } finally {
      if (prev === undefined) delete process.env.HOME;
      else process.env.HOME = prev;
    }
  });
});

describe('parseDirectoriesConfig', () => {
  it('parses a plain config object', () => {
    const config = parseDirectoriesConfig('{"roots": ["F:\\\\projects"], "maxDepth": 2}');
    expect(config.roots).toEqual(['F:\\projects']);
    expect(config.maxDepth).toBe(2);
  });

  it('tolerates a leading UTF-8 BOM (PowerShell "UTF-8" default)', () => {
    const bom = String.fromCharCode(0xfeff);
    const config = parseDirectoriesConfig(bom + '{"directories": ["/home/x"]}');
    expect(config.directories).toEqual(['/home/x']);
  });

  it('throws on malformed JSON', () => {
    expect(() => parseDirectoriesConfig('{not json')).toThrow();
  });

  it('throws on a non-object payload', () => {
    expect(() => parseDirectoriesConfig('["just", "an", "array"]')).toThrow('JSON object');
    expect(() => parseDirectoriesConfig('"a string"')).toThrow('JSON object');
  });
});
