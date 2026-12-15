jest.mock('../../store/persistence/kvStorage', () => require('../../store/persistence/__mocks__/kvStorage'));

jest.mock('expo-async-fs', () => ({
  backgroundDownloadCount: jest.fn(),
  primeBackgroundDownloads: jest.fn(),
  resetBackgroundDownloads: jest.fn(() => Promise.resolve()),
  setBackgroundDownloadFormat: jest.fn(() => Promise.resolve()),
  stopBackgroundDownloads: jest.fn(),
}));

jest.mock('../../store/musicCacheStore', () => {
  const { create } = require('zustand');
  return {
    musicCacheStore: create(() => ({ downloadQueue: [] as unknown[] })),
    whenQueuePayloadWritten: jest.fn(() => Promise.resolve()),
  };
});

jest.mock('../../store/persistence/musicCacheTables', () => ({
  readDownloadQueueSongsAsync: jest.fn(),
}));

jest.mock('../storageService', () => ({
  getEffectiveBudget: jest.fn(() => Infinity),
}));

jest.mock('../subsonicService', () => ({
  ensureCoverArtAuth: jest.fn(() => Promise.resolve()),
  getDownloadStreamUrl: jest.fn((id: string) => `https://server/stream/${id}`),
}));

import {
  backgroundDownloadCount,
  primeBackgroundDownloads,
  resetBackgroundDownloads,
  setBackgroundDownloadFormat,
  stopBackgroundDownloads,
  type BackgroundDownloadRequest,
} from 'expo-async-fs';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { markLogoutPending } from '../../store/logoutPending';
import { musicCacheStore } from '../../store/musicCacheStore';
import { offlineModeStore } from '../../store/offlineModeStore';
import { clearKvStorage } from '../../store/persistence';
import { readDownloadQueueSongsAsync } from '../../store/persistence/musicCacheTables';
import { playbackSettingsStore } from '../../store/playbackSettingsStore';
import { storageLimitStore } from '../../store/storageLimitStore';
import {
  PRIME_WINDOW,
  resetIosBackgroundDownloads,
  startIosBackgroundDownloads,
  stopIosBackgroundDownloads,
} from '../iosBackgroundDownloadScheduler';
import { getEffectiveBudget } from '../storageService';
import { ensureCoverArtAuth, getDownloadStreamUrl } from '../subsonicService';

const HEADERS = { 'User-Agent': 'Substreamer/test' };

type Status = 'queued' | 'downloading' | 'complete' | 'error';

function item(queueId: string, status: Status, completedSongs = 0) {
  return { queueId, itemId: queueId, type: 'album', name: queueId, status, totalSongs: 0, completedSongs };
}

function setQueue(...items: ReturnType<typeof item>[]): void {
  musicCacheStore.setState({ downloadQueue: items } as never);
}

/** `count` songs for `queueId`, named `<queueId>-<n>`. */
function songs(queueId: string, count: number) {
  return Array.from({ length: count }, (_, i) => ({ id: `${queueId}-${i}`, title: `${i}` }));
}

const songsByQueue = new Map<string, ReturnType<typeof songs>>();

// The react-native Jest setup leaves `currentState` as a mock function.
function setAppState(state: string): void {
  Object.defineProperty(AppState, 'currentState', { value: state, configurable: true, writable: true });
}

let appStateListener: ((state: AppStateStatus) => void) | null = null;
let appStateRemove: jest.Mock;
/** Transfers the fake bridge holds. */
let inFlight = 0;
const prime = jest.mocked(primeBackgroundDownloads);

/** Ids primed for `owner`, across every call. */
function primedIds(owner?: string): string[] {
  return prime.mock.calls
    .filter(([o]) => owner === undefined || o === owner)
    .flatMap(([, requests]) => (requests as BackgroundDownloadRequest[]).map((r) => r.downloadId));
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
};

const shouldTransfer = jest.fn((_song: unknown) => true);

