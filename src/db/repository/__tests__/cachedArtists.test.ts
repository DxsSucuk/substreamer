/**
 * Downloaded artists over the real better-sqlite3-backed DB: the set (album artists plus
 * song artists, never featured artists), the partial gate shared by list and detail, the
 * library-first COALESCE, the capture's merge policy and the backfill.
 */
import type { ArtistID3 } from 'subsonic-api';

import { getDb } from '../../../store/persistence/db';
import { ensureNormalizedSchema } from '../../createNormalizedTables';
import { artistSortTitle } from '../../sortKeys';
import { upsertArtistBio, upsertArtists } from '../artists';
import {
  captureCachedArtists,
  getCachedArtistBio,
  getDownloadedArtistBase,
  downloadedSongIdsAmong,
  getDownloadedArtistSongs,
  isDownloadedArtist,
  listDownloadedArtists,
  refreshCachedArtists,
} from '../cachedArtists';

const db = () => getDb()!;

// Children before parents — `cached_item_songs.song_id` has an FK to `cached_songs`.
const TABLES = [
  'cached_item_songs',
  'cached_song_artists',
  'cached_albums',
  'cached_items',
  'cached_songs',
  'cached_artists',
  'artist_bio',
  'artists',
  'albums',
];

beforeAll(() => ensureNormalizedSchema(db()));
beforeEach(() => {
  for (const t of TABLES) db().runSync(`DELETE FROM ${t}`);
});

interface SongSeed {
  id: string;
  artistId?: string | null;
  artist?: string | null;
  srcAlbumId?: string;
  album?: string;
  disc?: number;
  track?: number;
}

const seedSong = (s: SongSeed): void => {
  db().runSync(
    'INSERT OR IGNORE INTO cached_songs (song_id, album_id, src_album_id, suffix, bytes, ' +
      'format_captured_at, downloaded_at, title, duration, artist_id, artist, album, ' +
      'disc_number, track) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      s.id, s.srcAlbumId ?? 'dir', s.srcAlbumId ?? null, 'mp3', 1, 0, 0, `T ${s.id}`, 100,
      s.artistId ?? null, s.artist ?? null, s.album ?? null, s.disc ?? 1, s.track ?? 1,
    ],
  );
};

/** An item holding `songs`. An album item with fewer songs than `expected` is PARTIAL. */
const seedItem = (
  itemId: string,
  type: 'album' | 'playlist' | 'song' | 'favorites',
  songs: SongSeed[],
  expected = songs.length,
): void => {
  db().runSync(
    'INSERT INTO cached_items (item_id, type, name, expected_song_count, last_sync_at, ' +
      'downloaded_at) VALUES (?, ?, ?, ?, 0, 0)',
    [itemId, type, `Item ${itemId}`, expected],
  );
  songs.forEach((s, i) => {
    seedSong(s);
    db().runSync('INSERT INTO cached_item_songs (item_id, position, song_id) VALUES (?, ?, ?)', [
      itemId, i + 1, s.id,
    ]);
  });
};

const seedAlbumMeta = (
  itemId: string,
  artistId: string | null,
  artist: string | null,
  extra: { year?: number; sortTitle?: string; coverArt?: string } = {},
): void => {
  db().runSync(
    'INSERT INTO cached_albums (item_id, name, artist_id, artist, year, sort_title, cover_art) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      itemId, `Album ${itemId}`, artistId, artist, extra.year ?? null,
      extra.sortTitle ?? `album ${itemId}`, extra.coverArt ?? null,
    ],
  );
};

const seedCachedArtist = (
  id: string,
  name: string | null,
  extra: { cover?: string; bio?: string; sortTitle?: string } = {},
): void => {
  db().runSync(
    'INSERT INTO cached_artists (artist_id, name, sort_title, cover_art, biography) ' +
      'VALUES (?, ?, ?, ?, ?)',
    [id, name, extra.sortTitle ?? name?.toLowerCase() ?? null, extra.cover ?? null, extra.bio ?? null],
  );
};

const libArtist = (id: string, name: string, extra: Partial<ArtistID3> = {}): ArtistID3 => ({
  id, name, albumCount: 1, ...extra,
});

const ids = async (includePartial = false): Promise<string[]> =>
  (await listDownloadedArtists(db(), includePartial)).map((r) => r.id);

