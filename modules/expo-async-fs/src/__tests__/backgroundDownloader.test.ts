/* eslint-disable @typescript-eslint/no-require-imports */

// In-memory file system: uri -> size.
const mockFiles = new Map<string, number>();

jest.mock('expo-file-system', () => {
  // expo-file-system encodes `%` and spaces when it joins a name onto a directory URI.
  const join = (base: string, name: string) =>
    `${base}/${name.replace(/%/g, '%25').replace(/ /g, '%20')}`;
  class MockDirectory {
    uri: string;
    constructor(base: { uri: string }, name: string) {
      this.uri = join(base.uri, name);
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    create() {
      mockFiles.set(this.uri, 0);
    }
  }
  class MockFile {
    uri: string;
    constructor(base: string | { uri: string }, name?: string) {
      this.uri = typeof base === 'string' ? base : join(base.uri, name!);
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    get size() {
      return mockFiles.get(this.uri) ?? 0;
    }
    delete() {
      if (!mockFiles.delete(this.uri)) throw new Error('missing');
    }
    async move(destination: MockFile) {
      mockFiles.set(destination.uri, this.size);
      mockFiles.delete(this.uri);
    }
  }
  return { Directory: MockDirectory, File: MockFile, Paths: { cache: { uri: 'file:///cache' } } };
});

const DIR = 'file:///cache/substreamer-background-downloads';
const HEADERS = { 'User-Agent': 'Substreamer/test' };
const KEY = 'mp3-320';
const OLD_KEY = 'raw-0';

type Bridge = typeof import('../backgroundDownloader');
type MockTask = {
  id: string;
  metadata: Record<string, unknown>;
  state: string;
  start: jest.Mock;
  stop: jest.Mock;
  __progress: (bytes: number, total: number) => void;
  __done: (bytes?: number) => void;
  __fail: (error?: string, code?: number) => void;
};

let bridge: Bridge;
let lib: {
  createDownloadTask: jest.Mock;
  getExistingDownloadTasks: jest.Mock;
  completeHandler: jest.Mock;
  __createMockTask: (params: { id: string; metadata?: Record<string, unknown>; state?: string }) => MockTask;
};
let native: {
  listDirectoryWithSizesAsync: jest.Mock;
  deleteFileAsync: jest.Mock;
  deleteDirectoryAsync: jest.Mock;
};

/** A fresh bridge (module state is per-process) with its own library and native mocks. */
function load(): void {
  jest.isolateModules(() => {
    bridge = require('../backgroundDownloader');
    lib = require('@kesha-antonov/react-native-background-downloader');
    native = require('../ExpoAsyncFsModule').default;
  });
  // The staging directory lists the in-memory files under it, by their on-disk names.
  native.listDirectoryWithSizesAsync.mockImplementation(async (uri: string) =>
    [...mockFiles.entries()]
      .filter(([path]) => path.startsWith(`${uri}/`))
      .map(([path, size]) => ({
        name: decodeURIComponent(path.slice(uri.length + 1)),
        size,
        isDirectory: false,
      })),
  );
  native.deleteFileAsync.mockImplementation(async (uri: string) => mockFiles.delete(uri));
  native.deleteDirectoryAsync.mockImplementation(async (uri: string) => {
    for (const path of [...mockFiles.keys()]) if (path === uri || path.startsWith(`${uri}/`)) mockFiles.delete(path);
    return true;
  });
}

/** The URI of the staging file for `downloadId` under `key`. */
function stagingUri(downloadId: string, key = KEY): string {
  return `${DIR}/${encodeURIComponent(downloadId).replace(/%/g, '%25')}.${key}.download`;
}

function createdTasks(): MockTask[] {
  return lib.createDownloadTask.mock.results.map((result) => result.value as MockTask);
}

function taskFor(downloadId: string): MockTask {
  const task = createdTasks().find((t) => t.id === `substreamer-${downloadId}`);
  if (!task) throw new Error(`no task for ${downloadId}`);
  return task;
}

/** Native finishing a transfer: the staging file appears, then the done event. */
function finish(downloadId: string, bytes = 100, key = KEY): void {
  mockFiles.set(stagingUri(downloadId, key), bytes);
  taskFor(downloadId).__done(bytes);
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  mockFiles.clear();
  load();
});

describe('primeBackgroundDownloads', () => {
  it('starts one task per song with the headers, staging path and metadata', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    const started = await bridge.primeBackgroundDownloads(
      'q1',
      [
        { downloadId: 's1', url: 'https://server/s1' },
        { downloadId: 'redownload:s2', url: 'https://server/s2' },
      ],
      HEADERS,
      KEY,
      10,
    );

    expect(started).toBe(2);
    expect(lib.createDownloadTask).toHaveBeenCalledWith({
      id: 'substreamer-s1',
      url: 'https://server/s1',
      destination: '/cache/substreamer-background-downloads/s1.mp3-320.download',
      headers: HEADERS,
      metadata: { downloadId: 's1', formatKey: KEY },
    });
    // The library takes a plain path, so the encoded id reaches it decoded once.
    expect(lib.createDownloadTask.mock.calls[1][0].destination).toBe(
      '/cache/substreamer-background-downloads/redownload%3As2.mp3-320.download',
    );
    expect(createdTasks().every((task) => task.start.mock.calls.length === 1)).toBe(true);
    expect(bridge.backgroundDownloadCount()).toBe(2);
  });

  it('starts no more than the limit', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    const requests = ['a', 'b', 'c'].map((id) => ({ downloadId: id, url: `u/${id}` }));

    expect(await bridge.primeBackgroundDownloads('q1', requests, HEADERS, KEY, 2)).toBe(2);
    expect(lib.createDownloadTask).toHaveBeenCalledTimes(2);
  });

  it('shares a running transfer between owners, and stops it only when no owner is left', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    const request = [{ downloadId: 's1', url: 'u/s1' }];
    await bridge.primeBackgroundDownloads('album', request, HEADERS, KEY, 10);
    expect(await bridge.primeBackgroundDownloads('playlist', request, HEADERS, KEY, 10)).toBe(0);
    expect(lib.createDownloadTask).toHaveBeenCalledTimes(1);

    bridge.stopBackgroundDownloads('playlist', false);
    expect(taskFor('s1').stop).not.toHaveBeenCalled();

    bridge.stopBackgroundDownloads('album', false);
    expect(taskFor('s1').stop).toHaveBeenCalledTimes(1);
    expect(bridge.backgroundDownloadCount()).toBe(0);
  });

  it('skips a song whose finished staging file is already there', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    mockFiles.set(stagingUri('s1'), 500);

    expect(await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10)).toBe(0);
    expect(lib.createDownloadTask).not.toHaveBeenCalled();
  });

  it('drops requests built for a format that is no longer current', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);

    expect(await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, OLD_KEY, 10)).toBe(0);
    expect(lib.createDownloadTask).not.toHaveBeenCalled();
  });

  it('drops requests when the format changes while the staging directory is read', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    let release!: (entries: never[]) => void;
    native.listDirectoryWithSizesAsync.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));

    const priming = bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);
    await flush();
    void bridge.setBackgroundDownloadFormat(OLD_KEY);
    release([]);

    expect(await priming).toBe(0);
    expect(lib.createDownloadTask).not.toHaveBeenCalled();
  });
});

