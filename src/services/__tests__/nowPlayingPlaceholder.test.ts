const mockFileState = {
  exists: false,
  writes: [] as Array<{ content: string; encoding?: string }>,
  writeError: null as Error | null,
};

jest.mock('expo-file-system', () => {
  class MockFile {
    _name: string;
    constructor(_base: unknown, name: string) {
      this._name = name;
    }
    get exists() {
      return mockFileState.exists;
    }
    get uri() {
      return `file:///doc/${this._name}`;
    }
    // Only writeSync is modelled: the uri is returned at once, so the file must already exist.
    writeSync(content: string, opts?: { encoding?: string }) {
      if (mockFileState.writeError) throw mockFileState.writeError;
      mockFileState.writes.push({ content, encoding: opts?.encoding });
      mockFileState.exists = true;
    }
  }
  return { File: MockFile, Paths: { document: {} } };
});

jest.mock('../nowPlayingPlaceholderData', () => ({
  NOWPLAYING_PLACEHOLDER_JPEG_BASE64: 'QUJD',
}));

import { ensureNowPlayingPlaceholderUri } from '../nowPlayingPlaceholder';

beforeEach(() => {
  mockFileState.exists = false;
  mockFileState.writes = [];
  mockFileState.writeError = null;
});

describe('ensureNowPlayingPlaceholderUri', () => {
  it('writes the placeholder as base64 and returns its file:// uri', () => {
    expect(ensureNowPlayingPlaceholderUri()).toBe('file:///doc/nowplaying-placeholder.jpg');
    // RNQP needs an on-disk file://; the base64 is decoded natively via the write option.
    expect(mockFileState.writes).toEqual([{ content: 'QUJD', encoding: 'base64' }]);
  });

  it('is idempotent — does not re-write when the file already exists', () => {
    mockFileState.exists = true;
    ensureNowPlayingPlaceholderUri();
    expect(mockFileState.writes).toEqual([]);
  });

  it('returns undefined when the write fails, so RNQP uses its own placeholder', () => {
    mockFileState.writeError = new Error('disk full');
    expect(ensureNowPlayingPlaceholderUri()).toBeUndefined();
  });
});