describe('the downloaded-artist set', () => {
  it('holds album artists and song artists, never featured artists', async () => {
    seedItem('alb1', 'album', [{ id: 's1', artistId: 'arSong1' }]);
    seedAlbumMeta('alb1', 'arAlbum', 'Album Artist');
    seedItem('pl1', 'playlist', [{ id: 's2', artistId: 'arSong2' }]);
    db().runSync(
      "INSERT INTO cached_song_artists (song_id, pos, artist_id, artist_name) VALUES ('s2', 0, 'arFeat', 'Feat')",
    );
    for (const [id, name] of [
      ['arAlbum', 'Album Artist'], ['arSong1', 'Song One'], ['arSong2', 'Song Two'], ['arFeat', 'Feat'],
    ]) seedCachedArtist(id, name);

    expect(await ids()).toEqual(['arAlbum', 'arSong1', 'arSong2']);
    expect(await isDownloadedArtist(db(), 'arFeat', true)).toBe(false);
    expect(await getDownloadedArtistBase(db(), 'arFeat', true)).toBeNull();
  });

  it('applies the partial gate identically to the list, the detail albums and the detail songs', async () => {
    // A partial album (1 of 2) by arP, whose only song is also by arP.
    seedItem('albP', 'album', [{ id: 'p1', artistId: 'arP', srcAlbumId: 'albP' }], 2);
    seedAlbumMeta('albP', 'arP', 'Partial Artist');
    // A complete album by arP too, so the artist stays in the set with the gate on.
    seedItem('albC', 'album', [{ id: 'c1', artistId: 'arP', srcAlbumId: 'albC' }]);
    seedAlbumMeta('albC', 'arP', 'Partial Artist');
    // An artist known only through the partial album.
    seedItem('albQ', 'album', [{ id: 'q1', artistId: 'arQ', srcAlbumId: 'albQ' }], 3);
    seedAlbumMeta('albQ', 'arQ', 'Only Partial');
    seedCachedArtist('arP', 'Partial Artist');
    seedCachedArtist('arQ', 'Only Partial');

    expect(await ids(false)).toEqual(['arP']);
    // "only partial" sorts before "partial artist".
    expect(await ids(true)).toEqual(['arQ', 'arP']);

    const gated = await getDownloadedArtistBase(db(), 'arP', false);
    expect(gated?.albums.map((a) => a.id)).toEqual(['albC']);
    const open = await getDownloadedArtistBase(db(), 'arP', true);
    expect(open?.albums.map((a) => a.id).sort()).toEqual(['albC', 'albP']);

    expect((await getDownloadedArtistSongs(db(), 'arP', 10, false)).map((s) => s.id)).toEqual(['c1']);
    expect((await getDownloadedArtistSongs(db(), 'arP', 10, true)).map((s) => s.id).sort())
      .toEqual(['c1', 'p1']);

    expect(await getDownloadedArtistBase(db(), 'arQ', false)).toBeNull();
    expect(await isDownloadedArtist(db(), 'arQ', false)).toBe(false);
    expect(await isDownloadedArtist(db(), 'arQ', true)).toBe(true);
  });

  it('counts a song in a partial album when a non-album item also holds it', async () => {
    seedItem('albP', 'album', [{ id: 'x1', artistId: 'arX' }], 5);
    seedItem('song:x1', 'song', [{ id: 'x1', artistId: 'arX' }]);
    seedCachedArtist('arX', 'X');

    expect(await ids(false)).toEqual(['arX']);
    expect((await getDownloadedArtistSongs(db(), 'arX', 10, false)).map((s) => s.id)).toEqual(['x1']);
  });

  it('drops an artist once its last download is deleted', async () => {
    seedItem('pl1', 'playlist', [{ id: 's1', artistId: 'ar1' }]);
    seedCachedArtist('ar1', 'One');
    expect(await ids()).toEqual(['ar1']);

    db().runSync("DELETE FROM cached_items WHERE item_id = 'pl1'");

    expect(await ids()).toEqual([]);
    expect(await getDownloadedArtistBase(db(), 'ar1', true)).toBeNull();
  });
});

