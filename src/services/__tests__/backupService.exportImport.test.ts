/**
 * Single-file export and import. Runs against an in-memory file system so a backup can
 * travel the whole way: writes are async like expo-file-system's, deletes really remove,
 * listings come from the files present, and gzip is a marked wrapper so a plain file
 * fails to decompress the way the native module does.
 */
const mockFs = new Map<string, string>();
const mockDirs = new Set<string>();
const mockSizeOverrides = new Map<string, number>();
const mockWriteLog: string[] = [];
const mockPick = jest.fn();
const mockGzPrefix = 'GZ:';
const mockPathOf = (uri: string) => uri.replace(/^file:\/\/\//, '').replace(/\/$/, '');

jest.mock('expo-file-system', () => {
  type MockPart = string | { path: string };
  const join = (parts: MockPart[]) => parts.map((p) => (typeof p === 'string' ? p : p.path)).join('/');
  class MockDirectory {
    path: string;
    constructor(...parts: MockPart[]) { this.path = join(parts); }
    get uri() { return `file:///${this.path}/`; }
    get exists() { return mockDirs.has(this.path); }
    create() { mockDirs.add(this.path); }
    delete() {
      mockDirs.delete(this.path);
      for (const key of [...mockFs.keys()]) {
        if (key.startsWith(`${this.path}/`)) mockFs.delete(key);
      }
    }
  }
  class MockFile {
    path: string;
    constructor(...parts: MockPart[]) { this.path = join(parts); }
    static pickFileAsync(...args: unknown[]) { return mockPick(...args); }
    get uri() { return `file:///${this.path}`; }
    get exists() { return mockFs.has(this.path); }
    get size() { return mockSizeOverrides.get(this.path) ?? mockFs.get(this.path)?.length ?? 0; }
    async text() {
      const content = mockFs.get(this.path);
      if (content === undefined) throw new Error(`missing ${this.path}`);
      return content;
    }
    async write(content: string) {
      await new Promise((resolve) => setImmediate(resolve));
      mockFs.set(this.path, content);
      mockWriteLog.push(this.path);
    }
    delete() {
      if (!mockFs.delete(this.path)) throw new Error(`missing ${this.path}`);
    }
    async move(dest: MockFile) {
      const content = await this.text();
      mockFs.delete(this.path);
      mockFs.set(dest.path, content);
      mockWriteLog.push(dest.path);
    }
    async copy(dest: MockFile, opts: { overwrite?: boolean } = {}) {
      if (mockFs.has(dest.path) && !opts.overwrite) throw new Error(`exists ${dest.path}`);
      mockFs.set(dest.path, await this.text());
    }
  }
  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: { document: new MockDirectory('document'), cache: new MockDirectory('cache') },
  };
});

jest.mock('expo-async-fs', () => ({
  listDirectoryAsync: async (uri: string) => {
    const dir = `${mockPathOf(uri)}/`;
    return [...mockFs.keys()]
      .filter((key) => key.startsWith(dir) && !key.slice(dir.length).includes('/'))
      .map((key) => key.slice(dir.length));
  },
}));

jest.mock('expo-gzip', () => ({
  compressToFile: async (data: string, uri: string) => {
    const path = mockPathOf(uri);
    mockFs.set(path, mockGzPrefix + data);
    mockWriteLog.push(path);
    return { bytes: mockGzPrefix.length + data.length };
  },
  decompressFromFile: async (uri: string) => {
    const content = mockFs.get(mockPathOf(uri));
    if (content === undefined || !content.startsWith(mockGzPrefix)) {
      throw new Error('Not in GZIP format');
    }
    return content.slice(mockGzPrefix.length);
  },
}));

jest.mock('../../store/persistence/kvStorage', () => require('../../store/persistence/__mocks__/kvStorage'));

