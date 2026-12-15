/**
 * iOS: hands queued songs to the background download session ahead of the download worker, so
 * they keep transferring while the app is suspended. The worker takes each finished transfer
 * through expo-async-fs's `downloadFileAsyncWithProgress`, which runs the usual checks on it.
 *
 * Transfers are submitted while the app is active, plus a top-up when it turns inactive: iOS
 * treats a transfer started from the background as discretionary. At most `PRIME_WINDOW` songs
 * are in flight, in queue order; with a storage limit set, only the downloading item's.
 */

import {
  backgroundDownloadCount,
  primeBackgroundDownloads,
  resetBackgroundDownloads,
  setBackgroundDownloadFormat,
  stopBackgroundDownloads,
  type BackgroundDownloadRequest,
} from 'expo-async-fs';
import { AppState, Platform } from 'react-native';

import { isLogoutPending } from '../store/logoutPending';
import {
  musicCacheStore,
  whenQueuePayloadWritten,
  type DownloadQueueItem,
  type MusicCacheState,
} from '../store/musicCacheStore';
import { offlineModeStore } from '../store/offlineModeStore';
import { playbackSettingsStore } from '../store/playbackSettingsStore';
import { readDownloadQueueSongsAsync } from '../store/persistence/musicCacheTables';
import { storageLimitStore } from '../store/storageLimitStore';
import { errMessage } from '../utils/errorMessage';
import { getEffectiveBudget } from './storageService';
import { ensureCoverArtAuth, getDownloadStreamUrl, type Child } from './subsonicService';

/** Songs in flight at most, about a 20-album session. */
export const PRIME_WINDOW = 250;

export interface IosBackgroundDownloadOptions {
  /** Whether a queued song still has to be transferred under the current download format. */
  shouldTransfer: (song: Child) => boolean;
  /** Request headers for every transfer. */
  headers: Record<string, string>;
}

let options: IosBackgroundDownloadOptions | null = null;
let unsubscribers: Array<() => void> = [];
/** Per queue item: its songs and the index of the first one not yet handed over. */
const itemProgress = new Map<string, { songs: Child[]; next: number }>();
/** Bumped to make a running fill give up. */
let generation = 0;
let filling = false;
let fillAgain = false;

function formatKey(): string {
  const { downloadFormat, downloadMaxBitRate } = playbackSettingsStore.getState();
  return `${downloadFormat}-${downloadMaxBitRate ?? 0}`;
}

function isPending(item: DownloadQueueItem | undefined): boolean {
  return item?.status === 'queued' || item?.status === 'downloading';
}

function isStillPending(queueId: string): boolean {
  return isPending(musicCacheStore.getState().downloadQueue.find((item) => item.queueId === queueId));
}

function canPrime(): boolean {
  const appState = AppState.currentState;
  return (
    (appState === 'active' || appState === 'inactive') &&
    !offlineModeStore.getState().offlineMode &&
    !storageLimitStore.getState().isStorageFull &&
    !isLogoutPending()
  );
}

async function songsOf(item: DownloadQueueItem): Promise<{ songs: Child[]; next: number }> {
  const known = itemProgress.get(item.queueId);
  if (known) return known;
  await whenQueuePayloadWritten(item.queueId);
  const entry = { songs: await readDownloadQueueSongsAsync(item.queueId), next: 0 };
  if (isStillPending(item.queueId)) itemProgress.set(item.queueId, entry);
  return entry;
}