describe('display fields', () => {
  it('prefers the library row and falls back to the captured one', async () => {
    seedItem('pl1', 'playlist', [
      { id: 's1', artistId: 'arLib' },
      { id: 's2', artistId: 'arCap' },
    ]);
    await upsertArtists(db(), [libArtist('arLib', 'Zed Library', { coverArt: 'ar-lib' })]);
    seedCachedArtist('arLib', 'Aaa Stale', { cover: 'ar-stale' });
    seedCachedArtist('arCap', 'Middle Captured', { cover: 'ar-cap' });

    const rows = await listDownloadedArtists(db(), false);

    // Ordered by the resolved sort title: "middle captured" before "zed library".
    expect(rows.map((r) => [r.id, r.name, r.cover_art])).toEqual([
      ['arCap', 'Middle Captured', 'ar-cap'],
      ['arLib', 'Zed Library', 'ar-lib'],
    ]);
    const base = await getDownloadedArtistBase(db(), 'arLib', false);
    expect(base?.artist).toMatchObject({ id: 'arLib', name: 'Zed Library', coverArt: 'ar-lib' });
  });

  it('takes the library album count, else counts the gated downloaded albums', async () => {
    seedItem('l1', 'album', [{ id: 's1', artistId: 'arLib' }]);
    seedAlbumMeta('l1', 'arLib', 'Lib');
    await upsertArtists(db(), [libArtist('arLib', 'Lib', { albumCount: 7 })]);
    seedItem('c1', 'album', [{ id: 's2', artistId: 'arCap' }]);
    seedAlbumMeta('c1', 'arCap', 'Cap');
    seedItem('c2', 'album', [{ id: 's3', artistId: 'arCap' }], 4); // partial
    seedAlbumMeta('c2', 'arCap', 'Cap');
    seedItem('pl1', 'playlist', [{ id: 's4', artistId: 'arSong' }]);
    seedCachedArtist('arCap', 'Cap');
    seedCachedArtist('arSong', 'Song');

    const counts = async (includePartial: boolean) =>
      (await listDownloadedArtists(db(), includePartial)).map((r) => [r.id, r.album_count]);
    expect(await counts(false)).toEqual([['arCap', 1], ['arLib', 7], ['arSong', 0]]);
    expect(await counts(true)).toEqual([['arCap', 2], ['arLib', 7], ['arSong', 0]]);
    expect((await getDownloadedArtistBase(db(), 'arCap', true))?.artist.albumCount).toBe(2);
  });

  it('hides an artist in the set whose name resolves nowhere', async () => {
    seedItem('pl1', 'playlist', [{ id: 's1', artistId: 'arNone' }]);

    expect(await ids()).toEqual([]);
    expect(await isDownloadedArtist(db(), 'arNone', true)).toBe(false);
    expect(await getDownloadedArtistBase(db(), 'arNone', true)).toBeNull();
  });

  it('lists an artist\'s downloaded albums newest first, from the cached album rows', async () => {
    seedItem('old', 'album', [{ id: 'o1', artistId: 'ar1' }]);
    seedAlbumMeta('old', 'ar1', 'One', { year: 1990, coverArt: 'al-old' });
    seedItem('new', 'album', [{ id: 'n1', artistId: 'ar1' }]);
    seedAlbumMeta('new', 'ar1', 'One', { year: 2020 });
    seedItem('other', 'album', [{ id: 'x1', artistId: 'ar2' }]);
    seedAlbumMeta('other', 'ar2', 'Two');
    seedCachedArtist('ar1', 'One');

    const base = await getDownloadedArtistBase(db(), 'ar1', false);

    expect(base?.albums.map((a) => [a.id, a.year, a.coverArt])).toEqual([
      ['new', 2020, undefined],
      ['old', 1990, 'al-old'],
    ]);
  });

  it('orders an artist\'s songs by album, disc and track, capped at the limit', async () => {
    seedItem('pl1', 'playlist', [
      { id: 'b2', artistId: 'ar1', srcAlbumId: 'albB', album: 'Bravo', disc: 1, track: 2 },
      { id: 'a2', artistId: 'ar1', srcAlbumId: 'albA', album: 'Alpha', disc: 2, track: 1 },
      { id: 'b1', artistId: 'ar1', srcAlbumId: 'albB', album: 'Bravo', disc: 1, track: 1 },
      { id: 'a1', artistId: 'ar1', srcAlbumId: 'albA', album: 'Alpha', disc: 1, track: 9 },
      { id: 'z1', artistId: 'ar2', srcAlbumId: 'albA', album: 'Alpha', disc: 1, track: 1 },
    ]);
    // The library album's sort title wins over the song's album name ("alpha").
    db().runSync("INSERT INTO albums (id, name, sort_title) VALUES ('albB', 'Bravo', 'aaa bravo')");
    seedCachedArtist('ar1', 'One');

    const all = await getDownloadedArtistSongs(db(), 'ar1', 10, false);
    expect(all.map((s) => s.id)).toEqual(['b1', 'b2', 'a1', 'a2']);
    expect(all[0]).toMatchObject({ id: 'b1', album_id: 'albB', title: 'T b1' });

    expect((await getDownloadedArtistSongs(db(), 'ar1', 3, false)).map((s) => s.id))
      .toEqual(['b1', 'b2', 'a1']);
  });

  it('reads the captured biography, null when none was captured', async () => {
    seedCachedArtist('ar1', 'One', { bio: 'Born somewhere.' });
    seedCachedArtist('ar2', 'Two');

    expect(await getCachedArtistBio(db(), 'ar1')).toBe('Born somewhere.');
    expect(await getCachedArtistBio(db(), 'ar2')).toBeNull();
    expect(await getCachedArtistBio(db(), 'missing')).toBeNull();
  });
});

