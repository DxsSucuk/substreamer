jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

/**
 * My Listening: the stats screen's states, and its tap targets. Offline, a song never plays
 * and an album never opens from here, but an artist opens when it is a downloaded artist,
 * because the artist page then shows its downloads.
 */

import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('expo-router/react-navigation', () => {
  const { createContext } = require('react');
  return { HeaderHeightContext: createContext(0) };
});
jest.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      background: '#000',
      card: '#111',
      textPrimary: '#fff',
      textSecondary: '#888',
      label: '#aaa',
      border: '#333',
      primary: '#1D9BF0',
      red: '#e91429',
    },
  }),
}));
let mockTransitionComplete = true;
jest.mock('../../hooks/useTransitionComplete', () => ({
  useTransitionComplete: () => mockTransitionComplete,
}));
jest.mock('../../hooks/useRefreshControlKey', () => ({ useRefreshControlKey: () => 0 }));

const mockRefreshPeriod = jest.fn();
let mockAnalytics: Record<string, unknown>;
jest.mock('../../hooks/usePlaybackAnalytics', () => ({
  usePeriodAggregates: () => ({ aggregates: undefined, refresh: mockRefreshPeriod }),
  usePlaybackAnalytics: () => mockAnalytics,
}));

const mockRefreshFromDb = jest.fn(async () => undefined);
let mockTotalPlays = 0;
let mockRecent: unknown[] = [];
jest.mock('../../store/completedScrobbleStore', () => ({
  completedScrobbleStore: Object.assign(
    (sel: (s: unknown) => unknown) =>
      sel({
        aggregates: undefined,
        stats: { totalPlays: mockTotalPlays },
        recentScrobbles: mockRecent,
      }),
    { getState: () => ({ refreshFromDb: mockRefreshFromDb }) },
  ),
}));
let mockPending: unknown[] = [];
jest.mock('../../store/pendingScrobbleStore', () => ({
  pendingScrobbleStore: (sel: (s: unknown) => unknown) => sel({ pendingScrobbles: mockPending }),
}));
const mockPlayTrack = jest.fn(async () => undefined);
jest.mock('../../services/playerService', () => ({
  playTrack: (...a: unknown[]) => mockPlayTrack(...(a as [])),
}));
jest.mock('../../utils/stringHelpers', () => ({
  ...jest.requireActual('../../utils/stringHelpers'),
  minDelay: () => Promise.resolve(),
}));

jest.mock('../../components/TopItemRow', () => {
  const { Text } = require('react-native');
  return {
    TopItemRow: ({ title, onPress }: { title: string; onPress?: () => void }) => (
      <Text testID={`top:${title}`} onPress={onPress} accessibilityHint={onPress ? 'tap' : 'none'}>
        {title}
      </Text>
    ),
  };
});
jest.mock('../../components/ActivityHeatmap', () => ({ ActivityHeatmap: () => null }));
jest.mock('../../components/GenreChart', () => ({ GenreChart: () => null }));
jest.mock('../../components/MiniBarChart', () => ({ MiniBarChart: () => null }));
jest.mock('../../components/StatCard', () => ({ StatCard: () => null }));
jest.mock('../../components/BottomChrome', () => ({ BottomChrome: () => null }));
jest.mock('../../components/CachedImage', () => ({ CachedImage: () => null }));
jest.mock('../../components/GradientBackground', () => {
  const { View } = require('react-native');
  return {
    GradientBackground: ({ children }: { children: React.ReactNode }) => <View>{children}</View>,
  };
});

import { ensureNormalizedSchema } from '../../db/createNormalizedTables';
import { layoutPreferencesStore } from '../../store/layoutPreferencesStore';
import { musicCacheStore } from '../../store/musicCacheStore';
import { offlineModeStore } from '../../store/offlineModeStore';
import { getDb } from '../../store/persistence/db';
import { MyListeningScreen } from '../my-listening';

const db = () => getDb()!;

const song = (id: string) => ({ id, title: `Song ${id}`, artist: 'A', album: 'Al', isDir: false });

/** A downloaded album item by `artistId`, with its name captured: a downloaded artist. */
const seedDownloadedArtist = (artistId: string, itemId: string, expected = 0): void => {
  db().runSync(
    'INSERT INTO cached_items (item_id, type, name, expected_song_count, last_sync_at, ' +
      'downloaded_at) VALUES (?, ?, ?, ?, 0, 0)',
    [itemId, 'album', itemId, expected],
  );
  db().runSync('INSERT INTO cached_albums (item_id, artist_id) VALUES (?, ?)', [itemId, artistId]);
  db().runSync(
    'INSERT OR IGNORE INTO cached_artists (artist_id, name, sort_title) VALUES (?, ?, ?)',
    [artistId, artistId, artistId],
  );
};

/** Whether the row titled `title` was handed a tap handler. */
const tappable = (r: ReturnType<typeof render>, title: string): boolean =>
  r.getByTestId(`top:${title}`).props.accessibilityHint === 'tap';

beforeAll(() => ensureNormalizedSchema(db()));

