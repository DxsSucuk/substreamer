jest.mock('@/store/persistence/kvStorage', () => require('@/store/persistence/__mocks__/kvStorage'));

jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: 'dark',
    colors: {
      background: '#000000',
      card: '#1e1e1e',
      textPrimary: '#ffffff',
      textSecondary: '#888888',
      primary: '#ff6600',
      border: '#333333',
      label: '#aaaaaa',
      red: '#ff0000',
      inputBg: '#222222',
    },
  }),
}));

jest.mock('@/hooks/useCanSkip', () => ({
  useCanSkip: () => ({ canSkipNext: true, canSkipPrevious: false }),
}));

jest.mock('@/hooks/useCoverGradient', () => ({
  useCoverGradient: () => ({
    gradientColors: ['#111111', '#000000'],
    gradientLocations: [0, 1],
    gradientOpacity: { value: 1 },
  }),
}));

const mockPlaybackState = { isPlaying: true, isBuffering: false };
jest.mock('@/hooks/usePlaybackState', () => ({
  usePlaybackState: () => mockPlaybackState,
}));

const mockActions = {
  handleSeek: jest.fn(),
  handleQueueItemPress: jest.fn(),
  handleQueueItemLongPress: jest.fn(),
  handleShareQueue: jest.fn(),
  handleClearQueue: jest.fn(),
};
jest.mock('@/hooks/usePlayerActions', () => ({
  usePlayerActions: () => mockActions,
}));

jest.mock('@/hooks/useShuffleOverlay', () => ({
  useShuffleOverlay: () => ({
    shuffling: false,
    handleShuffle: jest.fn(),
    overlayStyle: {},
    spinStyle: {},
  }),
}));

// The album-info hook loads asynchronously (store hydrate + fetch); it has its own suite.
const mockAlbumInfo: { entry: unknown } = { entry: undefined };
jest.mock('@/hooks/usePlayerAlbumInfo', () => ({
  usePlayerAlbumInfo: () => ({
    entry: mockAlbumInfo.entry,
    loading: false,
    error: null,
    refreshing: false,
    handleRetry: jest.fn(),
    handleRefresh: jest.fn(),
  }),
}));

const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  Stack: {
    Toolbar: Object.assign(
      ({ children }: { children: React.ReactNode }) => <>{children}</>,
      {
        Button: () => null,
      },
    ),
  },
  useNavigation: () => ({ setOptions: jest.fn() }),
  useRouter: () => ({ back: mockBack }),
}));

jest.mock('expo-linear-gradient', () => {
  const { View } = require('react-native');
  return { LinearGradient: (props: object) => <View {...props} /> };
});

jest.mock('react-native-reanimated', () => {
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: { View },
    useSharedValue: (init: number) => ({ value: init }),
    useAnimatedStyle: (fn: () => object) => fn(),
    withTiming: (val: number) => val,
    withRepeat: (val: number) => val,
    withSpring: (val: number) => val,
    cancelAnimation: jest.fn(),
    interpolate: (val: number, _input: number[], output: number[]) =>
      val === 0 ? output[0] : output[1],
    Easing: { out: (e: unknown) => e, cubic: (t: number) => t, linear: (t: number) => t },
    runOnJS: (fn: Function) => fn,
  };
});

jest.mock('react-native-gesture-handler', () => {
  const { Pressable } = require('react-native');
  return { Pressable };
});

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 20, left: 0, right: 0 }),
}));

const mockView = (testID: string) => () => {
  const { View } = require('react-native');
  return <View testID={testID} />;
};

jest.mock('@/components/BookmarkButton', () => ({ BookmarkButton: mockView('bookmark-button') }));
jest.mock('@/components/CachedImage', () => ({ CachedImage: mockView('cover') }));
jest.mock('@/components/FavoriteButton', () => ({ FavoriteButton: mockView('favorite-button') }));
jest.mock('@/components/MoreOptionsButton', () => ({ MoreOptionsButton: mockView('more-options') }));
jest.mock('@/components/PlaybackRateButton', () => ({ PlaybackRateButton: mockView('rate-button') }));
jest.mock('@/components/PlaybackSourceBadge', () => ({ PlaybackSourceBadge: mockView('source-badge') }));
jest.mock('@/components/PlayerProgressBar', () => ({ PlayerProgressBar: mockView('progress-bar') }));
jest.mock('@/components/RepeatButton', () => ({ RepeatButton: mockView('repeat-button') }));
jest.mock('@/components/RoutePicker', () => ({ CastButton: mockView('cast-button') }));
jest.mock('@/components/ShuffleButton', () => ({ ShuffleButton: mockView('shuffle-button') }));
jest.mock('@/components/ShuffleOverlay', () => ({ ShuffleOverlay: mockView('shuffle-overlay') }));
jest.mock('@/components/SkipIntervalButton', () => ({ SkipIntervalButton: mockView('skip-interval') }));
jest.mock('@/components/SleepTimerButton', () => ({ SleepTimerButton: mockView('sleep-timer-button') }));
jest.mock('@/components/SleepTimerCapsule', () => ({ SleepTimerCapsule: mockView('sleep-timer-capsule') }));
jest.mock('@/components/SwipeableRow', () => ({ closeOpenRow: jest.fn() }));