function start(): void {
  startIosBackgroundDownloads({ shouldTransfer, headers: HEADERS });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, 'OS', 'ios');
  setAppState('active');
  appStateListener = null;
  appStateRemove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (state: AppStateStatus) => void;
    return { remove: appStateRemove } as never;
  });
  inFlight = 0;
  jest.mocked(backgroundDownloadCount).mockImplementation(() => inFlight);
  prime.mockImplementation(async (_owner, requests, _headers, _key, limit) => {
    const started = Math.min(requests.length, limit);
    inFlight += started;
    return started;
  });
  songsByQueue.clear();
  jest.mocked(readDownloadQueueSongsAsync).mockImplementation(
    async (queueId: string) => (songsByQueue.get(queueId) ?? []) as never,
  );
  jest.mocked(getEffectiveBudget).mockReturnValue(Infinity);
  shouldTransfer.mockImplementation(() => true);
  jest.mocked(getDownloadStreamUrl).mockImplementation((id: string) => `https://server/stream/${id}`);
  clearKvStorage();
  offlineModeStore.setState({ offlineMode: false } as never);
  storageLimitStore.setState({ isStorageFull: false });
  playbackSettingsStore.setState({ downloadFormat: 'mp3', downloadMaxBitRate: 320 } as never);
  setQueue();
});

afterEach(() => {
  stopIosBackgroundDownloads();
  jest.restoreAllMocks();
});

describe('priming', () => {
  it('primes the queue on start while active, in order, with the headers and the format key', async () => {
    songsByQueue.set('a', songs('a', 2));
    songsByQueue.set('b', songs('b', 1));
    setQueue(item('a', 'downloading'), item('b', 'queued'), item('c', 'complete'));

    start();
    await flush();

    expect(setBackgroundDownloadFormat).toHaveBeenCalledWith('mp3-320');
    expect(prime).toHaveBeenCalledWith(
      'a',
      [
        { downloadId: 'a-0', url: 'https://server/stream/a-0' },
        { downloadId: 'a-1', url: 'https://server/stream/a-1' },
      ],
      HEADERS,
      'mp3-320',
      PRIME_WINDOW,
    );
    expect(primedIds()).toEqual(['a-0', 'a-1', 'b-0']);
    expect(ensureCoverArtAuth).toHaveBeenCalled();
  });

  it('caps the songs in flight at the window and refills as transfers are taken', async () => {
    songsByQueue.set('a', songs('a', PRIME_WINDOW + 20));
    setQueue(item('a', 'downloading'));

    start();
    await flush();
    expect(primedIds()).toHaveLength(PRIME_WINDOW);

    // The worker takes two finished transfers.
    inFlight -= 2;
    setQueue(item('a', 'downloading', 2));
    await flush();

    expect(primedIds()).toHaveLength(PRIME_WINDOW + 2);
    expect(primedIds().slice(-2)).toEqual([`a-${PRIME_WINDOW}`, `a-${PRIME_WINDOW + 1}`]);
  });

  it('does not prime while the window is full', async () => {
    inFlight = PRIME_WINDOW;
    songsByQueue.set('a', songs('a', 3));
    setQueue(item('a', 'downloading'));

    start();
    await flush();

    expect(prime).not.toHaveBeenCalled();
  });

  it('skips songs that need no transfer and songs without a stream URL', async () => {
    songsByQueue.set('a', songs('a', 3));
    setQueue(item('a', 'downloading'));
    shouldTransfer.mockImplementation((song) => (song as { id: string }).id !== 'a-0');
    jest.mocked(getDownloadStreamUrl).mockImplementation((id: string) => (id === 'a-1' ? null : `u/${id}`));

    start();
    await flush();

    expect(primedIds()).toEqual(['a-2']);
  });

  it('reads an item\'s songs once', async () => {
    songsByQueue.set('a', songs('a', 2));
    setQueue(item('a', 'downloading'));
    start();
    await flush();

    setQueue(item('a', 'downloading', 1));
    await flush();

    expect(readDownloadQueueSongsAsync).toHaveBeenCalledTimes(1);
    expect(primedIds()).toEqual(['a-0', 'a-1']);
  });

  it('primes a queue change that arrives while priming runs', async () => {
    songsByQueue.set('a', songs('a', 1));
    songsByQueue.set('b', songs('b', 1));
    setQueue(item('a', 'downloading'));
    start();
    setQueue(item('a', 'downloading'), item('b', 'queued'));
    await flush();

    expect(primedIds()).toEqual(['a-0', 'b-0']);
  });

  it('with a storage limit, primes only the downloading item', async () => {
    jest.mocked(getEffectiveBudget).mockReturnValue(10 * 1024 ** 3);
    songsByQueue.set('a', songs('a', 1));
    songsByQueue.set('b', songs('b', 1));
    setQueue(item('a', 'downloading'), item('b', 'queued'));

    start();
    await flush();

    expect(primedIds()).toEqual(['a-0']);
  });

  it('does nothing once a logout has begun', async () => {
    markLogoutPending();
    songsByQueue.set('a', songs('a', 1));
    setQueue(item('a', 'downloading'));

    start();
    await flush();

    expect(prime).not.toHaveBeenCalled();
  });

  it('logs a failed priming pass and primes again on the next change', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.mocked(ensureCoverArtAuth).mockRejectedValueOnce(new Error('auth'));
    songsByQueue.set('a', songs('a', 1));
    setQueue(item('a', 'downloading'));

    start();
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('priming failed'), 'auth');
    expect(prime).not.toHaveBeenCalled();

    setQueue(item('a', 'downloading', 0));
    await flush();
    expect(primedIds()).toEqual(['a-0']);
  });
});

