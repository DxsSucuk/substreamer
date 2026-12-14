/**
 * Album-info coordination for the player: the stored row first, the network only
 * online, and retry/refresh as network-only actions.
 */
jest.mock('../../store/persistence/kvStorage', () => require('../../store/persistence/__mocks__/kvStorage'));
jest.mock('../../utils/stringHelpers', () => ({
  minDelay: () => Promise.resolve(),
}));

import { act, renderHook, waitFor } from '@testing-library/react-native';

import { albumInfoStore, type AlbumInfoEntry } from '../../store/albumInfoStore';
import { offlineModeStore } from '../../store/offlineModeStore';
import { usePlayerAlbumInfo } from '../usePlayerAlbumInfo';

const ENTRY: AlbumInfoEntry = {
  albumInfo: { notes: 'Notes' },
  enrichedNotes: null,
  enrichedNotesUrl: null,
  overrideMbid: null,
  retrievedAt: 1,
};

const hydrateAlbumInfo = jest.fn(async (_albumId: string): Promise<AlbumInfoEntry | null> => null);
const fetchAlbumInfo = jest.fn(
  async (_albumId: string, _artist?: string, _album?: string): Promise<AlbumInfoEntry | null> => null,
);

const setUp = (initialProps: { albumId: string | null; enabled?: boolean }) =>
  renderHook(
    ({ albumId, enabled }: { albumId: string | null; enabled?: boolean }) =>
      usePlayerAlbumInfo(albumId, 'Artist', 'Album', { enabled }),
    { initialProps },
  );

/** Let the hydrate-then-fetch chain started by the effect run to completion. */
const flush = () => act(async () => {
  await Promise.resolve();
  await Promise.resolve();
});

beforeEach(() => {
  hydrateAlbumInfo.mockClear();
  fetchAlbumInfo.mockReset().mockResolvedValue(null);
  hydrateAlbumInfo.mockResolvedValue(null);
  albumInfoStore.setState({ entries: {}, loading: {}, errors: {}, hydrateAlbumInfo, fetchAlbumInfo });
  offlineModeStore.setState({ offlineMode: false });
});

