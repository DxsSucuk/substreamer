import { File, Paths } from 'expo-file-system';

import {
  LIBRARY_SYNC_DIAG_FLAG_FILE,
  LIBRARY_SYNC_DIAG_LOG_FILE,
  LIBRARY_SYNC_DIAG_OLD_LOG_FILE,
  flushLibrarySyncLog,
  logLibrarySync,
  setLibrarySyncLogFlag,
} from '../../services/librarySyncLogger';
import { librarySyncDiagnosticsStore } from '../librarySyncDiagnosticsStore';

const file = (name: string) => new File(Paths.document, name);

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

beforeEach(() => {
  for (const name of [LIBRARY_SYNC_DIAG_FLAG_FILE, LIBRARY_SYNC_DIAG_LOG_FILE, LIBRARY_SYNC_DIAG_OLD_LOG_FILE]) {
    if (file(name).exists) file(name).delete();
  }
  setLibrarySyncLogFlag(false);
  librarySyncDiagnosticsStore.setState({ enabled: false, logFileSize: null });
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});

afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  jest.restoreAllMocks();
});

describe('librarySyncDiagnosticsStore', () => {
  describe('setEnabled', () => {
    it('creates the flag file and turns the logger on', async () => {
      await librarySyncDiagnosticsStore.getState().setEnabled(true);

      expect(librarySyncDiagnosticsStore.getState().enabled).toBe(true);
      expect(file(LIBRARY_SYNC_DIAG_FLAG_FILE).exists).toBe(true);
      logLibrarySync('captured');
      await flushLibrarySyncLog();
      expect(await file(LIBRARY_SYNC_DIAG_LOG_FILE).text()).toContain('captured');
    });

    it('stays off, logger included, when the flag write fails', async () => {
      jest.spyOn(File.prototype, 'write').mockRejectedValueOnce(new Error('disk full'));

      await librarySyncDiagnosticsStore.getState().setEnabled(true);
      await new Promise((r) => setTimeout(r, 0));

      expect(unhandled).toEqual([]);
      expect(librarySyncDiagnosticsStore.getState().enabled).toBe(false);
      logLibrarySync('dropped');
      await flushLibrarySyncLog();
      expect(file(LIBRARY_SYNC_DIAG_LOG_FILE).exists).toBe(false);
    });

    it('flushes buffered lines before deleting the flag file', async () => {
      await librarySyncDiagnosticsStore.getState().setEnabled(true);
      logLibrarySync('buffered');

      await librarySyncDiagnosticsStore.getState().setEnabled(false);

      expect(librarySyncDiagnosticsStore.getState().enabled).toBe(false);
      expect(file(LIBRARY_SYNC_DIAG_FLAG_FILE).exists).toBe(false);
      expect(await file(LIBRARY_SYNC_DIAG_LOG_FILE).text()).toContain('buffered');
    });

    it('disables cleanly when the flag file is already absent', async () => {
      await librarySyncDiagnosticsStore.getState().setEnabled(false);

      expect(librarySyncDiagnosticsStore.getState().enabled).toBe(false);
    });
  });

  describe('resetLog', () => {
    it('deletes both log files', async () => {
      file(LIBRARY_SYNC_DIAG_LOG_FILE).writeSync('active');
      file(LIBRARY_SYNC_DIAG_OLD_LOG_FILE).writeSync('rotated');
      librarySyncDiagnosticsStore.setState({ logFileSize: 6 });

      await librarySyncDiagnosticsStore.getState().resetLog();

      expect(file(LIBRARY_SYNC_DIAG_LOG_FILE).exists).toBe(false);
      expect(file(LIBRARY_SYNC_DIAG_OLD_LOG_FILE).exists).toBe(false);
      expect(librarySyncDiagnosticsStore.getState().logFileSize).toBeNull();
    });

    it('handles missing log files', async () => {
      await librarySyncDiagnosticsStore.getState().resetLog();

      expect(librarySyncDiagnosticsStore.getState().logFileSize).toBeNull();
    });
  });

  describe('refreshStatus', () => {
    it('reads the flag and the log size', async () => {
      file(LIBRARY_SYNC_DIAG_FLAG_FILE).writeSync('');
      file(LIBRARY_SYNC_DIAG_LOG_FILE).writeSync('1234');

      await librarySyncDiagnosticsStore.getState().refreshStatus();

      expect(librarySyncDiagnosticsStore.getState().enabled).toBe(true);
      expect(librarySyncDiagnosticsStore.getState().logFileSize).toBe(4);
    });

    it('reports disabled and no size when neither file exists', async () => {
      await librarySyncDiagnosticsStore.getState().refreshStatus();

      expect(librarySyncDiagnosticsStore.getState().enabled).toBe(false);
      expect(librarySyncDiagnosticsStore.getState().logFileSize).toBeNull();
    });
  });
});