let mockReidComplete = false;
jest.mock('../navidromeReid/reidMarker', () => ({
  ...jest.requireActual('../navidromeReid/reidMarker'),
  isReidComplete: () => mockReidComplete,
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let mockDbScrobbles: Array<{ id: string; song: any; time: number }> = [];
jest.mock('../../store/persistence/scrobbleTable', () => ({
  insertScrobble: jest.fn(),
  replaceAllScrobbles: jest.fn((arr: typeof mockDbScrobbles) => {
    mockDbScrobbles = [...arr];
  }),
  mergeScrobbles: jest.fn(() => ({ added: 0, skipped: 0 })),
  clearScrobbles: jest.fn(() => {
    mockDbScrobbles = [];
  }),
  hydrateScrobblesAsync: jest.fn(async () => mockDbScrobbles),
  backfillScrobbleColumnsAsync: jest.fn(async () => {}),
}));
jest.mock('../../store/persistence/scrobbleAggregates', () => ({
  computeScrobbleAnalytics: jest.fn(async () => ({
    stats: { totalPlays: mockDbScrobbles.length, totalListeningSeconds: 0, uniqueArtists: {} },
    aggregates: {
      artistCounts: {},
      albumCounts: {},
      songCounts: {},
      genreCounts: {},
      hourBuckets: new Array<number>(24).fill(0),
      dayCounts: {},
    },
  })),
  loadRecentScrobbles: jest.fn(async (n: number) => [...mockDbScrobbles].reverse().slice(0, n)),
}));

jest.mock('../../store/deviceIdentityStore', () => ({
  deviceIdentityStore: {
    getState: () => ({
      deviceId: '11111111-2222-3333-4444-555555555555',
      deviceName: 'Test Device OS Name',
      deviceLabel: 'Your Test Device',
    }),
    setState: jest.fn(),
  },
  getDeviceShortId: () => '11111111',
}));

const mockSettingsSnapshot = {
  schema: 1,
  platform: 'android',
  stores: { 'substreamer-theme': { version: 0, state: { themePreference: 'light' } } },
  musicCache: { maxConcurrentDownloads: 3 },
  imageCache: { maxConcurrentImageDownloads: 5 },
};
jest.mock('../settingsBackup', () => ({
  collectSettingsSnapshot: () => mockSettingsSnapshot,
  applySettingsSnapshot: jest.fn(async () => ({ applied: 0, skipped: 0 })),
}));

import { File } from 'expo-file-system';

import { authStore } from '../../store/authStore';
import { bookmarksStore } from '../../store/bookmarksStore';
import { mbidOverrideStore } from '../../store/mbidOverrideStore';
import { replaceAllScrobbles } from '../../store/persistence/scrobbleTable';
import { scrobbleExclusionStore } from '../../store/scrobbleExclusionStore';
import {
  createBackup,
  exportBackupFile,
  importBackupFile,
  restoreBackup,
} from '../backupService';

const TEST_SERVER = 'https://music.example.com';
const TEST_USER = 'testuser';
const BACKUPS = 'document/backups';
const IMPORT_COPY = 'cache/backup-import/import.gz';
const PICKED = 'picked/backup.json.gz';
const MIB = 1024 * 1024;

const SCROBBLE = { id: 's1', song: { id: 't1', title: 'Track', artist: 'Artist', duration: 100 }, time: 1 };
const OVERRIDES = { 'artist:ar1': { type: 'artist', entityId: 'ar1', entityName: 'Artist', mbid: 'mbid-1' } };
const EXCLUSIONS = {
  excludedAlbums: { al1: { id: 'al1', name: 'Album' } },
  excludedArtists: {},
  excludedPlaylists: {},
};
const BOOKMARKS = {
  'bk-1': {
    id: 'bk-1',
    name: 'Morning',
    createdAt: 1000,
    queue: [{ id: 't1', title: 'T1', isDir: false }],
    currentIndex: 0,
    positionSec: 12,
  },
};

function setAuth(serverUrl: string | null = TEST_SERVER, username: string | null = TEST_USER) {
  authStore.setState({ serverUrl, primaryServerUrl: null, username, isLoggedIn: !!serverUrl });
}

function resetStores() {
  mockDbScrobbles = [];
  mbidOverrideStore.setState({ overrides: {} });
  scrobbleExclusionStore.setState({ excludedAlbums: {}, excludedArtists: {}, excludedPlaylists: {} });
  bookmarksStore.setState({ bookmarks: {} });
}

function seedUserData() {
  mockDbScrobbles = [SCROBBLE];
  mbidOverrideStore.setState({ overrides: structuredClone(OVERRIDES) as never });
  scrobbleExclusionStore.setState(structuredClone(EXCLUSIONS));
  bookmarksStore.setState({ bookmarks: structuredClone(BOOKMARKS) as never });
}

/** A different install: no backups, empty stores, nothing written yet. */
function freshInstall() {
  for (const key of [...mockFs.keys()]) {
    if (key.startsWith(`${BACKUPS}/`)) mockFs.delete(key);
  }
  resetStores();
  mockWriteLog.length = 0;
}

function backupFiles(): string[] {
  return [...mockFs.keys()].filter((key) => key.startsWith(`${BACKUPS}/`)).sort();
}

function pickContent(content: string, { gzip = true } = {}) {
  mockFs.set(PICKED, gzip ? mockGzPrefix + content : content);
  mockPick.mockResolvedValue({ canceled: false, result: new File('picked', 'backup.json.gz') });
}

const BASE_META = {
  version: 7,
  createdAt: '2026-01-02T03:04:05.000Z',
  serverUrl: TEST_SERVER,
  username: TEST_USER,
  deviceId: 'other-device',
  deviceName: 'Old Phone',
  deviceLabel: 'Old Phone',
  scrobbles: { itemCount: 1, sizeBytes: 10 },
  mbidOverrides: null,
  scrobbleExclusions: null,
  bookmarks: null,
  settings: { itemCount: 1, sizeBytes: 10 },
};

function envelope(
  meta: Record<string, unknown> = {},
  rest: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    format: 'substreamer-backup',
    formatVersion: 1,
    stem: 'backup-2026-01-02T03-04-05-abcd1234',
    meta: { ...BASE_META, ...meta },
    datasets: { scrobbles: [SCROBBLE], settings: mockSettingsSnapshot },
    ...rest,
  });
}

async function createAndExport(): Promise<{ stem: string; uri: string }> {
  const stem = await createBackup();
  if (!stem) throw new Error('no backup written');
  return { stem, uri: await exportBackupFile(stem) };
}

beforeEach(() => {
  mockFs.clear();
  mockDirs.clear();
  mockDirs.add('document');
  mockDirs.add('cache');
  mockSizeOverrides.clear();
  mockWriteLog.length = 0;
  mockPick.mockReset();
  mockReidComplete = false;
  (replaceAllScrobbles as jest.Mock).mockClear();
  resetStores();
  setAuth();
});

describe('exportBackupFile', () => {
  it('writes one gzip envelope holding the meta and every dataset', async () => {
    seedUserData();

    const { stem, uri } = await createAndExport();

    const path = `cache/backup-export/substreamer-${stem}.json.gz`;
    expect(uri).toBe(`file:///${path}`);
    const parsed = JSON.parse(mockFs.get(path)!.slice(mockGzPrefix.length));
    expect(parsed).toMatchObject({ format: 'substreamer-backup', formatVersion: 1, stem });
    expect(parsed.meta).toEqual(JSON.parse(mockFs.get(`${BACKUPS}/${stem}.meta.json`)!));
    expect(parsed.datasets).toEqual({
      scrobbles: [SCROBBLE],
      mbidOverrides: OVERRIDES,
      scrobbleExclusions: EXCLUSIONS,
      bookmarks: BOOKMARKS,
      settings: mockSettingsSnapshot,
    });
  });

  it('carries only the datasets the backup has', async () => {
    const { stem } = await createAndExport();

    const parsed = JSON.parse(
      mockFs.get(`cache/backup-export/substreamer-${stem}.json.gz`)!.slice(mockGzPrefix.length),
    );
    expect(Object.keys(parsed.datasets)).toEqual(['settings']);
  });

  it('never contains the password', async () => {
    authStore.setState({ password: 'hunter2-secret-pw' });
    seedUserData();

    const { stem } = await createAndExport();

    const exported = mockFs.get(`cache/backup-export/substreamer-${stem}.json.gz`)!;
    expect(exported).not.toContain('hunter2-secret-pw');
  });

  it('empties the export folder first', async () => {
    mockDirs.add('cache/backup-export');
    mockFs.set('cache/backup-export/substreamer-backup-old.json.gz', 'old');

    const { stem } = await createAndExport();

    expect([...mockFs.keys()].filter((key) => key.startsWith('cache/backup-export/'))).toEqual([
      `cache/backup-export/substreamer-${stem}.json.gz`,
    ]);
  });

  it('throws when the meta is missing', async () => {
    await expect(exportBackupFile('backup-none')).rejects.toThrow('Backup meta file not found');
  });

  it('throws when a dataset the meta lists is missing', async () => {
    seedUserData();
    const stem = (await createBackup())!;
    mockFs.delete(`${BACKUPS}/${stem}.bookmarks.gz`);

    await expect(exportBackupFile(stem)).rejects.toThrow('Backup data file not found: bookmarks');
  });
});

describe('importBackupFile', () => {
  it('round trips: identical datasets, meta written last, restorable', async () => {
    seedUserData();
    const { stem } = await createAndExport();
    const exported = mockFs.get(`cache/backup-export/substreamer-${stem}.json.gz`)!;
    const original = new Map(backupFiles().map((key) => [key, mockFs.get(key)]));

    freshInstall();
    mockFs.set(PICKED, exported);
    mockPick.mockResolvedValue({ canceled: false, result: new File('picked', 'backup.json.gz') });
    const result = await importBackupFile();

    expect(result).toMatchObject({ status: 'imported', visibility: 'current', alreadyPresent: false });
    if (result.status !== 'imported') throw new Error('not imported');
    expect(result.entry).toMatchObject({
      stem,
      scrobbleCount: 1,
      mbidOverrideCount: 1,
      scrobbleExclusionCount: 1,
      bookmarkCount: 1,
      hasSettings: true,
      serverUrl: TEST_SERVER,
      username: TEST_USER,
    });
    expect(backupFiles()).toEqual([...original.keys()]);
    for (const [key, content] of original) {
      if (key.endsWith('.gz')) expect(mockFs.get(key)).toBe(content);
    }
    const backupWrites = mockWriteLog.filter((key) => key.startsWith(`${BACKUPS}/`));
    expect(backupWrites[backupWrites.length - 1]).toBe(`${BACKUPS}/${stem}.meta.json`);
    expect(backupWrites.filter((key) => key.endsWith('.meta.json'))).toHaveLength(1);

    const counts = await restoreBackup(result.entry, 'replace');

    expect(counts).toMatchObject({
      scrobbleCount: 1,
      mbidOverrideCount: 1,
      scrobbleExclusionCount: 1,
      bookmarkCount: 1,
    });
    expect(mbidOverrideStore.getState().overrides).toEqual(OVERRIDES);
    expect(scrobbleExclusionStore.getState().excludedAlbums).toEqual(EXCLUSIONS.excludedAlbums);
    expect(Object.keys(bookmarksStore.getState().bookmarks)).toEqual(['bk-1']);
  });

  it('converts an old-id backup on an install the re-key has converted', async () => {
    // Vectors from canonicalId.test.ts.
    const OLD = 'e3b7fc2ae9447bbec37a13bf916e3cf6';
    const NEW = '6VHl3uR4kss6sUPKA8Cwnk';
    pickContent(envelope({}, {
      datasets: { scrobbles: [{ ...SCROBBLE, song: { ...SCROBBLE.song, id: OLD } }], settings: {} },
    }));
    mockReidComplete = true;

    const result = await importBackupFile();
    if (result.status !== 'imported') throw new Error('not imported');
    await restoreBackup(result.entry, 'replace');

    const written = (replaceAllScrobbles as jest.Mock).mock.calls[0][0];
    expect(written[0].song.id).toBe(NEW);
  });

  it('returns canceled when the pick is canceled', async () => {
    mockPick.mockResolvedValue({ canceled: true, result: null });

    await expect(importBackupFile()).resolves.toEqual({ status: 'canceled' });
    expect(backupFiles()).toEqual([]);
  });

  it.each([
    ['a file that is not gzip', () => pickContent(envelope(), { gzip: false })],
    ['gzip that is not JSON', () => pickContent('not json')],
    ['JSON that is not an object', () => pickContent('[1,2]')],
    ['a wrong format', () => pickContent(envelope({}, { format: 'other-app' }))],
    ['no meta', () => pickContent(envelope({}, { meta: 'x' }))],
    ['no format version', () => pickContent(envelope({}, { formatVersion: 'one' }))],
    ['format version 0', () => pickContent(envelope({}, { formatVersion: 0 }))],
    ['meta v3, which has no identity', () => pickContent(envelope({ version: 3 }))],
    ['a meta version that is not a whole number', () => pickContent(envelope({ version: 5.5 }))],
    ['a meta without a username', () => pickContent(envelope({ username: null }))],
    ['no datasets', () => pickContent(envelope({}, { datasets: null }))],
    ['a dataset the meta lists but the file lacks', () => pickContent(envelope({}, {
      datasets: { settings: mockSettingsSnapshot },
    }))],
    ['scrobbles that are not an array', () => pickContent(envelope({}, {
      datasets: { scrobbles: {}, settings: mockSettingsSnapshot },
    }))],
    ['settings that are not an object', () => pickContent(envelope({}, {
      datasets: { scrobbles: [SCROBBLE], settings: [] },
    }))],
    ['a dataset meta without a count', () => pickContent(envelope({ scrobbles: { sizeBytes: 1 } }))],
    ['no dataset at all', () => pickContent(envelope({ scrobbles: null, settings: null }))],
  ])('rejects %s as invalid', async (_label, arrange) => {
    arrange();

    await expect(importBackupFile()).resolves.toEqual({ status: 'invalid' });
    expect(backupFiles()).toEqual([]);
    expect(mockFs.has(IMPORT_COPY)).toBe(false);
  });

  it.each([
    ['format version 2', () => pickContent(envelope({}, { formatVersion: 2 }))],
    ['meta v8', () => pickContent(envelope({ version: 8 }))],
  ])('reports %s as newer', async (_label, arrange) => {
    arrange();

    await expect(importBackupFile()).resolves.toEqual({ status: 'newer' });
    expect(backupFiles()).toEqual([]);
  });

  it('refuses a picked file over the size cap without copying it', async () => {
    pickContent(envelope());
    mockSizeOverrides.set(PICKED, 64 * MIB + 1);

    await expect(importBackupFile()).resolves.toEqual({ status: 'tooLarge' });
    expect(mockFs.has(IMPORT_COPY)).toBe(false);
  });

  it('checks the size again on the local copy when the pick reports none', async () => {
    pickContent(envelope());
    mockSizeOverrides.set(PICKED, 0);
    mockSizeOverrides.set(IMPORT_COPY, 64 * MIB + 1);

    await expect(importBackupFile()).resolves.toEqual({ status: 'tooLarge' });
    expect(backupFiles()).toEqual([]);
    expect(mockFs.has(IMPORT_COPY)).toBe(false);
  });

  it('accepts a file at exactly the size cap', async () => {
    pickContent(envelope());
    mockSizeOverrides.set(PICKED, 64 * MIB);

    await expect(importBackupFile()).resolves.toMatchObject({ status: 'imported' });
  });

  it('marks a backup of another username as hidden', async () => {
    pickContent(envelope({ username: 'someoneelse' }));

    await expect(importBackupFile()).resolves.toMatchObject({ status: 'imported', visibility: 'hidden' });
  });

  it('marks a backup of another server as other', async () => {
    pickContent(envelope({ serverUrl: 'https://elsewhere.example.com' }));

    await expect(importBackupFile()).resolves.toMatchObject({ status: 'imported', visibility: 'other' });
  });

  it('matches the server by the primary address', async () => {
    authStore.setState({ serverUrl: 'https://failover.example.com', primaryServerUrl: TEST_SERVER });
    pickContent(envelope());

    await expect(importBackupFile()).resolves.toMatchObject({ status: 'imported', visibility: 'current' });
  });

  it('reports loggedOut without a session, with the identity to prefill', async () => {
    setAuth(null, null);
    pickContent(envelope());

    const result = await importBackupFile();

    expect(result).toMatchObject({
      status: 'imported',
      visibility: 'loggedOut',
      entry: { serverUrl: TEST_SERVER, username: TEST_USER },
    });
  });

  it('never writes outside the backups folder for a stem with a path in it', async () => {
    pickContent(envelope({}, { stem: '../../evil' }));

    const result = await importBackupFile();

    if (result.status !== 'imported') throw new Error('not imported');
    expect(result.entry.stem).toMatch(/^backup-[0-9T-]+-import$/);
    expect(mockWriteLog.every((key) => key.startsWith(`${BACKUPS}/`))).toBe(true);
    expect([...mockFs.keys()].some((key) => key.includes('evil'))).toBe(false);
  });

  it('gives a backup without a stem a fresh one', async () => {
    pickContent(envelope({}, { stem: undefined }));

    const result = await importBackupFile();

    if (result.status !== 'imported') throw new Error('not imported');
    expect(result.entry.stem).toMatch(/^backup-[0-9T-]+-import$/);
  });

  it('skips a backup that is already present and returns the existing entry', async () => {
    pickContent(envelope());
    const first = await importBackupFile();
    const before = new Map(backupFiles().map((key) => [key, mockFs.get(key)]));
    mockWriteLog.length = 0;

    const second = await importBackupFile();

    expect(second).toMatchObject({ status: 'imported', alreadyPresent: true, visibility: 'current' });
    if (first.status !== 'imported' || second.status !== 'imported') throw new Error('not imported');
    expect(second.entry).toEqual(first.entry);
    expect(mockWriteLog).toEqual([]);
    expect(new Map(backupFiles().map((key) => [key, mockFs.get(key)]))).toEqual(before);
  });

  it('writes over a present stem whose backup is not listed', async () => {
    mockFs.set(`${BACKUPS}/backup-2026-01-02T03-04-05-abcd1234.meta.json`, 'broken');
    pickContent(envelope());

    const result = await importBackupFile();

    expect(result).toMatchObject({ status: 'imported', alreadyPresent: false });
    expect(mockFs.get(`${BACKUPS}/backup-2026-01-02T03-04-05-abcd1234.meta.json`)).not.toBe('broken');
  });

  it('records the size each dataset has on this device', async () => {
    pickContent(envelope({ scrobbles: { itemCount: 1, sizeBytes: 999999 } }));

    const result = await importBackupFile();

    if (result.status !== 'imported') throw new Error('not imported');
    const written = mockFs.get(`${BACKUPS}/${result.entry.stem}.scrobbles.gz`)!;
    expect(result.entry.scrobbleSizeBytes).toBe(written.length);
  });

  it('replaces a copy left behind by an import that was killed', async () => {
    mockDirs.add('cache/backup-import');
    mockFs.set(IMPORT_COPY, 'stale');
    pickContent(envelope());

    await expect(importBackupFile()).resolves.toMatchObject({ status: 'imported' });
  });

  it('removes the local copy after a success', async () => {
    pickContent(envelope());

    await importBackupFile();

    expect(mockDirs.has('cache/backup-import')).toBe(true);
    expect(mockFs.has(IMPORT_COPY)).toBe(false);
  });

  it('removes the local copy when writing the backup fails, and passes the error on', async () => {
    pickContent(envelope());
    const original = File.prototype.write;
    File.prototype.write = jest.fn(async () => { throw new Error('disk full'); });
    try {
      await expect(importBackupFile()).rejects.toThrow('disk full');
    } finally {
      File.prototype.write = original;
    }
    expect(mockFs.has(IMPORT_COPY)).toBe(false);
  });
});