describe('usePlayerAlbumInfo — automatic load', () => {
  it('reads the stored row, then fetches once on a miss', async () => {
    setUp({ albumId: 'a1' });
    await flush();

    expect(hydrateAlbumInfo).toHaveBeenCalledWith('a1');
    expect(fetchAlbumInfo).toHaveBeenCalledTimes(1);
    expect(fetchAlbumInfo).toHaveBeenCalledWith('a1', 'Artist', 'Album');
  });

  /** A fetch that stays in flight across renders (as a network request does) and fails
   *  when released; the store flips loading on and off around it. */
  const failingFetch = () => {
    const releases: Array<() => void> = [];
    fetchAlbumInfo.mockImplementation(async (albumId: string) => {
      albumInfoStore.setState({ loading: { ...albumInfoStore.getState().loading, [albumId]: true } });
      await new Promise<void>((r) => { releases.push(r); });
      albumInfoStore.setState({ loading: {}, errors: { [albumId]: 'error' } });
      return null;
    });
    return async () => {
      await act(async () => {
        releases.splice(0).forEach((release) => release());
        await Promise.resolve();
      });
      await flush();
      await flush();
    };
  };

  it('does not fetch again by itself after the first fetch fails', async () => {
    const failAll = failingFetch();
    setUp({ albumId: 'a1' });
    await flush();
    expect(fetchAlbumInfo).toHaveBeenCalledTimes(1);

    await failAll();
    await failAll();

    expect(fetchAlbumInfo).toHaveBeenCalledTimes(1);
  });

  it('does not fetch again by itself after a failed fetch for a new album', async () => {
    const failAll = failingFetch();
    const { rerender } = setUp({ albumId: 'a1' });
    await flush();
    await failAll();
    await failAll();
    fetchAlbumInfo.mockClear();

    rerender({ albumId: 'a2' });
    await flush();
    await failAll();
    await failAll();

    expect(fetchAlbumInfo).toHaveBeenCalledTimes(1);
    expect(fetchAlbumInfo).toHaveBeenCalledWith('a2', 'Artist', 'Album');
  });

  it('does not fetch when the stored row hits', async () => {
    hydrateAlbumInfo.mockResolvedValue(ENTRY);

    setUp({ albumId: 'a1' });
    await flush();

    expect(hydrateAlbumInfo).toHaveBeenCalledTimes(1);
    expect(fetchAlbumInfo).not.toHaveBeenCalled();
  });

  it('does nothing while disabled or without an album', async () => {
    setUp({ albumId: 'a1', enabled: false });
    setUp({ albumId: null });
    await flush();

    expect(hydrateAlbumInfo).not.toHaveBeenCalled();
    expect(fetchAlbumInfo).not.toHaveBeenCalled();
  });

  it('offline reads the stored row and never fetches', async () => {
    offlineModeStore.setState({ offlineMode: true });

    setUp({ albumId: 'a1' });
    await flush();

    expect(hydrateAlbumInfo).toHaveBeenCalledWith('a1');
    expect(fetchAlbumInfo).not.toHaveBeenCalled();
  });

  it('does not fetch when the app goes offline during the stored-row read', async () => {
    let resolveHydrate: (value: AlbumInfoEntry | null) => void = () => {};
    hydrateAlbumInfo.mockReturnValue(new Promise((resolve) => { resolveHydrate = resolve; }));

    setUp({ albumId: 'a1' });
    offlineModeStore.setState({ offlineMode: true });
    await act(async () => {
      resolveHydrate(null);
    });
    await flush();

    expect(fetchAlbumInfo).not.toHaveBeenCalled();
  });

  it('fetches once after reconnecting', async () => {
    offlineModeStore.setState({ offlineMode: true });
    setUp({ albumId: 'a1' });
    await flush();
    expect(fetchAlbumInfo).not.toHaveBeenCalled();

    act(() => {
      offlineModeStore.setState({ offlineMode: false });
    });
    await flush();
    expect(fetchAlbumInfo).toHaveBeenCalledTimes(1);

    // The fetch settling without an entry must not re-arm the effect.
    act(() => {
      albumInfoStore.setState({ loading: { a1: true } });
    });
    act(() => {
      albumInfoStore.setState({ loading: {}, errors: { a1: 'error' } });
    });
    await flush();
    expect(fetchAlbumInfo).toHaveBeenCalledTimes(1);
  });
});

describe('usePlayerAlbumInfo — retry and refresh', () => {
  it('retry fetches online and is a no-op offline', async () => {
    const { result, rerender } = setUp({ albumId: 'a1', enabled: false });

    act(() => {
      result.current.handleRetry();
    });
    expect(fetchAlbumInfo).toHaveBeenCalledTimes(1);

    act(() => {
      offlineModeStore.setState({ offlineMode: true });
    });
    rerender({ albumId: 'a1', enabled: false });
    act(() => {
      result.current.handleRetry();
    });
    expect(fetchAlbumInfo).toHaveBeenCalledTimes(1);
  });

  it('refresh drops the entry and refetches online', async () => {
    albumInfoStore.setState({ entries: { a1: ENTRY } });
    const { result } = setUp({ albumId: 'a1' });

    await act(async () => {
      await result.current.handleRefresh();
    });

    expect(albumInfoStore.getState().entries.a1).toBeUndefined();
    expect(fetchAlbumInfo).toHaveBeenCalledWith('a1', 'Artist', 'Album');
    await waitFor(() => expect(result.current.refreshing).toBe(false));
  });

  it('refresh is a no-op offline and keeps the stored entry', async () => {
    offlineModeStore.setState({ offlineMode: true });
    albumInfoStore.setState({ entries: { a1: ENTRY } });
    const { result } = setUp({ albumId: 'a1' });

    await act(async () => {
      await result.current.handleRefresh();
    });

    expect(albumInfoStore.getState().entries.a1).toBe(ENTRY);
    expect(fetchAlbumInfo).not.toHaveBeenCalled();
    expect(result.current.refreshing).toBe(false);
  });

  it('retry and refresh are no-ops without an album', async () => {
    const { result } = setUp({ albumId: null });

    act(() => {
      result.current.handleRetry();
    });
    await act(async () => {
      await result.current.handleRefresh();
    });

    expect(fetchAlbumInfo).not.toHaveBeenCalled();
  });
});
