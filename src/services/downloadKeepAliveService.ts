/**
 * Android download keep-alive: while the download queue has work, a native job (API 34+)
 * or foreground service (API 29-33) keeps the process running with the screen off.
 *
 * The system can refuse a start from the background, so it starts on user actions and
 * foreground returns while the app is visible, never from a store reaction. It stops when the work runs out,
 * on a storage-full pause and on logout. The app's own offline mode does not stop it:
 * the queue resumes under it when the app goes back online.
 */

import { startDownloadKeepAlive, stopDownloadKeepAlive } from 'expo-async-fs';
import { AppState, Platform } from 'react-native';

import i18n from '../i18n/i18n';
import { authStore } from '../store/authStore';
import { fullLibraryDownloadStore } from '../store/fullLibraryDownloadStore';
import { isLogoutPending } from '../store/logoutPending';
import { musicCacheStore, type DownloadQueueItem } from '../store/musicCacheStore';
import { offlineModeStore } from '../store/offlineModeStore';
import { playbackSettingsStore } from '../store/playbackSettingsStore';
import { storageLimitStore } from '../store/storageLimitStore';
import { checkStorageLimit } from './storageService';

/** CD audio bitrate, assumed when downloads are not capped to a bitrate. */
const UNCAPPED_KBPS = 1411;
/** Assumed song length for the transfer estimate. */
const SONG_SECONDS = 300;

let keepAliveRunning = false;
let userEnqueuesInFlight = 0;

function isPending(item: DownloadQueueItem): boolean {
  return item.status === 'queued' || item.status === 'downloading';
}

/** Queued or downloading items, a full-library run, or a user enqueue still fetching. */
function hasWork(): boolean {
  return (
    userEnqueuesInFlight > 0 ||
    fullLibraryDownloadStore.getState().active ||
    musicCacheStore.getState().downloadQueue.some(isPending)
  );
}

/** A rough size of what is left to download, for the system's scheduling. */
export function estimateRemainingBytes(): number {
  const { downloadFormat, downloadMaxBitRate } = playbackSettingsStore.getState();
  const kbps = downloadFormat === 'raw' || downloadMaxBitRate == null ? UNCAPPED_KBPS : downloadMaxBitRate;
  let songs = 0;
  for (const item of musicCacheStore.getState().downloadQueue) {
    if (isPending(item)) songs += item.totalSongs - item.completedSongs;
  }
  return (songs * kbps * 1000 / 8) * SONG_SECONDS;
}

/**
 * Start the keep-alive if there is work the queue can do now. While it runs, the call
 * only refreshes its transfer estimate. Safe to call from anywhere: it does nothing in
 * the background, offline, with storage full, or once a logout has begun.
 */
export function requestDownloadKeepAlive(): void {
  if (Platform.OS !== 'android') return;
  if (AppState.currentState !== 'active') return;
  if (!hasWork()) return;
  if (offlineModeStore.getState().offlineMode) return;
  if (isLogoutPending() || !authStore.getState().isLoggedIn) return;
  if (checkStorageLimit()) return;
  keepAliveRunning = startDownloadKeepAlive(
    i18n.t('downloadsInProgress'),
    i18n.t('downloadsKeepAliveBody'),
    estimateRemainingBytes(),
  );
}

/** Stop the keep-alive if it is running. */
export function endDownloadKeepAlive(): void {
  if (!keepAliveRunning) return;
  keepAliveRunning = false;
  stopDownloadKeepAlive();
}

/**
 * Mark a user-tapped enqueue as started. It counts as work until {@link endUserEnqueue},
 * so the keep-alive starts at the tap, while the app is still visible, rather than after
 * the album or playlist fetch.
 */
export function beginUserEnqueue(): void {
  userEnqueuesInFlight += 1;
  requestDownloadKeepAlive();
}

/**
 * Pair of {@link beginUserEnqueue}, called however the enqueue ended. Stops the keep-alive
 * when nothing is left to do; otherwise refreshes its estimate with what was queued.
 */
export function endUserEnqueue(): void {
  userEnqueuesInFlight -= 1;
  if (hasWork()) requestDownloadKeepAlive();
  else endDownloadKeepAlive();
}

musicCacheStore.subscribe((state, prev) => {
  if (state.downloadQueue === prev.downloadQueue) return;
  if (keepAliveRunning && !hasWork()) endDownloadKeepAlive();
});

// A full-library run can drain the queue between albums; its end is when that stops being work.
fullLibraryDownloadStore.subscribe((state, prev) => {
  if (prev.active && !state.active && !hasWork()) endDownloadKeepAlive();
});

storageLimitStore.subscribe((state, prev) => {
  if (state.isStorageFull && !prev.isStorageFull) endDownloadKeepAlive();
});

export function resetDownloadKeepAliveForTests(): void {
  keepAliveRunning = false;
  userEnqueuesInFlight = 0;
}