describe('stopBackgroundDownloads', () => {
  it('keeps the staging file of a finished transfer when asked, and deletes it otherwise', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);
    await bridge.primeBackgroundDownloads('q2', [{ downloadId: 's2', url: 'u' }], HEADERS, KEY, 10);
    finish('s1');
    finish('s2');

    bridge.stopBackgroundDownloads('q1', true);
    bridge.stopBackgroundDownloads('q2', false);

    expect(mockFiles.has(stagingUri('s1'))).toBe(true);
    expect(mockFiles.has(stagingUri('s2'))).toBe(false);
    // A finished task is no longer in the session, so nothing is stopped natively.
    expect(taskFor('s1').stop).not.toHaveBeenCalled();
    expect(bridge.backgroundDownloadCount()).toBe(0);
  });

  it('leaves a transfer the worker is waiting for', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);
    const consuming = bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();

    bridge.stopBackgroundDownloads('q1', false);
    expect(taskFor('s1').stop).not.toHaveBeenCalled();

    finish('s1', 300);
    await expect(consuming).resolves.toEqual({ uri: 'file:///music/s1.tmp', bytes: 300 });
  });
});

describe('consumeBackgroundDownload', () => {
  it('takes a primed transfer once it finishes, moving the staged file and reporting progress', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);
    const progress = jest.fn();
    const subscription = bridge.addBackgroundDownloadProgressListener(progress);

    taskFor('s1').__progress(10, 100);
    expect(progress).not.toHaveBeenCalled();

    const consuming = bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();
    taskFor('s1').__progress(50, 100);
    expect(progress).toHaveBeenCalledWith({ downloadId: 's1', bytesWritten: 50, totalBytes: 100 });

    finish('s1', 100);
    await expect(consuming).resolves.toEqual({ uri: 'file:///music/s1.tmp', bytes: 100 });
    expect(mockFiles.has(stagingUri('s1'))).toBe(false);
    expect(lib.createDownloadTask).toHaveBeenCalledTimes(1);
    expect(bridge.backgroundDownloadCount()).toBe(0);

    subscription.remove();
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's2', url: 'u' }], HEADERS, KEY, 10);
    void bridge.consumeBackgroundDownload('u', 'file:///music/s2.tmp', 's2', HEADERS);
    await flush();
    taskFor('s2').__progress(5, 10);
    expect(progress).toHaveBeenCalledTimes(1);
  });

  it('starts a transfer itself when nothing was primed', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    const consuming = bridge.consumeBackgroundDownload('https://server/s9', 'file:///music/s9.tmp', 's9', HEADERS);
    await flush();

    expect(lib.createDownloadTask).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'substreamer-s9', url: 'https://server/s9', headers: HEADERS }),
    );
    finish('s9', 42);
    await expect(consuming).resolves.toEqual({ uri: 'file:///music/s9.tmp', bytes: 42 });
  });

  it('replaces an existing destination file', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    mockFiles.set(stagingUri('s1'), 70);
    mockFiles.set('file:///music/s1.tmp', 3);

    await expect(bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS))
      .resolves.toEqual({ uri: 'file:///music/s1.tmp', bytes: 70 });
  });

  it('recovers a file staged under the current format while the app was not running', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    mockFiles.set(stagingUri('s1'), 800);

    await expect(bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS))
      .resolves.toEqual({ uri: 'file:///music/s1.tmp', bytes: 800 });
    expect(lib.createDownloadTask).not.toHaveBeenCalled();
  });

  it('ignores a file staged under an earlier format and downloads again', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    mockFiles.set(stagingUri('s1', OLD_KEY), 800);

    const consuming = bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();
    expect(lib.createDownloadTask).toHaveBeenCalledTimes(1);

    finish('s1', 120);
    await expect(consuming).resolves.toEqual({ uri: 'file:///music/s1.tmp', bytes: 120 });
    expect(mockFiles.has(stagingUri('s1', OLD_KEY))).toBe(true);
  });

  it('ignores an empty staged file', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    mockFiles.set(stagingUri('s1'), 0);

    void bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();
    expect(lib.createDownloadTask).toHaveBeenCalledTimes(1);
  });

  it('rejects with the native error of the transfer it waits for', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);
    const consuming = bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();
    taskFor('s1').__fail('timed out', -1001);

    await expect(consuming).rejects.toThrow('timed out (-1001)');
    expect(bridge.backgroundDownloadCount()).toBe(0);
  });

  it('starts a fresh transfer for a primed one that failed before the worker reached it', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);
    const failed = taskFor('s1');
    failed.__fail();

    const consuming = bridge.consumeBackgroundDownload('u2', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();
    expect(lib.createDownloadTask).toHaveBeenCalledTimes(2);
    const fresh = createdTasks()[1];
    expect(fresh).not.toBe(failed);

    mockFiles.set(stagingUri('s1'), 5);
    fresh.__done(5);
    await expect(consuming).resolves.toEqual({ uri: 'file:///music/s1.tmp', bytes: 5 });
  });

  it('rejects when the transfer finished without a staged file', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);
    taskFor('s1').__done(10);

    await expect(bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS))
      .rejects.toThrow('left no file');
    expect(bridge.backgroundDownloadCount()).toBe(0);
  });
});