describe('app state', () => {
  it('primes nothing in the background, and tops up when the app turns inactive', async () => {
    setAppState('background');
    songsByQueue.set('a', songs('a', 2));
    setQueue(item('a', 'downloading'));
    start();
    await flush();
    expect(prime).not.toHaveBeenCalled();

    setAppState('inactive');
    appStateListener!('inactive');
    await flush();
    expect(primedIds()).toEqual(['a-0', 'a-1']);
  });

  it('does not prime on the background transition or on queue changes while backgrounded', async () => {
    setAppState('background');
    songsByQueue.set('a', songs('a', 2));
    start();
    await flush();

    appStateListener!('background');
    setQueue(item('a', 'downloading'));
    await flush();
    expect(prime).not.toHaveBeenCalled();

    setAppState('active');
    appStateListener!('active');
    await flush();
    expect(primedIds()).toEqual(['a-0', 'a-1']);
  });
});

describe('stopping', () => {
  it('stops an item\'s transfers when it is removed or fails', async () => {
    songsByQueue.set('a', songs('a', 1));
    songsByQueue.set('b', songs('b', 1));
    setQueue(item('a', 'downloading'), item('b', 'queued'));
    start();
    await flush();

    setQueue(item('b', 'error'));

    expect(stopBackgroundDownloads).toHaveBeenCalledWith('a', false);
    expect(stopBackgroundDownloads).toHaveBeenCalledWith('b', false);
  });

  it('stops what an item primed when it was removed while priming ran', async () => {
    songsByQueue.set('a', songs('a', 1));
    setQueue(item('a', 'downloading'));
    let stopsBeforePrimeReturned = -1;
    prime.mockImplementationOnce(async () => {
      // Removed while the bridge was still starting the tasks: the queue's own stop comes too early.
      setQueue();
      stopsBeforePrimeReturned = jest.mocked(stopBackgroundDownloads).mock.calls.length;
      return 1;
    });

    start();
    await flush();

    expect(stopsBeforePrimeReturned).toBe(1);
    expect(stopBackgroundDownloads).toHaveBeenCalledTimes(2);
    expect(stopBackgroundDownloads).toHaveBeenLastCalledWith('a', false);
  });

  it('parks while offline, keeping finished transfers, and primes again from the start once online', async () => {
    songsByQueue.set('a', songs('a', 2));
    setQueue(item('a', 'downloading'));
    start();
    await flush();
    expect(primedIds()).toEqual(['a-0', 'a-1']);

    offlineModeStore.setState({ offlineMode: true } as never);
    expect(stopBackgroundDownloads).toHaveBeenCalledWith('a', true);
    inFlight = 0;
    setQueue(item('a', 'queued'));
    await flush();
    expect(primedIds()).toHaveLength(2);

    offlineModeStore.setState({ offlineMode: false } as never);
    await flush();
    expect(primedIds()).toEqual(['a-0', 'a-1', 'a-0', 'a-1']);
  });

  it('parks when storage is full, and primes again when space frees', async () => {
    songsByQueue.set('a', songs('a', 1));
    setQueue(item('a', 'downloading'));
    start();
    await flush();

    storageLimitStore.setState({ isStorageFull: true });
    expect(stopBackgroundDownloads).toHaveBeenCalledWith('a', true);
    inFlight = 0;
    storageLimitStore.setState({ isStorageFull: true });
    setQueue(item('a', 'queued'));
    await flush();
    expect(primedIds()).toHaveLength(1);

    storageLimitStore.setState({ isStorageFull: false });
    await flush();
    expect(primedIds()).toEqual(['a-0', 'a-0']);
  });
});