jest.mock('@/components/MarqueeText', () => {
  const { Text } = require('react-native');
  return { MarqueeText: ({ children }: { children: React.ReactNode }) => <Text>{children}</Text> };
});

jest.mock('@/components/EmptyState', () => {
  const { Text } = require('react-native');
  return { EmptyState: ({ title }: { title: string }) => <Text>{title}</Text> };
});

jest.mock('@/components/QueueItemRow', () => {
  const { Text } = require('react-native');
  return { QueueItemRow: ({ track }: { track: { title: string } }) => <Text>{track.title}</Text> };
});

jest.mock('@/components/AlbumInfoContent', () => {
  const { Text } = require('react-native');
  return {
    AlbumInfoContent: ({ sanitizedNotes }: { sanitizedNotes: string | null }) => (
      <Text>{sanitizedNotes ? `AlbumInfoContent: ${sanitizedNotes}` : 'AlbumInfoContent'}</Text>
    ),
  };
});

jest.mock('@/components/LyricsContent', () => {
  const { Text } = require('react-native');
  return { LyricsContent: () => <Text>LyricsContent</Text> };
});

jest.mock('@/store/lyricsStore', () => {
  const fetchLyrics = jest.fn();
  const state = {
    entries: {},
    loading: {},
    errors: {},
    fetchLyrics,
    clearLyrics: jest.fn(),
  };
  const store = (selector: (s: typeof state) => unknown) => selector(state);
  store.getState = () => state;
  store.setState = jest.fn();
  return { lyricsStore: store };
});

jest.mock('@/services/playerService', () => ({
  clearQueue: jest.fn(),
  retryPlayback: jest.fn(),
  skipToNext: jest.fn(),
  skipToPrevious: jest.fn(),
  togglePlayPause: jest.fn(),
}));

jest.mock('@shopify/flash-list', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    FlashList: React.forwardRef(function MockFlashList(
      { data, renderItem, keyExtractor }: {
        data: unknown[];
        renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
        keyExtractor?: (item: unknown, index: number) => string;
      },
      _ref: unknown,
    ) {
      return (
        <View testID="flash-list">
          {data?.map((item: unknown, index: number) => (
            <View key={keyExtractor ? keyExtractor(item, index) : String(index)}>
              {renderItem({ item, index })}
            </View>
          ))}
        </View>
      );
    }),
  };
});

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';

import { appStateStore } from '@/store/appStateStore';
import { lyricsStore } from '@/store/lyricsStore';
import { offlineModeStore } from '@/store/offlineModeStore';
import { playbackSettingsStore } from '@/store/playbackSettingsStore';
import { playerStore } from '@/store/playerStore';
import { skipToNext, togglePlayPause } from '@/services/playerService';
import { type Child } from '@/services/subsonicService';

// Must import after mocks
const { PlayerTabletPortrait } = require('@/screens/player/player-tablet-portrait');

const fetchLyrics = lyricsStore.getState().fetchLyrics as jest.Mock;
const lyricsState = lyricsStore.getState() as unknown as { entries: Record<string, unknown> };

const MOCK_TRACK: Child = {
  id: 'track-1',
  title: 'Test Song',
  artist: 'Test Artist',
  album: 'Test Album',
  albumId: 'album-1',
  coverArt: 'cover-1',
  isDir: false,
  parent: '',
} as Child;

const MOCK_QUEUE: Child[] = [
  MOCK_TRACK,
  { ...MOCK_TRACK, id: 'track-2', title: 'Second Song' } as Child,
];

const STORED_LYRICS = { synced: false, lines: [], offsetMs: 0, source: 'classic' };

beforeEach(() => {
  jest.clearAllMocks();
  lyricsState.entries = {};
  mockAlbumInfo.entry = undefined;
  mockPlaybackState.isPlaying = true;
  mockPlaybackState.isBuffering = false;
  appStateStore.setState({ isActive: true });
  offlineModeStore.setState({ offlineMode: false });
  playbackSettingsStore.setState({ showSkipIntervalButtons: true, showSleepTimerButton: true });
  playerStore.setState({
    currentTrack: MOCK_TRACK,
    currentTrackIndex: 0,
    queue: MOCK_QUEUE,
  });
});