describe('completeHandler', () => {
  it('is called when a transfer finishes and when it fails', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads(
      'q1',
      [{ downloadId: 's1', url: 'u' }, { downloadId: 's2', url: 'u' }],
      HEADERS,
      KEY,
      10,
    );

    finish('s1');
    taskFor('s2').__fail();

    expect(lib.completeHandler).toHaveBeenCalledWith('substreamer-s1');
    expect(lib.completeHandler).toHaveBeenCalledWith('substreamer-s2');
  });

  it('survives a rejected acknowledgement', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    lib.completeHandler.mockReturnValueOnce(Promise.reject(new Error('no session')));
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);

    finish('s1');
    await flush();
    expect(bridge.backgroundDownloadCount()).toBe(1);
  });
});

describe('setBackgroundDownloadFormat', () => {
  it('stops transfers of another format, fails a waiting worker, and deletes other-format staging files', async () => {
    await bridge.setBackgroundDownloadFormat(OLD_KEY);
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, OLD_KEY, 10);
    const consuming = bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();
    mockFiles.set(stagingUri('s2', OLD_KEY), 10);
    mockFiles.set(stagingUri('s3', KEY), 10);

    await bridge.setBackgroundDownloadFormat(KEY);

    await expect(consuming).rejects.toThrow('stopped');
    expect(taskFor('s1').stop).toHaveBeenCalled();
    expect(mockFiles.has(stagingUri('s2', OLD_KEY))).toBe(false);
    expect(mockFiles.has(stagingUri('s3', KEY))).toBe(true);
    expect(native.deleteFileAsync).toHaveBeenCalledWith(stagingUri('s2', OLD_KEY));
  });
});

