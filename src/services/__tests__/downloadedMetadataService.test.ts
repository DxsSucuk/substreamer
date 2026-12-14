/**
 * downloadedMetadataService — the re-cache pass that repairs downloaded items'
 * detail (album/playlist). The key contract is the RETURN SHAPE
 * `{ attempted, remaining }`, measured from actual store presence after the
 * pass — the backfill trigger uses `remaining` to resume-until-complete without
 * looping forever, so it must be exact for progress / no-progress / already-
 * cached cases. `runPool` is exercised for real (a pure util).
 *
 * State objects are `mock`-prefixed so jest.mock factories may close over them.
 */

const mockOfflineState = { offlineMode: false };
const mockRefreshState = {
  active: false,
  start: jest.fn(),
  tick: jest.fn(),
  finish: jest.fn(),
};
const mockUpsertCachedItem = jest.fn();
const mockAlbumTokens = new Map<string, string>();
const mockCacheState = {
  upsertCachedItem: (item: unknown) => mockUpsertCachedItem(item),
  cachedItems: {} as Record<
    string,
    { type: string; parentAlbumId?: string; songIds?: string[]; coverArtId?: string }
  >,
  cachedSongs: {} as Record<
    string,
    { id: string; albumId?: string | null; srcAlbumId?: string; title?: string; artist?: string }
  >,
};
const mockAlbumState = { albums: {} as Record<string, unknown> };
const mockPlaylistState = { playlists: {} as Record<string, unknown> };

// A fetch populates the store (success) unless the id is flagged to fail —
// mirroring `fetchAlbum` resolving null on a timeout/error without throwing.
const mockFailIds = new Set<string>();
const mockFetchAlbum = jest.fn(async (id: string, _opts?: { prefetchCovers?: boolean }) => {
  if (!mockFailIds.has(id)) mockAlbumState.albums[id] = { id, song: [] };
  return mockAlbumState.albums[id] ?? null;
});
const mockFetchPlaylist = jest.fn(async (id: string, _opts?: { prefetchCovers?: boolean }) => {
  if (!mockFailIds.has(id)) mockPlaylistState.playlists[id] = { id, entry: [] };
  return mockPlaylistState.playlists[id] ?? null;
});

jest.mock('../../store/offlineModeStore', () => ({
  offlineModeStore: { getState: () => mockOfflineState },
}));
jest.mock('../../store/downloadedMetadataRefreshStore', () => ({
  downloadedMetadataRefreshStore: { getState: () => mockRefreshState },
}));
jest.mock('../../store/musicCacheStore', () => ({
  musicCacheStore: { getState: () => mockCacheState },
}));
// The service now fetches detail via the shared normalized detailFetchService; the mocks
// delegate to the same fetch fns (and mocking this module keeps imageCacheService's
// module-level offline subscription out of the test graph).
jest.mock('../detailFetchService', () => ({
  fetchAlbumDetail: (id: string, opts?: { prefetchCovers?: boolean }) => mockFetchAlbum(id, opts),
  fetchPlaylistDetail: (id: string, opts?: { prefetchCovers?: boolean }) => mockFetchPlaylist(id, opts),
}));

const mockQueueLyricsPrefetch = jest.fn((_songs: unknown[]) => Promise.resolve());
jest.mock('../lyricsPrefetchService', () => ({
  queueLyricsPrefetch: (songs: unknown[]) => mockQueueLyricsPrefetch(songs),
}));

const mockDbHandle: { value: unknown } = { value: {} };
jest.mock('../../store/persistence/db', () => ({ getDb: () => mockDbHandle.value }));
const mockRefreshCachedArtists = jest.fn(async (_db: unknown, _opts: { all: boolean }) => {});
jest.mock('../../db/repository/cachedArtists', () => ({
  refreshCachedArtists: (db: unknown, opts: { all: boolean }) => mockRefreshCachedArtists(db, opts),
}));

// The normalized presence checks derive from the same album/playlist state the fetch
// mocks populate, so the "has detail cached" gate + remaining-count behave as before.
jest.mock('../../db/repository/songs', () => ({
  albumIdsWithSongs: jest.fn(
    async (_db: unknown, ids: string[]) => new Set(ids.filter((id) => mockAlbumState.albums[id])),
  ),
}));
jest.mock('../../db/repository/coverArt', () => ({
  albumCoverTokens: jest.fn(async (_db: unknown, ids: string[]) =>
    new Map(ids.filter((id) => mockAlbumTokens.has(id)).map((id) => [id, mockAlbumTokens.get(id)!]))),
}));
jest.mock('../../db/repository/playlists', () => ({
  playlistIdsWithSongs: jest.fn(
    async (_db: unknown, ids: string[]) =>
      new Set(ids.filter((id) => mockPlaylistState.playlists[id])),
  ),
}));

import { refreshDownloadedMetadata } from '../downloadedMetadataService';

