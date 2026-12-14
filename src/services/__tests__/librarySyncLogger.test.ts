import { File, Paths } from 'expo-file-system';

import {
  LIBRARY_SYNC_DIAG_FLAG_FILE,
  LIBRARY_SYNC_DIAG_LOG_FILE,
  LIBRARY_SYNC_DIAG_OLD_LOG_FILE,
  flushLibrarySyncLog,
  logLibrarySync,
  readLibrarySyncLogFlag,
  resetLibrarySyncLogFlagForTests,
  setLibrarySyncLogFlag,
} from '../librarySyncLogger';

// eslint-disable-next-line no-var
var mockFiles: Map<string, string>;
let mockWriteError: Error | null = null;
jest.mock('expo-file-system', () => {
  mockFiles = new Map<string, string>();
  class MockFile {
    name: string;
    constructor(_dir: unknown, name: string) {
      this.name = name;
    }
    get exists() {
      return mockFiles.has(this.name);
    }
    get size() {
      return mockFiles.get(this.name)?.length ?? 0;
    }
    get uri() {
      return `file:///${this.name}`;
    }
    create() {
      if (!mockFiles.has(this.name)) mockFiles.set(this.name, '');
    }
    // Async like the real API: the write lands a macrotask after the call.
    async write(text: string, opts?: { append?: boolean }) {
      await new Promise((r) => setTimeout(r, 0));
      if (mockWriteError) throw mockWriteError;
      mockFiles.set(this.name, opts?.append ? (mockFiles.get(this.name) ?? '') + text : text);
    }
    writeSync(text: string) {
      mockFiles.set(this.name, text);
    }
    delete() {
      mockFiles.delete(this.name);
    }
    // Like the real API, a move repoints this File at the destination.
    async move(dest: { name: string }) {
      mockFiles.set(dest.name, mockFiles.get(this.name) ?? '');
      mockFiles.delete(this.name);
      this.name = dest.name;
    }
  }
  return { File: MockFile, Paths: { document: '/doc' } };
});

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

beforeEach(() => {
  mockFiles.clear();
  mockWriteError = null;
  setLibrarySyncLogFlag(false);
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});

afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
});

describe('librarySyncLogger', () => {
  it('writes nothing at all when the flag file is absent', async () => {
    readLibrarySyncLogFlag();

    logLibrarySync('album page offset=0');
    await flushLibrarySyncLog();

    expect(mockFiles.has(LIBRARY_SYNC_DIAG_LOG_FILE)).toBe(false);
  });

  it('writes buffered lines once enabled', async () => {
    new File(Paths.document, LIBRARY_SYNC_DIAG_FLAG_FILE).writeSync('');
    readLibrarySyncLogFlag();

    logLibrarySync('run start reason=test');
    logLibrarySync('album page offset=0');
    await flushLibrarySyncLog();

    const text = mockFiles.get(LIBRARY_SYNC_DIAG_LOG_FILE) ?? '';
    expect(text).toContain('run start reason=test');
    expect(text).toContain('album page offset=0');
  });

  it('appends rather than rewriting, so a long sync does not re-move the whole file', async () => {
    new File(Paths.document, LIBRARY_SYNC_DIAG_FLAG_FILE).writeSync('');
    readLibrarySyncLogFlag();

    logLibrarySync('first');
    await flushLibrarySyncLog();
    logLibrarySync('second');
    await flushLibrarySyncLog();

    const text = mockFiles.get(LIBRARY_SYNC_DIAG_LOG_FILE) ?? '';
    expect(text).toContain('first');
    expect(text).toContain('second');
  });

  it('drops buffered lines when logging is switched off', async () => {
    new File(Paths.document, LIBRARY_SYNC_DIAG_FLAG_FILE).writeSync('');
    readLibrarySyncLogFlag();
    logLibrarySync('buffered');

    setLibrarySyncLogFlag(false);
    logLibrarySync('after-off');
    await flushLibrarySyncLog();

    expect(mockFiles.get(LIBRARY_SYNC_DIAG_LOG_FILE) ?? '').not.toContain('after-off');
  });

  it('reports the flag from disk, so a session that never opened Logging still logs', () => {
    expect(readLibrarySyncLogFlag()).toBe(false);
    new File(Paths.document, LIBRARY_SYNC_DIAG_FLAG_FILE).writeSync('');
    expect(readLibrarySyncLogFlag()).toBe(true);
  });

  it('rotates a full log and starts a fresh active log with the new batch', async () => {
    new File(Paths.document, LIBRARY_SYNC_DIAG_FLAG_FILE).writeSync('');
    readLibrarySyncLogFlag();
    const full = 'x'.repeat(4 * 1024 * 1024);
    mockFiles.set(LIBRARY_SYNC_DIAG_LOG_FILE, full);
    mockFiles.set(LIBRARY_SYNC_DIAG_OLD_LOG_FILE, 'older rotation');

    logLibrarySync('after rotation');
    await flushLibrarySyncLog();

    expect(mockFiles.get(LIBRARY_SYNC_DIAG_OLD_LOG_FILE)).toBe(full);
    expect(mockFiles.get(LIBRARY_SYNC_DIAG_LOG_FILE)).toMatch(/^\[[^\]]+\] after rotation\n$/);
  });

  it('swallows a rejected write', async () => {
    new File(Paths.document, LIBRARY_SYNC_DIAG_FLAG_FILE).writeSync('');
    readLibrarySyncLogFlag();
    mockWriteError = new Error('disk full');

    logLibrarySync('lost');
    await flushLibrarySyncLog();
    await new Promise((r) => setTimeout(r, 0));

    expect(unhandled).toEqual([]);
  });
});

describe('logging before any sync run has started', () => {
  // The Navidrome re-key runs during the splash, before the first sync and before the
  // Logging screen mounts. `enabled` defaulted false and only those two read the flag, so
  // the whole pass logged nothing - the one instrument for diagnosing a one-shot
  // irreversible migration on a user's device.
  it('reads the flag on first use rather than dropping the line', async () => {
    mockFiles.clear();
    mockFiles.set(LIBRARY_SYNC_DIAG_FLAG_FILE, '');
    resetLibrarySyncLogFlagForTests();

    logLibrarySync('[reid] map built: 44 ids change');
    await flushLibrarySyncLog();

    expect(mockFiles.get(LIBRARY_SYNC_DIAG_LOG_FILE) ?? '')
      .toContain('[reid] map built: 44 ids change');
  });

  it('still drops the line when the flag file is absent', async () => {
    mockFiles.clear();
    resetLibrarySyncLogFlagForTests();

    logLibrarySync('[reid] should not be written');
    await flushLibrarySyncLog();

    expect(mockFiles.get(LIBRARY_SYNC_DIAG_LOG_FILE) ?? '').toBe('');
  });
});
