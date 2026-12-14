/**
 * Offline artist detail against the real repository layer and real SQL: the library artist
 * with its albums narrowed to downloads, the downloads' own view of an artist with no library
 * row, top songs narrowed to what is on disk, and the captured biography. Only the network
 * and the image cache are stubbed, and offline they must not be reached at all.
 */
import type { AlbumID3, ArtistID3, Child } from 'subsonic-api';

const mockNetwork = jest.fn();
jest.mock('../subsonicService', () => ({
  ensureCoverArtAuth: () => mockNetwork('ensureCoverArtAuth'),
  getAlbum: () => mockNetwork('getAlbum'),
  getArtist: () => mockNetwork('getArtist'),
  getArtistInfo2: () => mockNetwork('getArtistInfo2'),
  getPlaylist: () => mockNetwork('getPlaylist'),
  getTopSongs: () => mockNetwork('getTopSongs'),
  getVariousArtistsBio: () => 'VA bio',
  isVariousArtists: () => false,
  VARIOUS_ARTISTS_COVER_ART_ID: 'va',
}));
jest.mock('../musicbrainzService', () => ({
  getArtistBiography: () => mockNetwork('getArtistBiography'),
  searchArtistMBID: () => mockNetwork('searchArtistMBID'),
}));
jest.mock('../imageCacheService', () => ({
  ensureCached: () => Promise.resolve(),
  prefetchCoverArt: jest.fn(),
}));
jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

import { ensureNormalizedSchema } from '../../db/createNormalizedTables';
import { upsertAlbums } from '../../db/repository/albums';
import { setArtistTopSongs, upsertArtistBio, upsertArtists } from '../../db/repository/artists';
import { upsertSongs } from '../../db/repository/songs';
import { layoutPreferencesStore } from '../../store/layoutPreferencesStore';
import { offlineModeStore } from '../../store/offlineModeStore';
import { getDb } from '../../store/persistence/db';
import {
  fetchArtistBase,
  fetchArtistBio,
  fetchArtistTopSongs,
  getOfflineArtistBase,
} from '../detailFetchService';

const db = () => getDb()!;

const TABLES = [
  'artist_top_songs',
  'artist_top_songs_state',
  'artist_bio',
  'cached_item_songs',
  'cached_albums',
  'cached_items',
  'cached_songs',
  'cached_artists',
  'songs',
  'albums',
  'artists',
];

/** A downloaded item holding `songIds` (each by `artistId`); an album item with fewer songs
 *  than `expected` is partial. Album items get a `cached_albums` row by `artistId`. */
const seedDownload = (
  itemId: string,
  type: 'album' | 'playlist',
  artistId: string,
  songIds: string[],
  expected = songIds.length,
): void => {
  db().runSync(
    'INSERT INTO cached_items (item_id, type, name, expected_song_count, last_sync_at, ' +
      'downloaded_at) VALUES (?, ?, ?, ?, 0, 0)',
    [itemId, type, `Item ${itemId}`, expected],
  );
  if (type === 'album') {
    db().runSync(
      'INSERT INTO cached_albums (item_id, name, artist_id, artist, sort_title) VALUES (?, ?, ?, ?, ?)',
      [itemId, `Album ${itemId}`, artistId, `Artist ${artistId}`, `album ${itemId}`],
    );
  }
  songIds.forEach((id, i) => {
    db().runSync(
      'INSERT OR IGNORE INTO cached_songs (song_id, album_id, src_album_id, suffix, bytes, ' +
        'format_captured_at, downloaded_at, title, duration, artist_id, artist, album, ' +
        'disc_number, track) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, itemId, itemId, 'mp3', 1, 0, 0, `T ${id}`, 100, artistId, 'A', `Album ${itemId}`, 1, i + 1],
    );
    db().runSync('INSERT INTO cached_item_songs (item_id, position, song_id) VALUES (?, ?, ?)', [
      itemId,
      i + 1,
      id,
    ]);
  });
};

const libArtist = (id: string, name: string): ArtistID3 => ({ id, name, albumCount: 2 });
const libAlbum = (id: string, artistId: string, year: number): AlbumID3 =>
  ({ id, name: `Album ${id}`, artistId, year, songCount: 1, duration: 1, created: new Date(0) }) as AlbumID3;
const libSong = (id: string, artistId: string): Child =>
  ({ id, title: `Song ${id}`, artistId, isDir: false }) as Child;

beforeAll(() => ensureNormalizedSchema(db()));

beforeEach(() => {
  for (const t of TABLES) db().runSync(`DELETE FROM ${t}`);
  mockNetwork.mockReset();
  offlineModeStore.setState({ offlineMode: true });
  layoutPreferencesStore.setState({ includePartialInDownloadedFilter: false, listLength: 20 });
});

afterAll(() => {
  offlineModeStore.setState({ offlineMode: false });
});

