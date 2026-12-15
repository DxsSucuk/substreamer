/**
 * A full-library download across a logout, with the real enqueue path: the album
 * fetch in flight when the user logs out resolves after `resetAllStores` returns, and
 * must queue nothing for the old account.
 */

jest.mock('../persistence/kvStorage', () => require('../persistence/__mocks__/kvStorage'));
jest.mock('../../services/subsonicService');
jest.mock('../../services/playerService', () => ({}));
jest.mock('../../services/moreOptionsService', () => ({}));
jest.mock('../../services/scrobbleService', () => ({}));
jest.mock('../../services/imageCacheService', () => ({
  ensureCached: jest.fn().mockResolvedValue(undefined),
  cacheSongCovers: jest.fn().mockResolvedValue(undefined),
  resolveDisplayImage: jest.fn().mockResolvedValue({ coverArtId: undefined, uri: null, isRemote: false }),
  prefetchCoverArt: jest.fn(),
  teardownImageCache: jest.fn(),
  clearImageCache: jest.fn().mockResolvedValue(0),
}));
const mockFetchAlbum = jest.fn();
jest.mock('../../services/detailFetchService', () => ({
  fetchAlbumDetail: (...args: unknown[]) => mockFetchAlbum(...args),
  fetchPlaylistDetail: jest.fn().mockResolvedValue(null),
}));
// The download files live on disk; everything else in the service runs for real.
jest.mock('../../services/musicCacheService', () => ({
  ...jest.requireActual('../../services/musicCacheService'),
  clearMusicCache: jest.fn().mockResolvedValue(0),
}));

import type { AlbumID3 } from 'subsonic-api';

import * as albumRepository from '../../db/repository/albums';
import { enqueueFullLibraryDownload } from '../../services/fullLibraryDownloadService';
import * as librarySync from '../../services/normalizedLibrarySync';
import { settleDbWrites } from '../../test-utils/settleDbWrites';
import { authStore } from '../authStore';
import { markLogoutPending } from '../logoutPending';
import { musicCacheStore } from '../musicCacheStore';
import { getDb } from '../persistence/db';
import { resetAllStores } from '../resetAllStores';

const album = (id: string): AlbumID3 => ({
  id,
  name: `Album ${id}`,
  song: [{ id: `${id}-t1`, title: 'T', albumId: id, isDir: false, suffix: 'mp3' }],
} as unknown as AlbumID3);

it('queues nothing from an album fetch that resolves after the logout', async () => {
  authStore.setState({ isLoggedIn: true });
  jest.spyOn(librarySync, 'refreshPlaylistLibrary').mockResolvedValueOnce();
  jest.spyOn(albumRepository, 'listAlbumIds').mockResolvedValueOnce(['a1', 'a2']);
  let answer!: (value: AlbumID3) => void;
  mockFetchAlbum.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  mockFetchAlbum.mockImplementation(async (id: string) => album(id));

  const run = enqueueFullLibraryDownload();
  for (let i = 0; i < 20 && mockFetchAlbum.mock.calls.length === 0; i++) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => { setImmediate(r); });
  }
  expect(mockFetchAlbum).toHaveBeenCalledTimes(1);

  markLogoutPending();
  await resetAllStores();
  answer(album('a1'));
  await run;
  await settleDbWrites();

  expect(mockFetchAlbum).toHaveBeenCalledTimes(1);
  expect(musicCacheStore.getState().downloadQueue).toEqual([]);
  expect(getDb()!.getAllSync('SELECT COUNT(*) AS n FROM download_queue')).toEqual([{ n: 0 }]);
});
