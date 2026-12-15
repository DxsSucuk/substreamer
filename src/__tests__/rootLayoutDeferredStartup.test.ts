/**
 * The root layout's post-login startup chain. Only the stages under test are observed;
 * the UI modules that cannot load under Jest are stubbed, since nothing is rendered.
 */

jest.mock('../services/musicCacheService', () => ({
  ...jest.requireActual('../services/musicCacheService'),
  initMusicCache: jest.fn(),
  deferredMusicCacheInit: jest.fn().mockResolvedValue(undefined),
  resumeIfSpaceAvailable: jest.fn(),
}));
jest.mock('../services/imageCacheService', () => ({
  ...jest.requireActual('../services/imageCacheService'),
  initImageCache: jest.fn(),
  deferredImageCacheInit: jest.fn().mockResolvedValue(undefined),
  recoverStalledImageDownloads: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../services/downloadKeepAliveService', () => ({
  requestDownloadKeepAlive: jest.fn(),
}));
jest.mock('../utils/runWhenIdle', () => ({ runWhenIdle: jest.fn() }));
jest.mock('@shopify/flash-list', () => ({}));
jest.mock('react-native-bootsplash', () => ({}));
jest.mock('../hooks/useDownloadBackgroundNotification', () => ({}));
jest.mock('../hooks/useLibrarySyncBackgroundNotification', () => ({}));
jest.mock('../hooks/useMigrationGateBackgroundNotification', () => ({}));

import { runDeferredStartup } from '../app/_layout';
import { deferredMusicCacheInit, resumeIfSpaceAvailable } from '../services/musicCacheService';
import { requestDownloadKeepAlive } from '../services/downloadKeepAliveService';

describe('runDeferredStartup', () => {
  beforeEach(() => {
    jest.mocked(deferredMusicCacheInit).mockClear();
    jest.mocked(resumeIfSpaceAvailable).mockClear();
    jest.mocked(requestDownloadKeepAlive).mockClear();
  });

  it('resumes the download queue once, after the music cache init', async () => {
    await runDeferredStartup(() => false);

    expect(deferredMusicCacheInit).toHaveBeenCalledTimes(1);
    expect(resumeIfSpaceAvailable).toHaveBeenCalledTimes(1);
    expect(jest.mocked(resumeIfSpaceAvailable).mock.invocationCallOrder[0])
      .toBeGreaterThan(jest.mocked(deferredMusicCacheInit).mock.invocationCallOrder[0]);
  });

  it('requests the download keep-alive once, after the queue resumes', async () => {
    await runDeferredStartup(() => false);

    expect(requestDownloadKeepAlive).toHaveBeenCalledTimes(1);
    expect(jest.mocked(requestDownloadKeepAlive).mock.invocationCallOrder[0])
      .toBeGreaterThan(jest.mocked(resumeIfSpaceAvailable).mock.invocationCallOrder[0]);
  });

  it('does not resume the queue when startup is cancelled during the music cache init', async () => {
    let cancelled = false;
    jest.mocked(deferredMusicCacheInit).mockImplementationOnce(async () => { cancelled = true; });

    await runDeferredStartup(() => cancelled);

    expect(resumeIfSpaceAvailable).not.toHaveBeenCalled();
    expect(requestDownloadKeepAlive).not.toHaveBeenCalled();
  });
});