describe('downloadedSongIdsAmong', () => {
  it('keeps the ids that are downloaded songs counting toward the set', async () => {
    seedItem('full', 'album', [{ id: 'f1' }]);
    seedItem('part', 'album', [{ id: 'p1' }, { id: 'p2' }], 3);
    seedItem('song:p2', 'song', [{ id: 'p2' }]); // also held by a non-album item

    const among = async (includePartial: boolean) =>
      [...(await downloadedSongIdsAmong(db(), ['f1', 'p1', 'p2', 'nope'], includePartial))].sort();
    expect(await among(false)).toEqual(['f1', 'p2']);
    expect(await among(true)).toEqual(['f1', 'p1', 'p2']);
  });

  it('answers an empty list without a query', async () => {
    const spy = jest.spyOn(db(), 'getAllAsync');
    expect((await downloadedSongIdsAmong(db(), [], true)).size).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('captureCachedArtists', () => {
  const row = (id: string) =>
    db().getFirstSync<Record<string, unknown>>(
      'SELECT name, sort_name, sort_title, cover_art, biography FROM cached_artists WHERE artist_id = ?',
      [id],
    );

  it('takes name, sort name and cover from the library and the biography from artist_bio', async () => {
    await upsertArtists(db(), [libArtist('ar1', 'The Band', { coverArt: 'ar-1', sortName: 'Band, The' })]);
    await upsertArtistBio(db(), 'ar1', { biography: 'Bio', resolvedMbid: null, checkedAt: null });

    await captureCachedArtists(db(), [{ id: 'ar1', name: 'Fallback' }]);

    expect(row('ar1')).toEqual({
      name: 'The Band',
      sort_name: 'Band, The',
      sort_title: artistSortTitle({ name: 'The Band', sortName: 'Band, The' }),
      cover_art: 'ar-1',
      biography: 'Bio',
    });
  });

  it('falls back to the first named entry when the library has no row', async () => {
    await captureCachedArtists(db(), [
      { id: 'ar1', name: null },
      { id: 'ar1', name: 'The First' },
      { id: 'ar1', name: 'Second' },
      { id: undefined, name: 'No id' },
      { id: '', name: 'Empty id' },
    ]);

    expect(row('ar1')).toEqual({
      name: 'The First',
      sort_name: null,
      sort_title: artistSortTitle({ name: 'The First' }),
      cover_art: null,
      biography: null,
    });
    expect(db().getFirstSync<{ n: number }>('SELECT COUNT(*) AS n FROM cached_artists')?.n).toBe(1);
  });

  it('merges: a column it has no value for keeps the stored one', async () => {
    seedCachedArtist('ar1', 'Known', { cover: 'ar-old', bio: 'Old bio' });

    await captureCachedArtists(db(), [{ id: 'ar1', name: null }]);
    expect(row('ar1')).toMatchObject({ name: 'Known', cover_art: 'ar-old', biography: 'Old bio' });

    await upsertArtists(db(), [libArtist('ar1', 'Renamed', { coverArt: 'ar-new' })]);
    await captureCachedArtists(db(), [{ id: 'ar1', name: null }]);
    expect(row('ar1')).toMatchObject({ name: 'Renamed', cover_art: 'ar-new', biography: 'Old bio' });
  });

  it('does not let a fallback name replace a stored name', async () => {
    await upsertArtists(db(), [libArtist('ar1', 'The Band', { coverArt: 'ar-1' })]);
    await captureCachedArtists(db(), [{ id: 'ar1', name: null }]);
    db().runSync('DELETE FROM artists WHERE id = ?', ['ar1']);

    await captureCachedArtists(db(), [{ id: 'ar1', name: 'The Band feat. Guest' }]);

    expect(row('ar1')).toMatchObject({
      name: 'The Band',
      sort_title: artistSortTitle({ name: 'The Band' }),
      cover_art: 'ar-1',
    });
  });

  it('fills a missing name from the fallback', async () => {
    seedCachedArtist('ar1', null, {});

    await captureCachedArtists(db(), [{ id: 'ar1', name: 'Named Later' }]);

    expect(row('ar1')).toMatchObject({
      name: 'Named Later',
      sort_title: artistSortTitle({ name: 'Named Later' }),
    });
  });

  it('writes nothing for an empty or id-less input', async () => {
    const spy = jest.spyOn(db(), 'runAtomicBatchAsync');
    await captureCachedArtists(db(), []);
    await captureCachedArtists(db(), [{ id: null, name: 'x' }]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('reads no download table: the commit batch for them may not have landed', async () => {
    const handle = db();
    const reads: string[] = [];
    const spies = (['getAllAsync', 'getFirstAsync', 'getAllSync', 'getFirstSync'] as const).map(
      (m) => {
        const original = handle[m].bind(handle) as (...a: unknown[]) => unknown;
        return jest.spyOn(handle, m).mockImplementation(((sql: string, params?: unknown[]) => {
          reads.push(sql);
          return original(sql, params);
        }) as never);
      },
    );
    try {
      await captureCachedArtists(handle, [{ id: 'ar1', name: 'One' }]);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.filter((sql) => /\bcached_/.test(sql))).toEqual([]);
    expect(row('ar1')).toMatchObject({ name: 'One' });
  });
});

describe('refreshCachedArtists', () => {
  const capturedIds = (): string[] =>
    db()
      .getAllSync<{ artist_id: string }>('SELECT artist_id FROM cached_artists ORDER BY artist_id')
      .map((r) => r.artist_id);

  it('captures only artists with no row, preferring the album\'s artist name', async () => {
    seedItem('alb1', 'album', [{ id: 's1', artistId: 'ar1', artist: 'One feat. Two' }]);
    seedAlbumMeta('alb1', 'ar1', 'One');
    seedItem('pl1', 'playlist', [{ id: 's2', artistId: 'ar2', artist: 'Two' }]);
    seedCachedArtist('ar2', 'Two Kept', { cover: 'ar-2' });
    // In the library now, but not re-captured: it already has a row.
    await upsertArtists(db(), [libArtist('ar2', 'Two Library', { coverArt: 'ar-2-new' })]);

    await refreshCachedArtists(db(), { all: false });

    expect(capturedIds()).toEqual(['ar1', 'ar2']);
    expect(await getCachedArtistBio(db(), 'ar1')).toBeNull();
    expect(
      db().getFirstSync<{ name: string }>("SELECT name FROM cached_artists WHERE artist_id = 'ar1'")?.name,
    ).toBe('One');
    expect(
      db().getFirstSync<{ cover_art: string }>("SELECT cover_art FROM cached_artists WHERE artist_id = 'ar2'")
        ?.cover_art,
    ).toBe('ar-2');
  });

  it('re-captures every artist with `all`', async () => {
    seedItem('pl1', 'playlist', [{ id: 's2', artistId: 'ar2', artist: 'Two' }]);
    seedCachedArtist('ar2', 'Two Kept', { cover: 'ar-2' });
    await upsertArtists(db(), [libArtist('ar2', 'Two Library', { coverArt: 'ar-2-new' })]);

    await refreshCachedArtists(db(), { all: true });

    expect(
      db().getFirstSync<{ name: string; cover_art: string }>(
        "SELECT name, cover_art FROM cached_artists WHERE artist_id = 'ar2'",
      ),
    ).toEqual({ name: 'Two Library', cover_art: 'ar-2-new' });
  });

  it('deletes rows for artists no longer downloaded, partials included in the set', async () => {
    seedItem('albP', 'album', [{ id: 'p1', artistId: 'arP' }], 4);
    seedCachedArtist('arP', 'Partial');
    seedCachedArtist('arGone', 'Gone');

    await refreshCachedArtists(db(), { all: false });

    expect(capturedIds()).toEqual(['arP']);
  });
});
