jest.mock('../../store/persistence/kvStorage', () => require('../../store/persistence/__mocks__/kvStorage'));

jest.mock('../storageService', () => ({
  checkStorageLimit: jest.fn(() => false),
}));

jest.mock('../../store/musicCacheStore', () => {
  const { create } = require('zustand');
  return { musicCacheStore: create(() => ({ downloadQueue: [] as unknown[] })) };
});

jest.mock('../../store/storageLimitStore', () => {
  const { create } = require('zustand');
  return { storageLimitStore: create(() => ({ isStorageFull: false })) };
});

import ExpoAsyncFsModule from 'expo-async-fs/src/ExpoAsyncFsModule';
import { AppState, Platform } from 'react-native';

import { authStore } from '../../store/authStore';
import { fullLibraryDownloadStore } from '../../store/fullLibraryDownloadStore';
import { markLogoutPending } from '../../store/logoutPending';
import { musicCacheStore } from '../../store/musicCacheStore';
import { offlineModeStore } from '../../store/offlineModeStore';
import { clearKvStorage } from '../../store/persistence';
import { playbackSettingsStore } from '../../store/playbackSettingsStore';
import { storageLimitStore } from '../../store/storageLimitStore';
import {
  beginUserEnqueue,
  endDownloadKeepAlive,
  endUserEnqueue,
  estimateRemainingBytes,
  requestDownloadKeepAlive,
  resetDownloadKeepAliveForTests,
} from '../downloadKeepAliveService';
import { checkStorageLimit } from '../storageService';

const native = jest.mocked(ExpoAsyncFsModule);
const SONG_BYTES_UNCAPPED = (1411 * 1000 / 8) * 300;

type Status = 'queued' | 'downloading' | 'complete' | 'error';

function item(queueId: string, status: Status, totalSongs = 10, completedSongs = 0) {
  return { queueId, itemId: queueId, type: 'album', name: queueId, status, totalSongs, completedSongs };
}

// The react-native Jest setup leaves `currentState` as a mock function.
function setAppState(state: string): void {
  Object.defineProperty(AppState, 'currentState', { value: state, configurable: true, writable: true });
}

function setQueue(...items: ReturnType<typeof item>[]): void {
  musicCacheStore.setState({ downloadQueue: items } as never);
}

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  setAppState('active');
  native.startDownloadKeepAlive.mockReset().mockReturnValue(true);
  native.stopDownloadKeepAlive.mockReset().mockReturnValue(true);
  jest.mocked(checkStorageLimit).mockReset().mockReturnValue(false);
  resetDownloadKeepAliveForTests();
  setQueue();
  fullLibraryDownloadStore.getState().finish();
  storageLimitStore.setState({ isStorageFull: false });
  offlineModeStore.setState({ offlineMode: false } as never);
  authStore.setState({ isLoggedIn: true });
  playbackSettingsStore.setState({ downloadFormat: 'raw', downloadMaxBitRate: null } as never);
  clearKvStorage();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('requestDownloadKeepAlive', () => {
  it('starts once with the notification text and the estimate when visible with queued work', () => {
    setQueue(item('a', 'queued', 2));
    requestDownloadKeepAlive();
    expect(native.startDownloadKeepAlive).toHaveBeenCalledTimes(1);
    expect(native.startDownloadKeepAlive).toHaveBeenCalledWith(
      'Downloads in Progress',
      'Downloads continue while the app is in the background.',
      2 * SONG_BYTES_UNCAPPED,
    );
  });

  it('refreshes the estimate when asked again while running', () => {
    setQueue(item('a', 'downloading', 2));
    requestDownloadKeepAlive();
    setQueue(item('a', 'downloading', 2), item('b', 'queued', 3));
    requestDownloadKeepAlive();
    expect(native.startDownloadKeepAlive).toHaveBeenCalledTimes(2);
    expect(native.startDownloadKeepAlive.mock.calls[1][2]).toBe(5 * SONG_BYTES_UNCAPPED);
  });

  it.each([
    ['in the background', () => setAppState('background')],
    ['with no work', () => setQueue(item('a', 'error'), item('b', 'complete'))],
    ['offline', () => offlineModeStore.setState({ offlineMode: true } as never)],
    ['while a logout is pending', () => markLogoutPending()],
    ['once logged out', () => authStore.setState({ isLoggedIn: false })],
    ['with storage full', () => jest.mocked(checkStorageLimit).mockReturnValue(true)],
    ['on iOS', () => jest.replaceProperty(Platform, 'OS', 'ios')],
  ])('does not start %s', (_label, arrange) => {
    setQueue(item('a', 'queued'));
    arrange();
    requestDownloadKeepAlive();
    expect(native.startDownloadKeepAlive).not.toHaveBeenCalled();
  });

  it('leaves the storage flag alone on iOS', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    setQueue(item('a', 'queued'));
    requestDownloadKeepAlive();
    expect(checkStorageLimit).not.toHaveBeenCalled();
  });

  it('reads the storage limit itself rather than a flag that a relaunch resets', () => {
    setQueue(item('a', 'queued'));
    jest.mocked(checkStorageLimit).mockReturnValue(true);
    requestDownloadKeepAlive();
    expect(checkStorageLimit).toHaveBeenCalled();
    expect(native.startDownloadKeepAlive).not.toHaveBeenCalled();
  });
});

