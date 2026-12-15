import { Platform } from 'react-native';

import ExpoAsyncFsModule from '../ExpoAsyncFsModule';
import {
  addBackgroundDownloadProgressListener,
  consumeBackgroundDownload,
} from '../backgroundDownloader';
import {
  listDirectoryAsync,
  getDirectorySizeAsync,
  statAsync,
  existsAsync,
  downloadFileAsyncWithProgress,
  addDownloadProgressListener,
  startDownloadKeepAlive,
  stopDownloadKeepAlive,
} from '../index';

jest.mock('../backgroundDownloader', () => ({
  addBackgroundDownloadProgressListener: jest.fn(),
  consumeBackgroundDownload: jest.fn(),
}));

const mockModule = jest.mocked(ExpoAsyncFsModule);

beforeEach(() => {
  jest.clearAllMocks();
});

describe('listDirectoryAsync', () => {
  it('delegates to native with the given URI', async () => {
    mockModule.listDirectoryAsync.mockResolvedValue(['a.txt', 'b.mp3']);
    const result = await listDirectoryAsync('file:///data/music');

    expect(mockModule.listDirectoryAsync).toHaveBeenCalledWith('file:///data/music');
    expect(result).toEqual(['a.txt', 'b.mp3']);
  });

  it('returns empty array by default', async () => {
    mockModule.listDirectoryAsync.mockResolvedValue([]);
    const result = await listDirectoryAsync('file:///empty');

    expect(result).toEqual([]);
  });

  it('propagates native errors', async () => {
    mockModule.listDirectoryAsync.mockRejectedValue(new Error('Permission denied'));

    await expect(listDirectoryAsync('file:///protected')).rejects.toThrow('Permission denied');
  });
});

describe('getDirectorySizeAsync', () => {
  it('delegates to native with the given URI', async () => {
    mockModule.getDirectorySizeAsync.mockResolvedValue(1024);
    const result = await getDirectorySizeAsync('file:///data/music');

    expect(mockModule.getDirectorySizeAsync).toHaveBeenCalledWith('file:///data/music');
    expect(result).toBe(1024);
  });

  it('returns 0 for empty directory', async () => {
    mockModule.getDirectorySizeAsync.mockResolvedValue(0);
    const result = await getDirectorySizeAsync('file:///empty');

    expect(result).toBe(0);
  });

  it('propagates native errors', async () => {
    mockModule.getDirectorySizeAsync.mockRejectedValue(new Error('Not found'));

    await expect(getDirectorySizeAsync('file:///nonexistent')).rejects.toThrow('Not found');
  });
});

describe('statAsync', () => {
  it('delegates to native and returns the stat result', async () => {
    const expected = { exists: true, size: 2048, isDirectory: false };
    mockModule.statAsync.mockResolvedValue(expected);

    const result = await statAsync('file:///data/cover/600.jpg');

    expect(mockModule.statAsync).toHaveBeenCalledWith('file:///data/cover/600.jpg');
    expect(result).toEqual(expected);
  });

  it('propagates native errors', async () => {
    mockModule.statAsync.mockRejectedValue(new Error('stat failed'));
    await expect(statAsync('file:///x')).rejects.toThrow('stat failed');
  });
});

describe('existsAsync', () => {
  it('resolves true when the path exists', async () => {
    mockModule.statAsync.mockResolvedValue({ exists: true, size: 10, isDirectory: false });
    await expect(existsAsync('file:///present')).resolves.toBe(true);
  });

  it('resolves false when the path is missing', async () => {
    mockModule.statAsync.mockResolvedValue({ exists: false, size: 0, isDirectory: false });
    await expect(existsAsync('file:///gone')).resolves.toBe(false);
  });
});