beforeEach(() => {
  mockOfflineState.offlineMode = false;
  mockRefreshState.active = false;
  mockRefreshState.start.mockClear();
  mockRefreshState.tick.mockClear();
  mockRefreshState.finish.mockClear();
  mockCacheState.cachedItems = {};
  mockCacheState.cachedSongs = {};
  mockAlbumTokens.clear();
  mockUpsertCachedItem.mockClear();
  mockAlbumState.albums = {};
  mockPlaylistState.playlists = {};
  mockFailIds.clear();
  mockFetchAlbum.mockClear();
  mockFetchPlaylist.mockClear();
  mockDbHandle.value = {};
  mockRefreshCachedArtists.mockReset();
  mockQueueLyricsPrefetch.mockClear();
});

describe('refreshDownloadedMetadata — outcome shape', () => {
  it('no-op {0,0} when offline (never fetches)', async () => {
    mockOfflineState.offlineMode = true;
    mockCacheState.cachedItems = { a1: { type: 'album' } };
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    expect(out).toEqual({ attempted: 0, remaining: 0 });
    expect(mockFetchAlbum).not.toHaveBeenCalled();
  });

  it('no-op {0,0} when a refresh is already active', async () => {
    mockRefreshState.active = true;
    mockCacheState.cachedItems = { a1: { type: 'album' } };
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    expect(out).toEqual({ attempted: 0, remaining: 0 });
    expect(mockFetchAlbum).not.toHaveBeenCalled();
  });

  it('all fetched: remaining 0 (complete)', async () => {
    mockCacheState.cachedItems = {
      a1: { type: 'album' },
      a2: { type: 'album' },
      p1: { type: 'playlist' },
    };
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    expect(out).toEqual({ attempted: 3, remaining: 0 });
    expect(mockFetchAlbum).toHaveBeenCalledTimes(2);
    expect(mockFetchPlaylist).toHaveBeenCalledTimes(1);
  });

  it('partial failure: remaining counts only the still-missing (progress)', async () => {
    mockCacheState.cachedItems = {
      a1: { type: 'album' },
      a2: { type: 'album' },
      p1: { type: 'playlist' },
    };
    mockFailIds.add('a2'); // a2 fetch resolves without populating the store
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    // attempted 3, only a2 still missing → remaining 1, and remaining < attempted
    expect(out).toEqual({ attempted: 3, remaining: 1 });
  });

  it('all fail: remaining === attempted (no progress → caller bounds the loop)', async () => {
    mockCacheState.cachedItems = { a1: { type: 'album' }, a2: { type: 'album' } };
    mockFailIds.add('a1');
    mockFailIds.add('a2');
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    expect(out).toEqual({ attempted: 2, remaining: 2 });
  });

  it('missing mode skips items whose detail is already cached', async () => {
    mockCacheState.cachedItems = { a1: { type: 'album' }, a2: { type: 'album' } };
    mockAlbumState.albums = { a1: { id: 'a1', song: [] } }; // a1 already present
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    expect(out).toEqual({ attempted: 1, remaining: 0 });
    expect(mockFetchAlbum).toHaveBeenCalledTimes(1);
    expect(mockFetchAlbum).toHaveBeenCalledWith('a2', { prefetchCovers: true, force: false });
  });

  it('all mode re-fetches even already-cached detail', async () => {
    mockCacheState.cachedItems = { a1: { type: 'album' } };
    mockAlbumState.albums = { a1: { id: 'a1', song: [] } };
    const out = await refreshDownloadedMetadata({ mode: 'all' });
    expect(out).toEqual({ attempted: 1, remaining: 0 });
    expect(mockFetchAlbum).toHaveBeenCalledTimes(1);
  });

  it('resolves a song item to its parent album', async () => {
    mockCacheState.cachedItems = { s1: { type: 'song', parentAlbumId: 'albX' } };
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    expect(out).toEqual({ attempted: 1, remaining: 0 });
    expect(mockFetchAlbum).toHaveBeenCalledWith('albX', { prefetchCovers: true, force: false });
  });

  it('resolves favorites to parent albums of its songs', async () => {
    mockCacheState.cachedItems = { __starred__: { type: 'favorites', songIds: ['s1', 's2'] } };
    mockCacheState.cachedSongs = {
      s1: { id: 's1', albumId: 'albA' },
      s2: { id: 's2', albumId: 'albB' },
    };
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    expect(out).toEqual({ attempted: 2, remaining: 0 });
    expect(mockFetchAlbum).toHaveBeenCalledWith('albA', { prefetchCovers: true, force: false });
    expect(mockFetchAlbum).toHaveBeenCalledWith('albB', { prefetchCovers: true, force: false });
  });

  it('resolves a favorite to its SERVER album, not the file directory', async () => {
    // `albumId` on a cached song is the file's directory; `srcAlbumId` is the server album.
    mockCacheState.cachedItems = { __starred__: { type: 'favorites', songIds: ['s1', 's2'] } };
    mockCacheState.cachedSongs = {
      s1: { id: 's1', albumId: 'old-dir', srcAlbumId: 'albA' },
      s2: { id: 's2', albumId: '_unknown', srcAlbumId: 'albB' },
    };
    const out = await refreshDownloadedMetadata({ mode: 'missing' });
    expect(out).toEqual({ attempted: 2, remaining: 0 });
    expect(mockFetchAlbum).toHaveBeenCalledWith('albA', { prefetchCovers: true, force: false });
    expect(mockFetchAlbum).toHaveBeenCalledWith('albB', { prefetchCovers: true, force: false });
    expect(mockFetchAlbum).not.toHaveBeenCalledWith('old-dir', expect.anything());
    expect(mockFetchAlbum).not.toHaveBeenCalledWith('_unknown', expect.anything());
  });
});