describe('fetchArtistBase offline', () => {
  it('keeps the library artist and narrows its albums to the downloaded ones', async () => {
    await upsertArtists(db(), [libArtist('ar1', 'Library Name')]);
    await upsertAlbums(db(), [libAlbum('al1', 'ar1', 2001), libAlbum('al2', 'ar1', 2002)]);
    seedDownload('al1', 'album', 'ar1', ['s1']);

    const base = await fetchArtistBase('ar1');

    expect(base?.artist).toMatchObject({ id: 'ar1', name: 'Library Name', albumCount: 2 });
    expect(base?.albums.map((a) => a.id)).toEqual(['al1']);
    expect(mockNetwork).not.toHaveBeenCalled();
  });

  it('keeps the library artist with no albums when none of its albums is downloaded', async () => {
    await upsertArtists(db(), [libArtist('ar1', 'Library Name')]);
    await upsertAlbums(db(), [libAlbum('al1', 'ar1', 2001)]);
    // Known to the downloads only through a playlist song.
    seedDownload('pl1', 'playlist', 'ar1', ['s1']);

    const base = await getOfflineArtistBase('ar1');

    expect(base?.artist.name).toBe('Library Name');
    expect(base?.albums).toEqual([]);
  });

  it('uses the downloads when the library has no row for the artist', async () => {
    db().runSync(
      "INSERT INTO cached_artists (artist_id, name, sort_title) VALUES ('ar9', 'Captured', 'captured')",
    );
    seedDownload('al9', 'album', 'ar9', ['s9']);

    const base = await fetchArtistBase('ar9');

    expect(base?.artist).toMatchObject({ id: 'ar9', name: 'Captured', albumCount: 1 });
    expect(base?.albums.map((a) => a.id)).toEqual(['al9']);
    expect(mockNetwork).not.toHaveBeenCalled();
  });

  it('is null for an artist neither the library nor the downloads hold', async () => {
    expect(await fetchArtistBase('nobody')).toBeNull();
  });
});

describe('fetchArtistTopSongs offline', () => {
  beforeEach(async () => {
    await upsertArtists(db(), [libArtist('ar1', 'A')]);
  });

  const storeTopSongs = async (ids: string[]): Promise<void> => {
    await upsertSongs(db(), ids.map((id) => libSong(id, 'ar1')));
    await setArtistTopSongs(db(), 'ar1', ids, { listLength: 20 });
  };

  it('narrows the stored top songs to downloaded ones, keeping their order', async () => {
    await storeTopSongs(['t3', 't1', 't2', 't4']);
    seedDownload('al1', 'album', 'ar1', ['t1', 't3']);
    seedDownload('al2', 'album', 'ar1', ['t4'], 3); // partial: does not count

    const top = await fetchArtistTopSongs('ar1');

    expect(top?.songs.map((s) => s.id)).toEqual(['t3', 't1']);
    expect(top?.songCount).toBe(2);
    expect(mockNetwork).not.toHaveBeenCalled();

    layoutPreferencesStore.setState({ includePartialInDownloadedFilter: true });
    expect((await fetchArtistTopSongs('ar1'))?.songs.map((s) => s.id)).toEqual(['t3', 't1', 't4']);
  });

  it("falls back to the artist's downloaded songs when no top-songs list is stored", async () => {
    seedDownload('pl1', 'playlist', 'ar1', ['d2', 'd1']);

    const top = await fetchArtistTopSongs('ar1');

    expect(top?.songs.map((s) => s.id)).toEqual(['d2', 'd1']);
    expect(top).toMatchObject({ retrievedAt: 0, listLength: 20, songCount: 2 });
  });

  it('falls back when none of the stored top songs is downloaded', async () => {
    await storeTopSongs(['t1', 't2']);
    seedDownload('pl1', 'playlist', 'ar1', ['d1']);

    const top = await fetchArtistTopSongs('ar1');

    expect(top?.songs.map((s) => s.id)).toEqual(['d1']);
    expect(top?.songCount).toBe(1);
  });

  it('caps the fallback at the list length', async () => {
    layoutPreferencesStore.setState({ listLength: 2 } as never);
    seedDownload('pl1', 'playlist', 'ar1', ['d1', 'd2', 'd3']);

    expect((await fetchArtistTopSongs('ar1'))?.songs).toHaveLength(2);
  });
});

describe('fetchArtistBio offline', () => {
  beforeEach(async () => {
    await upsertArtists(db(), [libArtist('ar1', 'A')]);
  });

  const captureBio = (bio: string): void => {
    db().runSync(
      "INSERT INTO cached_artists (artist_id, name, biography) VALUES ('ar1', 'A', ?)",
      [bio],
    );
  };

  it('returns the stored bio when there is one', async () => {
    await upsertArtistBio(db(), 'ar1', { biography: 'Stored', resolvedMbid: 'mb', checkedAt: 5 });
    captureBio('Captured');

    expect(await fetchArtistBio('ar1')).toEqual({
      biography: 'Stored',
      resolvedMbid: 'mb',
      checkedAt: 5,
    });
  });

  it('falls back to the captured bio when none is stored', async () => {
    captureBio('Captured');

    expect(await fetchArtistBio('ar1')).toEqual({
      biography: 'Captured',
      resolvedMbid: null,
      checkedAt: null,
    });
    expect(mockNetwork).not.toHaveBeenCalled();
  });

  it('falls back to the captured bio over a stored empty one', async () => {
    await upsertArtistBio(db(), 'ar1', { biography: null, resolvedMbid: 'mb', checkedAt: 5 });
    captureBio('Captured');

    expect(await fetchArtistBio('ar1')).toEqual({
      biography: 'Captured',
      resolvedMbid: 'mb',
      checkedAt: 5,
    });
  });

  it('returns the stored row, or null, when nothing was captured', async () => {
    expect(await fetchArtistBio('ar1')).toBeNull();
    await upsertArtistBio(db(), 'ar1', { biography: null, resolvedMbid: null, checkedAt: 5 });
    expect(await fetchArtistBio('ar1')).toEqual({
      biography: null,
      resolvedMbid: null,
      checkedAt: 5,
    });
  });
});