describe('downloadFileAsyncWithProgress', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('passes url, destinationUri, downloadId and headers to native', async () => {
    const expected = { uri: 'file:///dest/song.mp3', bytes: 5000 };
    mockModule.downloadFileAsyncWithProgress.mockResolvedValue(expected);

    const result = await downloadFileAsyncWithProgress(
      'https://server.com/song.mp3',
      'file:///dest/song.mp3',
      'dl-001',
      { 'User-Agent': 'TestAgent/1' },
    );

    expect(mockModule.downloadFileAsyncWithProgress).toHaveBeenCalledWith(
      'https://server.com/song.mp3',
      'file:///dest/song.mp3',
      'dl-001',
      { 'User-Agent': 'TestAgent/1' },
    );
    expect(result).toEqual(expected);
  });

  it('propagates native errors', async () => {
    mockModule.downloadFileAsyncWithProgress.mockRejectedValue(new Error('Network error'));

    await expect(
      downloadFileAsyncWithProgress('https://fail.com/x', 'file:///dest', 'dl-002', {}),
    ).rejects.toThrow('Network error');
  });

  it('runs on the background download session on iOS', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const expected = { uri: 'file:///dest/song.mp3', bytes: 5000 };
    jest.mocked(consumeBackgroundDownload).mockResolvedValue(expected);

    const result = await downloadFileAsyncWithProgress(
      'https://server.com/song.mp3',
      'file:///dest/song.mp3',
      'dl-001',
      { 'User-Agent': 'TestAgent/1' },
    );

    expect(consumeBackgroundDownload).toHaveBeenCalledWith(
      'https://server.com/song.mp3',
      'file:///dest/song.mp3',
      'dl-001',
      { 'User-Agent': 'TestAgent/1' },
    );
    expect(mockModule.downloadFileAsyncWithProgress).not.toHaveBeenCalled();
    expect(result).toEqual(expected);
  });
});

describe('addDownloadProgressListener', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('subscribes to onDownloadProgress events', () => {
    const listener = jest.fn();
    const mockSubscription = { remove: jest.fn() };
    mockModule.addListener.mockReturnValue(mockSubscription);

    const subscription = addDownloadProgressListener(listener);

    expect(mockModule.addListener).toHaveBeenCalledWith('onDownloadProgress', listener);
    expect(subscription).toBe(mockSubscription);
  });

  it('returns a subscription with remove()', () => {
    const mockRemove = jest.fn();
    mockModule.addListener.mockReturnValue({ remove: mockRemove });

    const subscription = addDownloadProgressListener(jest.fn());
    subscription.remove();

    expect(mockRemove).toHaveBeenCalled();
  });

  it('listens to the background download session on iOS', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const listener = jest.fn();
    const mockSubscription = { remove: jest.fn() };
    jest.mocked(addBackgroundDownloadProgressListener).mockReturnValue(mockSubscription);

    expect(addDownloadProgressListener(listener)).toBe(mockSubscription);
    expect(addBackgroundDownloadProgressListener).toHaveBeenCalledWith(listener);
    expect(mockModule.addListener).not.toHaveBeenCalled();
  });
});

describe('download keep-alive', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('starts natively on Android with the title, body and estimate', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockModule.startDownloadKeepAlive.mockReturnValue(true);

    expect(startDownloadKeepAlive('Title', 'Body', 52_920_000)).toBe(true);
    expect(mockModule.startDownloadKeepAlive).toHaveBeenCalledWith('Title', 'Body', 52_920_000);
  });

  it('returns the native result of a start that failed', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockModule.startDownloadKeepAlive.mockReturnValue(false);

    expect(startDownloadKeepAlive('Title', 'Body', 0)).toBe(false);
  });

  it('stops natively on Android', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    mockModule.stopDownloadKeepAlive.mockReturnValue(true);

    expect(stopDownloadKeepAlive()).toBe(true);
    expect(mockModule.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });

  it('is a no-op returning false on iOS', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');

    expect(startDownloadKeepAlive('Title', 'Body', 1)).toBe(false);
    expect(stopDownloadKeepAlive()).toBe(false);
    expect(mockModule.startDownloadKeepAlive).not.toHaveBeenCalled();
    expect(mockModule.stopDownloadKeepAlive).not.toHaveBeenCalled();
  });
});
