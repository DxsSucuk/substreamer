/**
 * The background lyrics prefetch for downloaded songs: the skip filter, the pool bound,
 * the serial chain, and the write guard that decides whether a result may be written.
 * The tables are mocked; the real-SQL side is in `persistence/__tests__/lyricsWritePath.test.ts`.
 */
jest.mock('../subsonicService', () => ({
  __esModule: true,
  fetchLyricsForTrack: jest.fn(),
  getLyricsForTrack: jest.fn(),
}));
jest.mock('../../store/persistence/lyricsTable', () => ({
  __esModule: true,
  saveLyrics: jest.fn(),
  markLyricsAbsent: jest.fn(),
  lyricsSongIdsPresent: jest.fn(),
  loadLyrics: jest.fn(),
  deleteLyrics: jest.fn(),
  clearAllLyrics: jest.fn(),
}));
jest.mock('../../store/logoutPending', () => ({
  __esModule: true,
  isLogoutPending: jest.fn(() => false),
}));

import {
  fetchLyricsForTrack,
  type LyricsData,
  type LyricsFetchResult,
} from '../subsonicService';
import {
  lyricsSongIdsPresent,
  markLyricsAbsent,
  saveLyrics,
} from '../../store/persistence/lyricsTable';
import { isLogoutPending } from '../../store/logoutPending';
import { cancelLyricsPrefetch, lyricsStore } from '../../store/lyricsStore';
import { migrationGateStore } from '../../store/migrationGateStore';
import { offlineModeStore } from '../../store/offlineModeStore';
import { queueLyricsPrefetch } from '../lyricsPrefetchService';

const mockFetch = fetchLyricsForTrack as jest.MockedFunction<typeof fetchLyricsForTrack>;
const mockPresent = lyricsSongIdsPresent as jest.MockedFunction<typeof lyricsSongIdsPresent>;
const mockMark = markLyricsAbsent as jest.MockedFunction<typeof markLyricsAbsent>;
const mockSave = saveLyrics as jest.MockedFunction<typeof saveLyrics>;
const mockLogoutPending = isLogoutPending as jest.MockedFunction<typeof isLogoutPending>;

const sample: LyricsData = {
  synced: false,
  lines: [{ startMs: 0, text: 'la' }],
  offsetMs: 0,
  source: 'classic',
};
const found: LyricsFetchResult = { status: 'found', data: sample };

const song = (id: string) => ({ id, title: `Title ${id}`, artist: `Artist ${id}` });

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** Let pending continuations run (real timers). */
const settle = (): Promise<void> => new Promise((r) => { setImmediate(r); });

beforeEach(() => {
  jest.clearAllMocks();
  mockPresent.mockResolvedValue(new Set());
  mockSave.mockResolvedValue(undefined);
  mockMark.mockResolvedValue(undefined);
  mockLogoutPending.mockReturnValue(false);
  offlineModeStore.setState({ offlineMode: false });
  migrationGateStore.setState({ visible: false, mode: 'working' });
  lyricsStore.setState({ entries: {}, loading: {}, errors: {}, revision: 0 });
});