describe('album item cover repair', () => {
  it("points a partial album that stored a song's cover at the album's own cover", async () => {
    mockAlbumState.albums.albA = { id: 'albA', song: [] }; // detail present: nothing to fetch
    mockCacheState.cachedItems = {
      albA: { type: 'album', songIds: ['s1', 's2'], coverArtId: 'dc-albA:1_x' },
    };
    mockAlbumTokens.set('albA', 'al-albA_h');

    await refreshDownloadedMetadata({ mode: 'missing' });

    expect(mockUpsertCachedItem).toHaveBeenCalledTimes(1);
    expect(mockUpsertCachedItem).toHaveBeenCalledWith(
      expect.objectContaining({ coverArtId: 'al-albA_h', songIds: ['s1', 's2'] }),
    );
  });

  it('leaves correct album items, unknown albums and non-album items alone', async () => {
    mockAlbumState.albums.albA = { id: 'albA', song: [] };
    mockAlbumState.albums.albB = { id: 'albB', song: [] };
    mockCacheState.cachedItems = {
      albA: { type: 'album', coverArtId: 'al-albA_h' },
      albB: { type: 'album', coverArtId: 'dc-albB:1_x' }, // album unknown to the DB
      pl1: { type: 'playlist', coverArtId: 'pl-1' },
    };
    mockAlbumTokens.set('albA', 'al-albA_h');
    mockPlaylistState.playlists.pl1 = { id: 'pl1', entry: [] };

    await refreshDownloadedMetadata({ mode: 'missing' });

    expect(mockUpsertCachedItem).not.toHaveBeenCalled();
  });

  it('repairs offline too: it needs no network', async () => {
    mockOfflineState.offlineMode = true;
    mockCacheState.cachedItems = { albA: { type: 'album', coverArtId: 'mf-1' } };
    mockAlbumTokens.set('albA', 'al-albA_h');

    const out = await refreshDownloadedMetadata({ mode: 'missing' });

    expect(out).toEqual({ attempted: 0, remaining: 0 });
    expect(mockFetchAlbum).not.toHaveBeenCalled();
    expect(mockUpsertCachedItem).toHaveBeenCalledWith(
      expect.objectContaining({ coverArtId: 'al-albA_h' }),
    );
  });
});

describe('downloaded artist re-capture', () => {
  it('re-captures every downloaded artist on each pass, offline too', async () => {
    mockOfflineState.offlineMode = true;

    await refreshDownloadedMetadata({ mode: 'all' });

    expect(mockRefreshCachedArtists).toHaveBeenCalledTimes(1);
    expect(mockRefreshCachedArtists).toHaveBeenCalledWith(mockDbHandle.value, { all: true });
  });

  it('still returns the outcome when the re-capture fails', async () => {
    mockRefreshCachedArtists.mockRejectedValueOnce(new Error('boom'));

    await expect(refreshDownloadedMetadata({ mode: 'missing' })).resolves.toEqual({
      attempted: 0,
      remaining: 0,
    });
  });

  it('does nothing without a database', async () => {
    mockDbHandle.value = null;
    mockCacheState.cachedItems = { albA: { type: 'album', coverArtId: 'mf-1' } };

    await refreshDownloadedMetadata({ mode: 'missing' });

    expect(mockRefreshCachedArtists).not.toHaveBeenCalled();
  });
});

describe('lyrics backfill', () => {
  it('the full refresh queues lyrics for every downloaded song', async () => {
    mockCacheState.cachedSongs = {
      s1: { id: 's1', title: 'One', artist: 'A' },
      s2: { id: 's2', title: 'Two', artist: 'B' },
    };

    await refreshDownloadedMetadata({ mode: 'all' });

    expect(mockQueueLyricsPrefetch).toHaveBeenCalledTimes(1);
    expect(mockQueueLyricsPrefetch).toHaveBeenCalledWith([
      { id: 's1', title: 'One', artist: 'A' },
      { id: 's2', title: 'Two', artist: 'B' },
    ]);
  });

  it('the launch-time "missing" pass queues none', async () => {
    mockCacheState.cachedSongs = { s1: { id: 's1', title: 'One', artist: 'A' } };

    await refreshDownloadedMetadata({ mode: 'missing' });

    expect(mockQueueLyricsPrefetch).not.toHaveBeenCalled();
  });
});