beforeEach(() => {
  jest.clearAllMocks();
  for (const t of ['cached_albums', 'cached_items', 'cached_artists']) db().runSync(`DELETE FROM ${t}`);
  mockTransitionComplete = true;
  mockTotalPlays = 3;
  mockPending = [];
  mockRecent = [];
  offlineModeStore.setState({ offlineMode: false });
  musicCacheStore.setState({ revision: 0 } as never);
  layoutPreferencesStore.setState({ includePartialInDownloadedFilter: false, dateFormat: 'yyyy/mm/dd' } as never);
  mockAnalytics = {
    totalPlays: 3,
    totalListeningSeconds: 7380,
    uniqueArtists: 2,
    uniqueAlbums: 1,
    longestStreak: 4,
    currentStreak: 2,
    dailyActivity: [{ date: '2026-12-01', count: 3 }],
    hourlyDistribution: Array.from({ length: 24 }, () => 0),
    topSongs: [{ song: song('s1'), count: 3 }],
    topArtists: [
      { artist: 'Downloaded Artist', artistId: 'arD', count: 3 },
      { artist: 'Streamed Artist', artistId: 'arS', count: 2 },
      { artist: 'No Id Artist', count: 1 },
    ],
    topAlbums: [
      { album: 'Some Album', artist: 'A', albumId: 'al1', coverArt: 'c', count: 3 },
      { album: 'No Id Album', artist: 'A', count: 1 },
    ],
    genreBreakdown: [],
    heatmapData: [],
    peakHour: 9,
    averagePlaysPerDay: 1,
  };
});

describe('MyListeningScreen — states', () => {
  it('shows a spinner until the transition completes', () => {
    mockTransitionComplete = false;
    const r = render(<MyListeningScreen />);
    expect(r.queryByTestId('top:Song s1')).toBeNull();
  });

  it('shows the empty state with no history', () => {
    mockTotalPlays = 0;
    const r = render(<MyListeningScreen />);
    expect(r.getByText('No listening history yet')).toBeTruthy();
  });

  it('lists pending and recent scrobbles, and plays one on tap', async () => {
    mockPending = [{ id: 'p1', song: song('p1'), time: Date.now() }];
    mockRecent = [{ id: 'r1', song: song('r1'), time: Date.now() }];
    layoutPreferencesStore.setState({ dateFormat: 'yyyy/dd/mm' } as never);
    const r = render(<MyListeningScreen />);
    expect(r.getAllByText('Song p1')).toHaveLength(1);
    fireEvent.press(r.getByText('Song r1'));
    expect(mockPlayTrack).toHaveBeenCalledWith(song('r1'), [song('r1')]);
  });

  it('switches period and refreshes on pull', async () => {
    const r = render(<MyListeningScreen />);
    fireEvent.press(r.getByText('7D'));
    const scroll = r.UNSAFE_getByProps({ showsVerticalScrollIndicator: false });
    await act(async () => {
      await scroll.props.refreshControl.props.onRefresh();
    });
    expect(mockRefreshFromDb).toHaveBeenCalled();
    expect(mockRefreshPeriod).toHaveBeenCalled();
  });
});

describe('MyListeningScreen — tap targets', () => {
  it('online: songs play, albums and artists with an id open', () => {
    seedDownloadedArtist('arD', 'd1');
    const r = render(<MyListeningScreen />);
    expect(tappable(r, 'Song s1')).toBe(true);
    expect(tappable(r, 'Downloaded Artist')).toBe(true);
    expect(tappable(r, 'Streamed Artist')).toBe(true);
    expect(tappable(r, 'No Id Artist')).toBe(false);
    expect(tappable(r, 'Some Album')).toBe(true);
    expect(tappable(r, 'No Id Album')).toBe(false);

    fireEvent.press(r.getByTestId('top:Song s1'));
    expect(mockPlayTrack).toHaveBeenCalledWith(song('s1'), [song('s1')]);
    fireEvent.press(r.getByTestId('top:Streamed Artist'));
    expect(mockPush).toHaveBeenCalledWith('/artist/arS');
    fireEvent.press(r.getByTestId('top:Some Album'));
    expect(mockPush).toHaveBeenCalledWith('/album/al1');
  });

  it('offline: only downloaded artists open; songs and albums do not', async () => {
    seedDownloadedArtist('arD', 'd1');
    offlineModeStore.setState({ offlineMode: true });
    const r = render(<MyListeningScreen />);
    await waitFor(() => expect(tappable(r, 'Downloaded Artist')).toBe(true));
    expect(tappable(r, 'Streamed Artist')).toBe(false);
    expect(tappable(r, 'Song s1')).toBe(false);
    expect(tappable(r, 'Some Album')).toBe(false);

    fireEvent.press(r.getByTestId('top:Downloaded Artist'));
    expect(mockPush).toHaveBeenCalledWith('/artist/arD');
  });

  it('offline: follows the download set and the partial setting', async () => {
    seedDownloadedArtist('arS', 's-partial', 5); // partial album
    offlineModeStore.setState({ offlineMode: true });
    const r = render(<MyListeningScreen />);
    await waitFor(() => expect(tappable(r, 'Streamed Artist')).toBe(false));

    await act(async () => {
      layoutPreferencesStore.setState({ includePartialInDownloadedFilter: true });
    });
    await waitFor(() => expect(tappable(r, 'Streamed Artist')).toBe(true));

    seedDownloadedArtist('arD', 'd1');
    await act(async () => {
      musicCacheStore.setState({ revision: 1 } as never);
    });
    await waitFor(() => expect(tappable(r, 'Downloaded Artist')).toBe(true));
  });
});
