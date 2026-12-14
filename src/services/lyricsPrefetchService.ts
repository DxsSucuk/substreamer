/**
 * Stores lyrics for downloaded songs in the background, so they show offline.
 *
 * Writes the `lyrics` table only. The player's in-memory entries are left alone, so a
 * full-library download does not fill session memory; the player reads the table on demand.
 *
 * Batches run one after another. Within a batch, songs that already have lyrics or a
 * "none found" marker are skipped, and at most two songs are fetched at a time.
 */
import { fetchLyricsForTrack, type Child } from './subsonicService';
import { saveLyrics, lyricsSongIdsPresent, markLyricsAbsent } from '../store/persistence/lyricsTable';
import { isLogoutPending } from '../store/logoutPending';
import { lyricsPrefetchGeneration, lyricsStore } from '../store/lyricsStore';
import { isReidRunning } from '../store/migrationGateStore';
import { offlineModeStore } from '../store/offlineModeStore';
import { runPool } from '../utils/promisePool';
import { withTimeout } from '../utils/withTimeout';

const CONCURRENCY = 2;
const FETCH_TIMEOUT_MS = 15_000;

export type LyricsPrefetchSong = Pick<Child, 'id' | 'artist' | 'title'>;

let chain: Promise<void> = Promise.resolve();

/** A result may be written only while nothing has cancelled, re-keyed or taken the app offline. */
const canWrite = (generation: number): boolean =>
  generation === lyricsPrefetchGeneration()
  && !offlineModeStore.getState().offlineMode
  && !isReidRunning();

async function prefetchOne(song: LyricsPrefetchSong, generation: number): Promise<void> {
  if (!canWrite(generation)) return;
  const result = await withTimeout(
    () => fetchLyricsForTrack(song.id, song.artist, song.title),
    FETCH_TIMEOUT_MS,
  );
  // Re-checked after the network wait, with no await before the write is submitted.
  // An error or a timeout writes nothing, so the next Refresh asks again.
  if (result === 'timeout' || result.status === 'error' || !canWrite(generation)) return;
  if (result.status === 'none') {
    await markLyricsAbsent([song.id]);
    return;
  }
  await saveLyrics(song.id, result.data, song.title, song.artist);
  lyricsStore.setState((s) => ({ revision: s.revision + 1 }));
}

async function prefetchBatch(
  songs: readonly LyricsPrefetchSong[],
  generation: number,
): Promise<void> {
  if (!canWrite(generation)) return;
  const unique = new Map(songs.map((song) => [song.id, song]));
  const present = await lyricsSongIdsPresent([...unique.keys()]);
  if (present === null) return;
  const pending = [...unique.values()].filter((song) => !present.has(song.id));
  await runPool(pending, (song) => prefetchOne(song, generation), { concurrency: CONCURRENCY });
}

/**
 * Queue lyrics for these songs behind any batch already running. Never rejects.
 * Refused while a logout is in progress: a download finishing during the teardown must not
 * fetch for the account being removed.
 */
export function queueLyricsPrefetch(songs: readonly LyricsPrefetchSong[]): Promise<void> {
  if (songs.length === 0 || isLogoutPending()) return chain;
  const generation = lyricsPrefetchGeneration();
  chain = chain
    .then(() => prefetchBatch(songs, generation))
    .catch(() => {
      // Best effort: lyrics are optional, and the next download or Refresh asks again.
    });
  return chain;
}