describe('what a result writes', () => {
  it('found: saves the lyrics with the song names and bumps only the revision', async () => {
    mockFetch.mockResolvedValue(found);

    await queueLyricsPrefetch([song('s1')]);

    expect(mockFetch).toHaveBeenCalledWith('s1', 'Artist s1', 'Title s1');
    expect(mockSave).toHaveBeenCalledWith('s1', sample, 'Title s1', 'Artist s1');
    expect(mockMark).not.toHaveBeenCalled();
    expect(lyricsStore.getState().revision).toBe(1);
    // The player's memory cache is not filled.
    expect(lyricsStore.getState().entries).toEqual({});
  });

  it('none: marks the song absent and saves nothing', async () => {
    mockFetch.mockResolvedValue({ status: 'none' });

    await queueLyricsPrefetch([song('s1')]);

    expect(mockMark).toHaveBeenCalledWith(['s1']);
    expect(mockSave).not.toHaveBeenCalled();
    expect(lyricsStore.getState().revision).toBe(0);
  });

  it('error: writes nothing and leaves no marker', async () => {
    mockFetch.mockResolvedValue({ status: 'error' });

    await queueLyricsPrefetch([song('s1')]);

    expect(mockSave).not.toHaveBeenCalled();
    expect(mockMark).not.toHaveBeenCalled();
    expect(lyricsStore.getState().revision).toBe(0);
  });

  it('a timeout writes nothing', async () => {
    jest.useFakeTimers();
    try {
      mockFetch.mockReturnValue(new Promise(() => {}));
      const done = queueLyricsPrefetch([song('s1')]);

      await jest.advanceTimersByTimeAsync(15_000);
      await done;

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockSave).not.toHaveBeenCalled();
      expect(mockMark).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('which songs are asked for', () => {
  it('skips songs with stored lyrics or a "none found" marker', async () => {
    mockPresent.mockResolvedValue(new Set(['s1', 's2']));
    mockFetch.mockResolvedValue(found);

    await queueLyricsPrefetch([song('s1'), song('s2'), song('s3')]);

    expect(mockPresent).toHaveBeenCalledWith(['s1', 's2', 's3']);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith('s3', 'Artist s3', 'Title s3');
  });

  it('asks once per song when a batch names it twice', async () => {
    mockFetch.mockResolvedValue({ status: 'none' });

    await queueLyricsPrefetch([song('s1'), song('s1')]);

    expect(mockPresent).toHaveBeenCalledWith(['s1']);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing when the tables cannot be read', async () => {
    mockPresent.mockResolvedValue(null);

    await queueLyricsPrefetch([song('s1')]);

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('queues nothing for an empty list', async () => {
    await queueLyricsPrefetch([]);
    expect(mockPresent).not.toHaveBeenCalled();
  });

  it('refuses a batch queued during a logout', async () => {
    mockLogoutPending.mockReturnValue(true);

    await queueLyricsPrefetch([song('s1')]);

    expect(mockPresent).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('starts nothing offline or while a re-key runs', async () => {
    offlineModeStore.setState({ offlineMode: true });
    await queueLyricsPrefetch([song('s1')]);
    offlineModeStore.setState({ offlineMode: false });
    migrationGateStore.setState({ visible: true, mode: 'working' });
    await queueLyricsPrefetch([song('s2')]);

    expect(mockPresent).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('pacing', () => {
  it('fetches at most two songs at a time', async () => {
    const pending: Array<(r: LyricsFetchResult) => void> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    mockFetch.mockImplementation(() => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        pending.push((r) => { inFlight--; resolve(r); });
      });
    });

    const done = queueLyricsPrefetch(['a', 'b', 'c', 'd', 'e'].map(song));
    await settle();
    expect(mockFetch).toHaveBeenCalledTimes(2);

    while (pending.length > 0) {
      pending.shift()!({ status: 'none' });
      // eslint-disable-next-line no-await-in-loop
      await settle();
    }
    await done;

    expect(mockFetch).toHaveBeenCalledTimes(5);
    expect(maxInFlight).toBe(2);
  });

  it('runs batches one after another', async () => {
    const first = deferred<LyricsFetchResult>();
    mockFetch.mockReturnValueOnce(first.promise).mockResolvedValue({ status: 'none' });

    const a = queueLyricsPrefetch([song('s1')]);
    const b = queueLyricsPrefetch([song('s2')]);
    await settle();
    // The second batch has not even read its skip filter yet.
    expect(mockPresent).toHaveBeenCalledTimes(1);

    first.resolve({ status: 'none' });
    await a;
    await b;
    expect(mockPresent).toHaveBeenCalledTimes(2);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps going after a batch fails', async () => {
    mockPresent.mockRejectedValueOnce(new Error('disk gone'));
    mockFetch.mockResolvedValue(found);

    await expect(queueLyricsPrefetch([song('s1')])).resolves.toBeUndefined();
    await queueLyricsPrefetch([song('s2')]);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockSave).toHaveBeenCalledWith('s2', sample, 'Title s2', 'Artist s2');
  });
});

describe('a result that arrives after things changed writes nothing', () => {
  const inFlight = async (): Promise<{
    resolve: (r: LyricsFetchResult) => void;
    done: Promise<void>;
  }> => {
    const fetch = deferred<LyricsFetchResult>();
    mockFetch.mockReturnValue(fetch.promise);
    const done = queueLyricsPrefetch([song('s1')]);
    await settle();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    return { resolve: fetch.resolve, done };
  };

  it('cancelled mid-flight', async () => {
    const { resolve, done } = await inFlight();
    cancelLyricsPrefetch();
    resolve(found);
    await done;

    expect(mockSave).not.toHaveBeenCalled();
    expect(lyricsStore.getState().revision).toBe(0);
  });

  it('cancelled mid-flight, with a "none" answer', async () => {
    const { resolve, done } = await inFlight();
    cancelLyricsPrefetch();
    resolve({ status: 'none' });
    await done;

    expect(mockMark).not.toHaveBeenCalled();
  });

  it('gone offline mid-flight', async () => {
    const { resolve, done } = await inFlight();
    offlineModeStore.setState({ offlineMode: true });
    resolve(found);
    await done;

    expect(mockSave).not.toHaveBeenCalled();
  });

  it('a re-key started mid-flight', async () => {
    const { resolve, done } = await inFlight();
    migrationGateStore.setState({ visible: true, mode: 'working' });
    resolve({ status: 'none' });
    await done;

    expect(mockMark).not.toHaveBeenCalled();
  });

  it('the rest of a cancelled batch is not asked for', async () => {
    const first = deferred<LyricsFetchResult>();
    const second = deferred<LyricsFetchResult>();
    mockFetch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue(found);
    const done = queueLyricsPrefetch([song('s1'), song('s2'), song('s3')]);
    await settle();
    expect(mockFetch).toHaveBeenCalledTimes(2);

    cancelLyricsPrefetch();
    first.resolve(found);
    second.resolve(found);
    await done;

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('a batch queued before a cancel never starts', async () => {
    const first = deferred<LyricsFetchResult>();
    mockFetch.mockReturnValueOnce(first.promise);
    const a = queueLyricsPrefetch([song('s1')]);
    const b = queueLyricsPrefetch([song('s2')]);
    await settle();

    cancelLyricsPrefetch();
    first.resolve(found);
    await a;
    await b;

    expect(mockPresent).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
