/**
 * Downloaded artists: the artists of the music on disk, readable offline.
 *
 * The set is the album artists of downloaded albums plus the track artists of downloaded
 * songs (`cached_albums.artist_id`, `cached_songs.artist_id`), never featured artists.
 * Membership is read live from the download tables, so a deleted download drops out at
 * once. Display fields come from the library `artists` row when there is one, else from
 * `cached_artists`, which the download path fills.
 *
 * One rule for list and detail: both take `includePartial` (the Downloaded filter's partial
 * setting), and an artist is visible only when a name resolves.
 *
 * Partial gate: an album item that fails `partialGate` contributes neither its artist nor its
 * songs. A song still counts when any non-album item (song, playlist, favourites) holds it.
 */
import type { InternalDb } from '../client';
import { getSortArticles } from '../sortArticles';
import { artistSortTitle } from '../sortKeys';
import { albumListRowToAlbumID3, type AlbumListRow } from './albums';
import { artistListRowToArtistID3, hydrateArtistRows, type ArtistListRow } from './artists';
import { type ArtistBase } from './details';
import { CACHED_ALBUM_COLS, DOWNLOADED_SONG_COLS, partialGate, type DownloadedSongRow } from './downloads';

/** Items whose songs count: every non-album item, and album items passing the gate. */
const countedItemIds = (includePartial: boolean): string =>
  'SELECT ci.item_id FROM cached_items ci ' +
  `WHERE ci.type <> 'album' OR (ci.type = 'album'${partialGate(includePartial)})`;

/** The downloaded songs that count toward the set. */
const countedSongIds = (includePartial: boolean): string =>
  `SELECT cis.song_id FROM cached_item_songs cis WHERE cis.item_id IN (${countedItemIds(includePartial)})`;

/**
 * The artist ids in the set, with the download's own artist name beside each and `src` 0 for
 * an album artist, 1 for a song artist. `match` is the predicate on the artist id column
 * (`artist_id IS NOT NULL`, or `artist_id = ?` with the id bound twice).
 */
const artistIdsSql = (includePartial: boolean, match: string): string =>
  'SELECT ca.artist_id AS artist_id, ca.artist AS name, 0 AS src FROM cached_albums ca ' +
  'JOIN cached_items ci ON ci.item_id = ca.item_id ' +
  `WHERE ci.type = 'album'${partialGate(includePartial)} AND ca.${match} ` +
  'UNION ALL ' +
  'SELECT cs.artist_id, cs.artist, 1 FROM cached_songs cs ' +
  `WHERE cs.${match} AND cs.song_id IN (${countedSongIds(includePartial)})`;

/**
 * `ArtistListRow` over a `d.artist_id` id list: library row first, captured row as fallback.
 * `album_count` is the library's count; with no library row it is the number of gated
 * downloaded albums, so the row does not read "0 albums" over albums that are on disk.
 */
const artistCols = (includePartial: boolean): string =>
  [
    'd.artist_id AS "id"',
    'COALESCE(a.name, c.name) AS "name"',
    'COALESCE(a.sort_name, c.sort_name) AS "sort_name"',
    'COALESCE(a.sort_title, c.sort_title) AS "sort_title"',
    'COALESCE(a.cover_art, c.cover_art) AS "cover_art"',
    'a.artist_image_url AS "artist_image_url"',
    'COALESCE(a.album_count, (SELECT COUNT(*) FROM cached_albums dca ' +
      'JOIN cached_items ci ON ci.item_id = dca.item_id ' +
      `WHERE ci.type = 'album'${partialGate(includePartial)} AND dca.artist_id = d.artist_id)) ` +
      'AS "album_count"',
    'a.starred AS "starred"',
    'a.user_rating AS "user_rating"',
    'a.music_brainz_id AS "music_brainz_id"',
  ].join(', ');

const ARTIST_JOINS =
  'LEFT JOIN artists a ON a.id = d.artist_id ' +
  'LEFT JOIN cached_artists c ON c.artist_id = d.artist_id ' +
  'WHERE COALESCE(a.name, c.name) IS NOT NULL';

/** The downloaded artists, in the artist browse order (`sort_title`, then id). */
export async function listDownloadedArtists(
  db: InternalDb,
  includePartial: boolean,
): Promise<ArtistListRow[]> {
  return db.getAllAsync<ArtistListRow>(
    `SELECT ${artistCols(includePartial)} ` +
      `FROM (SELECT DISTINCT artist_id FROM (${artistIdsSql(includePartial, 'artist_id IS NOT NULL')})) d ` +
      `${ARTIST_JOINS} ORDER BY COALESCE(a.sort_title, c.sort_title), d.artist_id`,
  );
}

