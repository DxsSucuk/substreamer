/**
 * iOS downloads on the background URLSession of @kesha-antonov/react-native-background-downloader,
 * so a transfer keeps running while the app is suspended.
 *
 * A transfer is either primed ahead of the download worker (with the queue items that need it as
 * its owners) or started by the worker itself. The native side writes the finished file to a
 * staging file; the worker takes it from there through `consumeBackgroundDownload`. A staging
 * file that finished while JS was not running is picked up by name. The name carries the
 * download format, so a file staged under an earlier format is never used.
 */

import {
  completeHandler,
  createDownloadTask,
  getExistingDownloadTasks,
  type DownloadTask,
} from '@kesha-antonov/react-native-background-downloader';
import { Directory, File, Paths } from 'expo-file-system';
import { type EventSubscription } from 'expo-modules-core';

import ExpoAsyncFsModule, { type DirectoryEntry, type DownloadProgressEvent } from './ExpoAsyncFsModule';

const STAGING_DIR_NAME = 'substreamer-background-downloads';
const TASK_ID_PREFIX = 'substreamer-';

export interface BackgroundDownloadRequest {
  downloadId: string;
  url: string;
}

interface Transfer {
  task: DownloadTask;
  formatKey: string;
  /** Queue items that primed this transfer; a transfer started by the worker has none. */
  owners: Set<string>;
  /** Resolves when the staging file is written; rejects on failure or stop. */
  finished: Promise<void>;
  isDone: boolean;
  isConsumed: boolean;
  fail: (error: Error) => void;
}

const transfers = new Map<string, Transfer>();
const progressListeners = new Set<(event: DownloadProgressEvent) => void>();
let currentFormatKey = '';
let attachPromise: Promise<void> | null = null;

function stagingDirectory(): Directory {
  return new Directory(Paths.cache, STAGING_DIR_NAME);
}

function stagingName(downloadId: string, formatKey: string): string {
  return `${encodeURIComponent(downloadId)}.${formatKey}.download`;
}

function stagingFile(downloadId: string, formatKey: string): File {
  return new File(stagingDirectory(), stagingName(downloadId, formatKey));
}