describe('format changes', () => {
  it('switches the bridge to the new format and primes again under it', async () => {
    songsByQueue.set('a', songs('a', 2));
    setQueue(item('a', 'downloading'));
    start();
    await flush();
    inFlight = 0;

    playbackSettingsStore.setState({ downloadFormat: 'opus' } as never);
    await flush();

    expect(setBackgroundDownloadFormat).toHaveBeenLastCalledWith('opus-320');
    expect(prime.mock.calls.at(-1)?.[3]).toBe('opus-320');
    expect(primedIds()).toEqual(['a-0', 'a-1', 'a-0', 'a-1']);
  });

  it('ignores settings changes that keep the format', async () => {
    start();
    await flush();
    jest.mocked(setBackgroundDownloadFormat).mockClear();

    playbackSettingsStore.setState({ maxBitRate: 128 } as never);
    await flush();

    expect(setBackgroundDownloadFormat).not.toHaveBeenCalled();
  });

  it('names an uncapped bitrate 0 in the key', async () => {
    playbackSettingsStore.setState({ downloadFormat: 'raw', downloadMaxBitRate: null } as never);
    start();
    await flush();

    expect(setBackgroundDownloadFormat).toHaveBeenCalledWith('raw-0');
  });
});

describe('lifecycle', () => {
  it('reset stops every transfer and keeps priming new work', async () => {
    start();
    await flush();

    resetIosBackgroundDownloads();
    expect(resetBackgroundDownloads).toHaveBeenCalledTimes(1);

    songsByQueue.set('a', songs('a', 1));
    setQueue(item('a', 'downloading'));
    await flush();
    expect(primedIds()).toEqual(['a-0']);
  });

  it('teardown stops every transfer and every subscription', async () => {
    start();
    await flush();

    stopIosBackgroundDownloads();
    expect(resetBackgroundDownloads).toHaveBeenCalledTimes(1);
    expect(appStateRemove).toHaveBeenCalled();

    songsByQueue.set('a', songs('a', 1));
    setQueue(item('a', 'downloading'));
    offlineModeStore.setState({ offlineMode: true } as never);
    playbackSettingsStore.setState({ downloadFormat: 'opus' } as never);
    await flush();
    expect(prime).not.toHaveBeenCalled();
    expect(stopBackgroundDownloads).not.toHaveBeenCalled();
    expect(setBackgroundDownloadFormat).toHaveBeenCalledTimes(1);

    // Stopping again, or resetting while stopped, does nothing.
    stopIosBackgroundDownloads();
    resetIosBackgroundDownloads();
    expect(resetBackgroundDownloads).toHaveBeenCalledTimes(1);
  });

  it('a second start while running does nothing', async () => {
    start();
    start();
    await flush();

    expect(setBackgroundDownloadFormat).toHaveBeenCalledTimes(1);
    expect(AppState.addEventListener).toHaveBeenCalledTimes(1);
  });

  it('never subscribes on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    songsByQueue.set('a', songs('a', 1));

    start();
    setQueue(item('a', 'downloading'));
    await flush();
    stopIosBackgroundDownloads();

    expect(AppState.addEventListener).not.toHaveBeenCalled();
    expect(setBackgroundDownloadFormat).not.toHaveBeenCalled();
    expect(prime).not.toHaveBeenCalled();
    expect(resetBackgroundDownloads).not.toHaveBeenCalled();
  });
});