async function getDownloadedArtistRow(
  db: InternalDb,
  id: string,
  includePartial: boolean,
): Promise<ArtistListRow | null> {
  return db.getFirstAsync<ArtistListRow>(
    `SELECT ${artistCols(includePartial)} FROM (SELECT ? AS artist_id) d ${ARTIST_JOINS} ` +
      `AND EXISTS (${artistIdsSql(includePartial, 'artist_id = ?')})`,
    [id, id, id],
  );
}

/** True when the artist is in the downloaded set and visible. */
export async function isDownloadedArtist(
  db: InternalDb,
  id: string,
  includePartial: boolean,
): Promise<boolean> {
  return (await getDownloadedArtistRow(db, id, includePartial)) !== null;
}

/**
 * The artist plus its downloaded albums (gated album items whose album artist it is), newest
 * first like `getArtistBase`. Album children are not hydrated, as in `listDownloadedAlbums`.
 * Null when the artist is not in the set.
 */
export async function getDownloadedArtistBase(
  db: InternalDb,
  id: string,
  includePartial: boolean,
): Promise<ArtistBase | null> {
  const row = await getDownloadedArtistRow(db, id, includePartial);
  if (!row) return null;
  const albumRows = await db.getAllAsync<AlbumListRow>(
    `SELECT ${CACHED_ALBUM_COLS} FROM cached_albums ca ` +
      'JOIN cached_items ci ON ci.item_id = ca.item_id ' +
      'LEFT JOIN albums a ON a.id = ca.item_id ' +
      `WHERE ci.type = 'album'${partialGate(includePartial)} AND ca.artist_id = ? ` +
      'ORDER BY ca.year DESC, ca.sort_title, ca.item_id',
    [id],
  );
  await hydrateArtistRows(db, [row]);
  return { artist: artistListRowToArtistID3(row), albums: albumRows.map(albumListRowToAlbumID3) };
}

/**
 * The artist's downloaded songs (track artist), grouped by album (the album's sort title from
 * the library or the downloaded album, else its lowercased name; then album id), then disc and
 * track. Capped at `limit`.
 */
export async function getDownloadedArtistSongs(
  db: InternalDb,
  id: string,
  limit: number,
  includePartial: boolean,
): Promise<DownloadedSongRow[]> {
  return db.getAllAsync<DownloadedSongRow>(
    `SELECT ${DOWNLOADED_SONG_COLS} FROM cached_songs cs ` +
      'LEFT JOIN albums al ON al.id = COALESCE(cs.src_album_id, cs.album_id) ' +
      'LEFT JOIN cached_albums ca ON ca.item_id = COALESCE(cs.src_album_id, cs.album_id) ' +
      `WHERE cs.artist_id = ? AND cs.song_id IN (${countedSongIds(includePartial)}) ` +
      'ORDER BY COALESCE(al.sort_title, ca.sort_title, LOWER(cs.album)), ' +
      'COALESCE(cs.src_album_id, cs.album_id), cs.disc_number, cs.track, cs.song_id ' +
      'LIMIT ?',
    [id, limit],
  );
}

/**
 * The ids among `ids` that are downloaded songs counting toward the set (the same partial
 * gate as {@link getDownloadedArtistSongs}).
 */
export async function downloadedSongIdsAmong(
  db: InternalDb,
  ids: readonly string[],
  includePartial: boolean,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db.getAllAsync<{ song_id: string }>(
    'SELECT DISTINCT cis.song_id FROM cached_item_songs cis ' +
      'WHERE cis.song_id IN (SELECT value FROM json_each(?)) ' +
      `AND cis.item_id IN (${countedItemIds(includePartial)})`,
    [JSON.stringify(ids)],
  );
  return new Set(rows.map((r) => r.song_id));
}

/** The biography captured for a downloaded artist. Null when none was captured. */
export async function getCachedArtistBio(db: InternalDb, id: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ biography: string | null }>(
    'SELECT biography FROM cached_artists WHERE artist_id = ?',
    [id],
  );
  return row?.biography ?? null;
}

