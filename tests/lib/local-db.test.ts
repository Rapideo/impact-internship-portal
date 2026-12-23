import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claimFolder,
  ensureCluster,
  findPgBin,
  MARKER_FILE,
  readMarker,
  setEnvValues,
} from '../../scripts/local-db';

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

describe('claimFolder', () => {
  const dir = () => join(root, 'impact-portal', 'pg');

  it('creates the folder with a password, and finds the same one next time', () => {
    const { password } = claimFolder(dir());
    expect(password).toMatch(/^[0-9a-f]{48}$/);
    expect(claimFolder(dir())).toEqual({ password });
  });

  it('recovers when the first start stopped before or during writing the marker', () => {
    mkdirSync(dir(), { recursive: true });
    const first = claimFolder(dir());
    expect(readMarker(dir())).toEqual(first);

    rmSync(join(dir(), MARKER_FILE));
    writeFileSync(join(dir(), `${MARKER_FILE}.tmp`), '{"passw');
    const second = claimFolder(dir());
    expect(readMarker(dir())).toEqual(second);
  });

  it("refuses, and leaves alone, someone else's folder", () => {
    mkdirSync(join(dir(), 'data'), { recursive: true });
    writeFileSync(join(dir(), 'data', 'PG_VERSION'), '18');
    expect(() => claimFolder(dir())).toThrow(/left alone/);
    expect(readdirSync(dir())).toEqual(['data']);
    expect(readFileSync(join(dir(), 'data', 'PG_VERSION'), 'utf8')).toBe('18');
  });
});

describe('ensureCluster', () => {
  const fill = (target: string) => {
    mkdirSync(target);
    writeFileSync(join(target, 'PG_VERSION'), '18');
  };
  const stopHalfway = (target: string) => {
    fill(target);
    throw new Error('interrupted');
  };

  it('creates the cluster once', () => {
    claimFolder(root);
    ensureCluster(root, fill);
    expect(readFileSync(join(root, 'data', 'PG_VERSION'), 'utf8')).toBe('18');
    ensureCluster(root, () => expect.unreachable('it already exists'));
  });

  it('starts again after an interrupted attempt, removing only what that attempt made', () => {
    const { password } = claimFolder(root);
    mkdirSync(join(root, 'data-of-someone-else'));
    expect(() => ensureCluster(root, stopHalfway)).toThrow('interrupted');
    expect(existsSync(join(root, 'data'))).toBe(false);
    expect(readdirSync(root)).toHaveLength(3); // the marker, theirs, and the half-made one

    ensureCluster(root, fill);
    expect(readdirSync(root).sort()).toEqual(['data', 'data-of-someone-else', MARKER_FILE]);
    expect(readMarker(root)).toEqual({ password });
  });

  // Only Windows refuses to move a folder with an open file in it, and this script is for Windows.
  it.runIf(process.platform === 'win32')(
    'deletes nothing while an earlier start is still writing its files',
    () => {
      claimFolder(root);
      expect(() => ensureCluster(root, stopHalfway)).toThrow('interrupted');
      const name = readMarker(root).unfinished!;
      const open = openSync(join(root, name, 'being-written'), 'w');
      try {
        expect(() => ensureCluster(root, fill)).toThrow(/still finishing/);
        expect(readdirSync(join(root, name)).sort()).toEqual(['PG_VERSION', 'being-written']);
      } finally {
        closeSync(open);
      }
      ensureCluster(root, fill);
      expect(readdirSync(root).sort()).toEqual(['data', MARKER_FILE]);
    },
  );

  it('never deletes a folder outside its own, whatever the marker says', () => {
    const own = join(root, 'pg');
    const outside = join(root, 'precious');
    mkdirSync(own);
    mkdirSync(outside);
    writeFileSync(
      join(own, MARKER_FILE),
      JSON.stringify({ password: 'abc123', unfinished: '../precious' }),
    );
    expect(() => ensureCluster(own, fill)).toThrow(/left alone/);
    expect(existsSync(outside)).toBe(true);
  });

  it('does not touch an incomplete `data` folder it has no record of', () => {
    claimFolder(root);
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'theirs'), '');
    expect(() => ensureCluster(root, fill)).toThrow(/left alone/);
    expect(existsSync(join(root, 'data', 'theirs'))).toBe(true);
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