describe('resetBackgroundDownloads', () => {
  it('stops every transfer and deletes the staging directory', async () => {
    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10);
    const consuming = bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();
    mockFiles.set(stagingUri('s2'), 10);

    await bridge.resetBackgroundDownloads();

    await expect(consuming).rejects.toThrow('stopped');
    expect(native.deleteDirectoryAsync).toHaveBeenCalledWith(DIR);
    expect(mockFiles.has(stagingUri('s2'))).toBe(false);
    expect(bridge.backgroundDownloadCount()).toBe(0);
  });
});

describe('existing tasks', () => {
  it('re-attaches this app\'s tasks from an earlier launch and lets the worker take them', async () => {
    const running = lib.__createMockTask({
      id: 'substreamer-s1',
      metadata: { downloadId: 's1', formatKey: KEY },
      state: 'DOWNLOADING',
    });
    const paused = lib.__createMockTask({
      id: 'substreamer-s2',
      metadata: { downloadId: 's2', formatKey: KEY },
      state: 'PAUSED',
    });
    const foreign = lib.__createMockTask({ id: 'other-s3', metadata: { downloadId: 's3', formatKey: KEY } });
    const noMetadata = lib.__createMockTask({ id: 'substreamer-s4' });
    lib.getExistingDownloadTasks.mockResolvedValueOnce([running, paused, foreign, noMetadata]);

    await bridge.setBackgroundDownloadFormat(KEY);
    expect(bridge.backgroundDownloadCount()).toBe(1);
    expect(paused.stop).toHaveBeenCalled();

    const consuming = bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS);
    await flush();
    mockFiles.set(stagingUri('s1'), 64);
    running.__done(64);

    await expect(consuming).resolves.toEqual({ uri: 'file:///music/s1.tmp', bytes: 64 });
    expect(lib.createDownloadTask).not.toHaveBeenCalled();
    expect(lib.getExistingDownloadTasks).toHaveBeenCalledTimes(1);
  });

  it('treats a re-attached task that already finished as done', async () => {
    const finished = lib.__createMockTask({
      id: 'substreamer-s1',
      metadata: { downloadId: 's1', formatKey: KEY },
      state: 'DONE',
    });
    lib.getExistingDownloadTasks.mockResolvedValueOnce([finished]);
    mockFiles.set(stagingUri('s1'), 9);

    await bridge.setBackgroundDownloadFormat(KEY);
    await expect(bridge.consumeBackgroundDownload('u', 'file:///music/s1.tmp', 's1', HEADERS))
      .resolves.toEqual({ uri: 'file:///music/s1.tmp', bytes: 9 });
  });

  it('retries the lookup after it failed', async () => {
    lib.getExistingDownloadTasks.mockRejectedValueOnce(new Error('session nil'));

    await bridge.setBackgroundDownloadFormat(KEY);
    await bridge.primeBackgroundDownloads('q1', [], HEADERS, KEY, 10);

    expect(lib.getExistingDownloadTasks).toHaveBeenCalledTimes(2);
  });
});

it('treats an unreadable staging directory as empty', async () => {
  native.listDirectoryWithSizesAsync.mockRejectedValue(new Error('EACCES'));

  await bridge.setBackgroundDownloadFormat(KEY);
  expect(await bridge.primeBackgroundDownloads('q1', [{ downloadId: 's1', url: 'u' }], HEADERS, KEY, 10)).toBe(1);
});