/** An artist to capture: its id, and the name the download carried for it. */
export interface CachedArtistEntry {
  id: string | null | undefined;
  name: string | null | undefined;
}

const UPSERT_SQL =
  'INSERT INTO cached_artists (artist_id, name, sort_name, sort_title, cover_art, biography) ' +
  'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(artist_id) DO UPDATE SET ' +
  'name = COALESCE(excluded.name, name), ' +
  'sort_name = COALESCE(excluded.sort_name, sort_name), ' +
  'sort_title = COALESCE(excluded.sort_title, sort_title), ' +
  'cover_art = COALESCE(excluded.cover_art, cover_art), ' +
  'biography = COALESCE(excluded.biography, biography)';

// For an artist with no library row: the name is the download's display string (which can be
// "A feat. B"), so it only fills an empty name and never replaces one already stored.
const UPSERT_FALLBACK_SQL =
  'INSERT INTO cached_artists (artist_id, name, sort_name, sort_title, cover_art, biography) ' +
  'VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(artist_id) DO UPDATE SET ' +
  'sort_title = CASE WHEN name IS NULL THEN excluded.sort_title ELSE sort_title END, ' +
  'name = COALESCE(name, excluded.name), ' +
  'biography = COALESCE(excluded.biography, biography)';

/**
 * Upsert `cached_artists` rows for these artists. Name, sort name and cover come from the
 * library `artists` row, the biography from `artist_bio`; the entry's name is the fallback
 * when the library has no row. The first named entry for an id wins.
 *
 * Reads only library tables, never `cached_*`: the download path calls this before its own
 * rows have landed. A supplementary writer: a column it has no value for keeps the stored one.
 */
export async function captureCachedArtists(
  db: InternalDb,
  entries: readonly CachedArtistEntry[],
): Promise<void> {
  const fallback = new Map<string, string | null>();
  for (const e of entries) {
    if (!e.id) continue;
    if (fallback.get(e.id) == null) fallback.set(e.id, e.name ?? null);
  }
  if (fallback.size === 0) return;
  const ids = JSON.stringify([...fallback.keys()]);
  const [library, bios] = await Promise.all([
    db.getAllAsync<{ id: string; name: string | null; sort_name: string | null; cover_art: string | null }>(
      'SELECT id, name, sort_name, cover_art FROM artists WHERE id IN (SELECT value FROM json_each(?))',
      [ids],
    ),
    db.getAllAsync<{ artist_id: string; biography: string | null }>(
      'SELECT artist_id, biography FROM artist_bio WHERE artist_id IN (SELECT value FROM json_each(?))',
      [ids],
    ),
  ]);
  const libById = new Map(library.map((r) => [r.id, r]));
  const bioById = new Map(bios.map((r) => [r.artist_id, r.biography]));
  const articles = getSortArticles();
  await db.runAtomicBatchAsync(
    [...fallback].map(([id, fallbackName]) => {
      const lib = libById.get(id);
      const name = lib?.name ?? fallbackName;
      const sortName = lib?.sort_name ?? null;
      const sortTitle = name == null ? null : artistSortTitle({ name, sortName }, articles);
      return [
        lib?.name != null ? UPSERT_SQL : UPSERT_FALLBACK_SQL,
        [id, name, sortName, sortTitle, lib?.cover_art ?? null, bioById.get(id) ?? null],
      ];
    }),
  );
}

/**
 * Bring `cached_artists` in line with the downloads: capture every artist in the set that has
 * no row (or every one when `all`), and delete rows for artists no longer in it. Uses the
 * widest set (partials included), so a row exists whichever way the filter is set.
 */
export async function refreshCachedArtists(
  db: InternalDb,
  opts: { all: boolean },
): Promise<void> {
  const inSet = artistIdsSql(true, 'artist_id IS NOT NULL');
  await db.runAsync(
    `DELETE FROM cached_artists WHERE artist_id NOT IN (SELECT artist_id FROM (${inSet}))`,
  );
  const missing = opts.all ? '' : ' WHERE artist_id NOT IN (SELECT artist_id FROM cached_artists)';
  // Album entries first, so an album's artist name wins over a song's.
  const entries = await db.getAllAsync<{ artist_id: string; name: string | null }>(
    `SELECT artist_id, name FROM (${inSet})${missing} ORDER BY src`,
  );
  await captureCachedArtists(
    db,
    entries.map((e) => ({ id: e.artist_id, name: e.name })),
  );
}