describe('PlayerTabletPortrait', () => {
  it('renders the empty state when nothing is playing', () => {
    playerStore.setState({ currentTrack: null });
    const { getByText } = render(<PlayerTabletPortrait />);

    expect(getByText('Nothing Playing')).toBeTruthy();
    expect(fetchLyrics).not.toHaveBeenCalled();
  });

  it('renders the hero and the queue by default, and loads lyrics for the track', () => {
    const { getByText, getAllByText, getByLabelText } = render(<PlayerTabletPortrait />);

    expect(getAllByText('Test Song').length).toBeGreaterThanOrEqual(1);
    expect(getByText('Test Artist')).toBeTruthy();
    expect(getByText('Second Song')).toBeTruthy();
    expect(getByLabelText('Show queue').props.accessibilityState).toEqual({ selected: true });
    expect(fetchLyrics).toHaveBeenCalledWith('track-1', 'Test Artist', 'Test Song');
  });

  it('switches between queue, info and lyrics', () => {
    const { getByLabelText, getByText, queryByText } = render(<PlayerTabletPortrait />);

    act(() => {
      fireEvent.press(getByLabelText('Show album info'));
    });
    expect(getByText('AlbumInfoContent')).toBeTruthy();

    act(() => {
      fireEvent.press(getByLabelText('Show lyrics'));
    });
    expect(getByText('LyricsContent')).toBeTruthy();

    act(() => {
      fireEvent.press(getByLabelText('Show queue'));
    });
    expect(queryByText('LyricsContent')).toBeNull();
    expect(getByText('Second Song')).toBeTruthy();
  });

  it('passes server notes to the info view, falling back to enriched notes', () => {
    mockAlbumInfo.entry = { albumInfo: { notes: 'Server notes' }, enrichedNotes: 'Wiki notes' };
    const { getByLabelText, getByText, rerender } = render(<PlayerTabletPortrait />);
    act(() => {
      fireEvent.press(getByLabelText('Show album info'));
    });
    expect(getByText('AlbumInfoContent: Server notes')).toBeTruthy();

    mockAlbumInfo.entry = { albumInfo: { notes: '' }, enrichedNotes: 'Wiki notes' };
    rerender(<PlayerTabletPortrait />);
    expect(getByText('AlbumInfoContent: Wiki notes')).toBeTruthy();
  });

  it('wires the queue actions and transport controls', () => {
    const { getByLabelText, getByText } = render(<PlayerTabletPortrait />);

    fireEvent.press(getByLabelText('Share queue'));
    expect(mockActions.handleShareQueue).toHaveBeenCalled();
    fireEvent.press(getByText('Clear'));
    expect(mockActions.handleClearQueue).toHaveBeenCalled();

    fireEvent.press(getByText('pause'));
    expect(togglePlayPause).toHaveBeenCalled();
    fireEvent.press(getByText('play-forward'));
    expect(skipToNext).toHaveBeenCalled();
  });

  it('shows the play icon when paused and a spinner while buffering', () => {
    mockPlaybackState.isPlaying = false;
    const { getByText, rerender, queryByText } = render(<PlayerTabletPortrait />);
    expect(getByText('play')).toBeTruthy();

    mockPlaybackState.isBuffering = true;
    rerender(<PlayerTabletPortrait />);
    expect(queryByText('play')).toBeNull();
  });

  it('hides the optional skip-interval and sleep-timer buttons when turned off', () => {
    playbackSettingsStore.setState({ showSkipIntervalButtons: false, showSleepTimerButton: false });
    const { queryByTestId } = render(<PlayerTabletPortrait />);

    expect(queryByTestId('skip-interval')).toBeNull();
    expect(queryByTestId('sleep-timer-button')).toBeNull();
  });

  it('closes when the queue is cleared from elsewhere', () => {
    render(<PlayerTabletPortrait />);

    act(() => {
      playerStore.setState({ currentTrack: null });
    });

    expect(mockBack).toHaveBeenCalled();
  });

  describe('offline', () => {
    it('shows Info and hides Lyrics when none are stored', () => {
      offlineModeStore.setState({ offlineMode: true });
      const { getByLabelText, queryByLabelText } = render(<PlayerTabletPortrait />);

      expect(getByLabelText('Show album info')).toBeTruthy();
      expect(queryByLabelText('Show lyrics')).toBeNull();
    });

    it('shows Lyrics when they are stored', () => {
      lyricsState.entries = { 'track-1': STORED_LYRICS };
      offlineModeStore.setState({ offlineMode: true });
      const { getByLabelText } = render(<PlayerTabletPortrait />);

      expect(getByLabelText('Show lyrics')).toBeTruthy();
    });

    it('falls back to the queue when going offline on Lyrics with none stored', () => {
      const { getByLabelText, queryByLabelText, queryByText } = render(<PlayerTabletPortrait />);
      act(() => {
        fireEvent.press(getByLabelText('Show lyrics'));
      });
      expect(queryByText('LyricsContent')).not.toBeNull();

      act(() => {
        offlineModeStore.setState({ offlineMode: true });
      });

      expect(queryByLabelText('Show lyrics')).toBeNull();
      expect(queryByText('LyricsContent')).toBeNull();
      expect(getByLabelText('Show queue').props.accessibilityState).toEqual({ selected: true });
    });

    it('keeps the Info view when going offline', () => {
      const { getByLabelText, queryByText } = render(<PlayerTabletPortrait />);
      act(() => {
        fireEvent.press(getByLabelText('Show album info'));
      });

      act(() => {
        offlineModeStore.setState({ offlineMode: true });
      });

      expect(queryByText('AlbumInfoContent')).not.toBeNull();
    });
  });
});