describe('stopping', () => {
  it('stops once when the queue drains', () => {
    setQueue(item('a', 'downloading', 1));
    requestDownloadKeepAlive();
    setQueue(item('a', 'complete', 1, 1));
    setQueue();
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });

  it('makes no native call on per-song progress', () => {
    setQueue(item('a', 'downloading', 3));
    requestDownloadKeepAlive();
    setQueue(item('a', 'downloading', 3, 1));
    setQueue(item('a', 'downloading', 3, 2));
    expect(native.startDownloadKeepAlive).toHaveBeenCalledTimes(1);
    expect(native.stopDownloadKeepAlive).not.toHaveBeenCalled();
  });

  it('stops when only errored items are left', () => {
    setQueue(item('a', 'downloading'));
    requestDownloadKeepAlive();
    setQueue(item('a', 'error'));
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });

  it('keeps running while the app is offline with work parked', () => {
    setQueue(item('a', 'downloading'));
    requestDownloadKeepAlive();
    offlineModeStore.setState({ offlineMode: true } as never);
    setQueue(item('a', 'queued'));
    expect(native.stopDownloadKeepAlive).not.toHaveBeenCalled();
  });

  it('stops when storage becomes full', () => {
    setQueue(item('a', 'downloading'));
    requestDownloadKeepAlive();
    storageLimitStore.setState({ isStorageFull: true });
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });

  it('makes no stop call when the start failed', () => {
    native.startDownloadKeepAlive.mockReturnValue(false);
    setQueue(item('a', 'downloading'));
    requestDownloadKeepAlive();
    setQueue();
    endDownloadKeepAlive();
    expect(native.stopDownloadKeepAlive).not.toHaveBeenCalled();
  });

  it('stops once on an explicit end, and not again', () => {
    setQueue(item('a', 'downloading'));
    requestDownloadKeepAlive();
    endDownloadKeepAlive();
    endDownloadKeepAlive();
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });

  it('cannot restart after a logout stopped it', () => {
    setQueue(item('a', 'downloading'));
    requestDownloadKeepAlive();
    markLogoutPending();
    endDownloadKeepAlive();
    requestDownloadKeepAlive();
    beginUserEnqueue();
    expect(native.startDownloadKeepAlive).toHaveBeenCalledTimes(1);
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });
});

describe('a full-library run', () => {
  it('counts as work while it prepares and between albums, and stops once when it ends', () => {
    fullLibraryDownloadStore.getState().start();
    requestDownloadKeepAlive();
    expect(native.startDownloadKeepAlive).toHaveBeenCalledTimes(1);

    setQueue(item('a', 'downloading', 1));
    setQueue();
    expect(native.stopDownloadKeepAlive).not.toHaveBeenCalled();

    fullLibraryDownloadStore.getState().finish();
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });

  it('leaves the keep-alive to the queue when the run ends with work queued', () => {
    fullLibraryDownloadStore.getState().start();
    requestDownloadKeepAlive();
    setQueue(item('a', 'queued'));
    fullLibraryDownloadStore.getState().cancel();
    expect(native.stopDownloadKeepAlive).not.toHaveBeenCalled();
    setQueue();
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });
});

describe('user enqueues', () => {
  it('start at the tap, before anything is queued, and stop if nothing was queued', () => {
    beginUserEnqueue();
    expect(native.startDownloadKeepAlive).toHaveBeenCalledTimes(1);
    endUserEnqueue();
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });

  it('refresh the estimate at the end when something was queued', () => {
    beginUserEnqueue();
    setQueue(item('a', 'queued', 4));
    endUserEnqueue();
    expect(native.startDownloadKeepAlive).toHaveBeenCalledTimes(2);
    expect(native.startDownloadKeepAlive.mock.calls[1][2]).toBe(4 * SONG_BYTES_UNCAPPED);
    expect(native.stopDownloadKeepAlive).not.toHaveBeenCalled();
  });

  it('keep it running while another enqueue is still fetching', () => {
    beginUserEnqueue();
    beginUserEnqueue();
    endUserEnqueue();
    expect(native.stopDownloadKeepAlive).not.toHaveBeenCalled();
    endUserEnqueue();
    expect(native.stopDownloadKeepAlive).toHaveBeenCalledTimes(1);
  });

  it('count as work against a queue change during the fetch', () => {
    beginUserEnqueue();
    setQueue(item('x', 'error'));
    expect(native.stopDownloadKeepAlive).not.toHaveBeenCalled();
  });
});

describe('estimateRemainingBytes', () => {
  it('sums the songs left in queued and downloading items at the uncapped rate', () => {
    setQueue(item('a', 'downloading', 10, 4), item('b', 'queued', 2), item('c', 'error', 50));
    expect(estimateRemainingBytes()).toBe(8 * SONG_BYTES_UNCAPPED);
  });

  it('uses the download bitrate cap when transcoding', () => {
    playbackSettingsStore.setState({ downloadFormat: 'mp3', downloadMaxBitRate: 320 } as never);
    setQueue(item('a', 'queued', 1));
    expect(estimateRemainingBytes()).toBe((320 * 1000 / 8) * 300);
  });

  it('assumes the uncapped rate when transcoding without a cap', () => {
    playbackSettingsStore.setState({ downloadFormat: 'mp3', downloadMaxBitRate: null } as never);
    setQueue(item('a', 'queued', 1));
    expect(estimateRemainingBytes()).toBe(SONG_BYTES_UNCAPPED);
  });

  it('is zero for an empty queue', () => {
    expect(estimateRemainingBytes()).toBe(0);
  });
});
