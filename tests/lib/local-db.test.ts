import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findPgBin, MARKER_FILE, readMarker, setEnvValues } from '../../scripts/local-db';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'local-db-test-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function fakeInstall(name: string, { server }: { server: boolean }): string {
  const bin = join(root, name, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const exe of ['initdb.exe', 'pg_ctl.exe', 'postgres.exe']) writeFileSync(join(bin, exe), '');
  if (server) {
    mkdirSync(join(root, name, 'share'));
    writeFileSync(join(root, name, 'share', 'postgres.bki'), '');
  }
  return bin;
}

describe('findPgBin', () => {
  it('skips an install that has the programs but not the server files', () => {
    const toolsOnly = fakeInstall('tools', { server: false });
    const full = fakeInstall('full', { server: true });
    expect(findPgBin([toolsOnly, full])).toBe(full);
  });

  it('says what to do when nothing is usable', () => {
    expect(() => findPgBin([fakeInstall('tools', { server: false })])).toThrow(/PG_BIN/);
  });
});

describe('readMarker', () => {
  it('refuses a folder without our marker', () => {
    expect(() => readMarker(root)).toThrow(/left alone/);
  });

  it('returns the password from our marker', () => {
    writeFileSync(join(root, MARKER_FILE), JSON.stringify({ password: 'abc123' }));
    expect(readMarker(root)).toEqual({ password: 'abc123' });
  });
});

describe('setEnvValues', () => {
  it('replaces its own keys and keeps every other line', () => {
    const before = '# mine\nOTHER=1\nDATABASE_URL=old\nDATABASE_URL_2=keep\n';
    expect(setEnvValues(before, { DATABASE_URL: 'new', DATABASE_POOL_URL: 'pool' })).toBe(
      '# mine\nOTHER=1\nDATABASE_URL=new\nDATABASE_URL_2=keep\nDATABASE_POOL_URL=pool\n',
    );
  });

  it('starts a file from nothing', () => {
    expect(setEnvValues('', { DATABASE_URL: 'new' })).toBe('DATABASE_URL=new\n');
  });
});