async function primeWindow(): Promise<void> {
  const gen = generation;
  let room = PRIME_WINDOW - backgroundDownloadCount();
  if (!options || !canPrime() || room <= 0) return;
  const limited = Number.isFinite(getEffectiveBudget());
  const items = musicCacheStore
    .getState()
    .downloadQueue.filter((item) => (limited ? item.status === 'downloading' : isPending(item)));
  if (items.length === 0) return;
  await ensureCoverArtAuth();

  for (const item of items) {
    const entry = await songsOf(item);
    if (gen !== generation || !options || !canPrime() || !isStillPending(item.queueId)) return;
    // Read in the same tick as the URLs, so they agree on the format.
    const key = formatKey();
    const requests: BackgroundDownloadRequest[] = [];
    while (entry.next < entry.songs.length && requests.length < room) {
      const song = entry.songs[entry.next++];
      if (!options.shouldTransfer(song)) continue;
      const url = getDownloadStreamUrl(song.id);
      if (url) requests.push({ downloadId: song.id, url });
    }
    room -= await primeBackgroundDownloads(item.queueId, requests, options.headers, key, room);
    if (gen !== generation || !isStillPending(item.queueId)) {
      // Stopped, reset or removed while these were submitted.
      stopBackgroundDownloads(item.queueId, false);
      return;
    }
    if (room <= 0) return;
  }
}

/** Fill the window; a call while one runs makes it go round again. */
function fill(): void {
  if (!options) return;
  if (filling) {
    fillAgain = true;
    return;
  }
  filling = true;
  void (async () => {
    try {
      do {
        fillAgain = false;
        await primeWindow();
      } while (fillAgain && options);
    } catch (e) {
      // The worker still downloads each song itself; only the head start is lost.
      // eslint-disable-next-line no-console
      console.warn('[iosBackgroundDownloadScheduler] priming failed:', errMessage(e));
    } finally {
      filling = false;
    }
  })();
}

/** Stop what is in flight and forget the progress; finished transfers stay for the worker. */
function park(): void {
  generation++;
  for (const queueId of itemProgress.keys()) stopBackgroundDownloads(queueId, true);
  itemProgress.clear();
}

function onQueueChange(state: MusicCacheState, prev: MusicCacheState): void {
  if (state.downloadQueue === prev.downloadQueue) return;
  const current = new Map(state.downloadQueue.map((item) => [item.queueId, item]));
  for (const item of prev.downloadQueue) {
    if (isPending(item) && !isPending(current.get(item.queueId))) {
      itemProgress.delete(item.queueId);
      stopBackgroundDownloads(item.queueId, false);
    }
  }
  fill();
}

/** Start priming. iOS only; a second call while running does nothing. */
export function startIosBackgroundDownloads(opts: IosBackgroundDownloadOptions): void {
  if (Platform.OS !== 'ios' || options) return;
  options = opts;
  const appStateSubscription = AppState.addEventListener('change', (next) => {
    if (next === 'active' || next === 'inactive') fill();
  });
  unsubscribers = [
    () => appStateSubscription.remove(),
    musicCacheStore.subscribe(onQueueChange),
    offlineModeStore.subscribe((state, prev) => {
      if (state.offlineMode === prev.offlineMode) return;
      if (state.offlineMode) park();
      else fill();
    }),
    storageLimitStore.subscribe((state, prev) => {
      if (state.isStorageFull === prev.isStorageFull) return;
      if (state.isStorageFull) park();
      else fill();
    }),
    playbackSettingsStore.subscribe((state, prev) => {
      if (
        state.downloadFormat === prev.downloadFormat &&
        state.downloadMaxBitRate === prev.downloadMaxBitRate
      ) {
        return;
      }
      generation++;
      itemProgress.clear();
      void setBackgroundDownloadFormat(formatKey()).then(fill);
    }),
  ];
  void setBackgroundDownloadFormat(formatKey()).then(fill);
}

/** Stop every transfer and delete what they staged. Priming carries on for new work. */
export function resetIosBackgroundDownloads(): void {
  if (!options) return;
  generation++;
  itemProgress.clear();
  void resetBackgroundDownloads();
}

/** Stop priming, stop every transfer and delete what they staged (logout). */
export function stopIosBackgroundDownloads(): void {
  resetIosBackgroundDownloads();
  options = null;
  for (const unsubscribe of unsubscribers) unsubscribe();
  unsubscribers = [];
}