/** The library takes a plain path: it strips `file://` but does not decode the URI. */
function nativePath(file: File): string {
  return decodeURIComponent(file.uri.replace(/^file:\/\//, ''));
}

/** Tell iOS that JS has handled a finished task, so a background launch can end. */
function acknowledge(taskId: string): void {
  // A failed acknowledgement only leaves the system's own timeout to end the launch.
  void Promise.resolve(completeHandler(taskId)).catch(() => undefined);
}

function watch(task: DownloadTask, downloadId: string, formatKey: string): Transfer {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const finished = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // A primed transfer can fail before the worker reaches it; the worker still sees the error.
  finished.catch(() => undefined);

  const transfer: Transfer = {
    task,
    formatKey,
    owners: new Set(),
    finished,
    isDone: false,
    isConsumed: false,
    fail: reject,
  };
  task
    .progress(({ bytesDownloaded, bytesTotal }) => {
      if (!transfer.isConsumed) return;
      for (const listener of progressListeners) {
        listener({ downloadId, bytesWritten: bytesDownloaded, totalBytes: bytesTotal });
      }
    })
    .done(() => {
      transfer.isDone = true;
      acknowledge(task.id);
      resolve();
    })
    .error(({ error, errorCode }) => {
      if (transfers.get(downloadId) === transfer) transfers.delete(downloadId);
      acknowledge(task.id);
      reject(new Error(`${error} (${errorCode})`));
    });
  if (task.state === 'DONE') {
    transfer.isDone = true;
    resolve();
  }
  transfers.set(downloadId, transfer);
  return transfer;
}

/** Re-attach the tasks the session still holds from an earlier launch. Runs once. */
function attachExistingTasks(): Promise<void> {
  attachPromise ??= getExistingDownloadTasks()
    .then((tasks) => {
      for (const task of tasks) {
        const { downloadId, formatKey } = task.metadata;
        if (!task.id.startsWith(TASK_ID_PREFIX)) continue;
        if (typeof downloadId !== 'string' || typeof formatKey !== 'string') continue;
        if (task.state === 'PAUSED') {
          // Nothing resumes it, and a worker waiting for it would wait forever.
          void task.stop().catch(() => undefined);
          continue;
        }
        if (!transfers.has(downloadId)) watch(task, downloadId, formatKey);
      }
    })
    .catch(() => {
      // Without the existing tasks, the worker starts fresh ones; a later call retries.
      attachPromise = null;
    });
  return attachPromise;
}

function start(
  request: BackgroundDownloadRequest,
  headers: Record<string, string>,
  formatKey: string,
): Transfer {
  const dir = stagingDirectory();
  if (!dir.exists) dir.create();
  const task = createDownloadTask({
    id: `${TASK_ID_PREFIX}${request.downloadId}`,
    url: request.url,
    destination: nativePath(stagingFile(request.downloadId, formatKey)),
    headers,
    metadata: { downloadId: request.downloadId, formatKey },
  });
  const transfer = watch(task, request.downloadId, formatKey);
  task.start();
  return transfer;
}

/** Stop a transfer; a worker waiting for it gets an error. A finished one keeps its file when `keepFinished`. */
function stop(downloadId: string, transfer: Transfer, keepFinished: boolean): void {
  if (transfers.get(downloadId) === transfer) transfers.delete(downloadId);
  if (!transfer.isDone) {
    // stop() resolves once native has dropped the task; a failure leaves nothing to undo.
    void transfer.task.stop().catch(() => undefined);
  }
  transfer.fail(new Error(`Background download stopped: ${downloadId}`));
  if (transfer.isDone && !keepFinished) {
    try {
      stagingFile(downloadId, transfer.formatKey).delete();
    } catch { /* already gone */ }
  }
}

async function stagingEntries(): Promise<DirectoryEntry[]> {
  // A missing directory lists as empty; an unreadable one is treated the same.
  return ExpoAsyncFsModule.listDirectoryWithSizesAsync(stagingDirectory().uri).catch(() => []);
}

/**
 * The format downloads are made in, as a key that names staging files. A change stops every
 * transfer of another format and deletes its staging files.
 */
export async function setBackgroundDownloadFormat(formatKey: string): Promise<void> {
  currentFormatKey = formatKey;
  await attachExistingTasks();
  for (const [downloadId, transfer] of transfers) {
    if (transfer.formatKey !== formatKey) stop(downloadId, transfer, false);
  }
  const suffix = `.${formatKey}.download`;
  for (const { name } of await stagingEntries()) {
    if (name.endsWith(suffix)) continue;
    await ExpoAsyncFsModule.deleteFileAsync(new File(stagingDirectory(), name).uri).catch(() => false);
  }
}

/**
 * Start transfers for `requests` on behalf of the queue item `owner`, at most `limit` new ones.
 * A transfer that already runs gains the owner; a song with a finished staging file is skipped.
 * `formatKey` is the format the URLs were built for: after a format change they are dropped.
 * Returns how many transfers were started.
 */
export async function primeBackgroundDownloads(
  owner: string,
  requests: readonly BackgroundDownloadRequest[],
  headers: Record<string, string>,
  formatKey: string,
  limit: number,
): Promise<number> {
  await attachExistingTasks();
  const staged = new Set(
    (await stagingEntries()).filter((entry) => entry.size > 0).map((entry) => entry.name),
  );
  if (formatKey !== currentFormatKey) return 0;
  let started = 0;
  for (const request of requests) {
    const existing = transfers.get(request.downloadId);
    if (existing) {
      existing.owners.add(owner);
      continue;
    }
    if (staged.has(stagingName(request.downloadId, formatKey))) continue;
    if (started >= limit) continue;
    start(request, headers, formatKey).owners.add(owner);
    started++;
  }
  return started;
}

/** Stop the transfers that only `owner` still needs. A transfer the worker waits for is left running. */
export function stopBackgroundDownloads(owner: string, keepFinished: boolean): void {
  for (const [downloadId, transfer] of transfers) {
    if (!transfer.owners.delete(owner)) continue;
    if (transfer.owners.size === 0 && !transfer.isConsumed) stop(downloadId, transfer, keepFinished);
  }
}

/** Stop every transfer, including one the worker waits for, and delete all staging files. */
export async function resetBackgroundDownloads(): Promise<void> {
  await attachExistingTasks();
  for (const [downloadId, transfer] of transfers) stop(downloadId, transfer, false);
  await ExpoAsyncFsModule.deleteDirectoryAsync(stagingDirectory().uri).catch(() => false);
}

/** Transfers started and not yet taken by the worker, finished or not. */
export function backgroundDownloadCount(): number {
  return transfers.size;
}

/**
 * Download `url` to `destinationUri` through the background session: take the primed transfer
 * or the finished staging file for `downloadId`, else start a transfer now and wait for it.
 */
export async function consumeBackgroundDownload(
  url: string,
  destinationUri: string,
  downloadId: string,
  headers: Record<string, string>,
): Promise<{ uri: string; bytes: number }> {
  // Read before any await: the caller built `url` for this format.
  const formatKey = currentFormatKey;
  await attachExistingTasks();
  let transfer = transfers.get(downloadId);
  const staged = stagingFile(downloadId, formatKey);
  if (!transfer && !(staged.exists && (staged.size ?? 0) > 0)) {
    transfer = start({ downloadId, url }, headers, formatKey);
  }

  if (transfer) {
    transfer.isConsumed = true;
    try {
      await transfer.finished;
    } finally {
      if (transfers.get(downloadId) === transfer) transfers.delete(downloadId);
    }
  }

  const source = transfer ? stagingFile(downloadId, transfer.formatKey) : staged;
  if (!source.exists) throw new Error(`Background download left no file: ${downloadId}`);
  const destination = new File(destinationUri);
  if (destination.exists) destination.delete();
  await source.move(destination);
  return { uri: destination.uri, bytes: destination.size ?? 0 };
}

export function addBackgroundDownloadProgressListener(
  listener: (event: DownloadProgressEvent) => void,
): EventSubscription {
  progressListeners.add(listener);
  return { remove: () => progressListeners.delete(listener) } as unknown as EventSubscription;
}
