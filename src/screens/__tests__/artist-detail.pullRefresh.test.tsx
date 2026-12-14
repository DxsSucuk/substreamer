jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

/**
 * Pull to refresh must refresh the cached hero cover under the artist's coverArt id,
 * which is the cache key. On Navidrome that id differs from the artist id.
 *
 * The screen's chrome is stubbed down to the FlashList so its RefreshControl can be
 * captured and fired.
 */

import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';

import type { ArtistBase } from '../../db/repository/details';

let mockRefreshControl: React.ReactElement<{ onRefresh: () => void }> | undefined;

// The header also nests horizontal FlashLists; only the outer list carries the RefreshControl.
jest.mock('@shopify/flash-list', () => {
  const { View } = require('react-native');
  return {
    FlashList: ({
      ListHeaderComponent,
      refreshControl,
    }: {
      ListHeaderComponent?: React.ReactNode;
      refreshControl?: React.ReactElement<{ onRefresh: () => void }>;
    }) => {
      if (refreshControl) mockRefreshControl = refreshControl;
      return <View>{ListHeaderComponent}</View>;
    },
  };
});

jest.mock('expo-router', () => {
  const { View } = require('react-native');
  const Toolbar = ({ children }: { children: React.ReactNode }) => <View>{children}</View>;
  Toolbar.Button = () => null;
  Toolbar.View = ({ children }: { children: React.ReactNode }) => <View>{children}</View>;
  return {
    Stack: { Toolbar },
    useLocalSearchParams: () => ({ id: 'ar1' }),
    useNavigation: () => ({ setOptions: jest.fn() }),
  };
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
      inputBg: '#222',
      primary: '#1D9BF0',
      red: '#e91429',
    },
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../hooks/useTransitionComplete', () => ({ useTransitionComplete: () => true }));
jest.mock('../../hooks/useIsStarred', () => ({ useIsStarred: () => false }));
jest.mock('../../hooks/useLayoutMode', () => ({ useLayoutMode: () => 'compact' }));
jest.mock('../../hooks/useRefreshControlKey', () => ({ useRefreshControlKey: () => 0 }));

jest.mock('../../components/AlbumRow', () => ({ AlbumRow: () => null }));
jest.mock('../../components/ArtistCard', () => ({ ArtistCard: () => null }));
jest.mock('../../components/SongCard', () => ({ SongCard: () => null }));
jest.mock('../../components/CachedImage', () => ({ CachedImage: () => null }));
jest.mock('../../components/PillToggle', () => ({ PillToggle: () => null }));
jest.mock('../../components/SectionTitle', () => ({ SectionTitle: () => null }));
jest.mock('../../components/DetailScreenBackground', () => ({ DetailScreenBackground: () => null }));
jest.mock('../../components/BottomChrome', () => ({ BottomChrome: () => null }));
jest.mock('../../components/MoreOptionsButton', () => ({ MoreOptionsButton: () => null }));
jest.mock('../../components/EmptyState', () => ({ EmptyState: () => null }));
jest.mock('../../components/DetailHeroButtons', () => ({
  PlayAllButton: () => null,
  ShufflePlayButton: () => null,
}));
jest.mock('../../components/SwipeableRow', () => ({ closeOpenRow: jest.fn() }));

jest.mock('../../services/detailFetchService', () => ({
  fetchArtistBase: jest.fn(),
  fetchArtistInfo: jest.fn(async () => null),
  fetchArtistBio: jest.fn(async () => null),
  fetchArtistTopSongs: jest.fn(async () => null),
}));
jest.mock('../../services/imageCacheService', () => ({
  refreshCoverArt: jest.fn(async () => undefined),
}));
jest.mock('../../services/moreOptionsService', () => ({
  playAllByArtist: jest.fn(),
  playMoreByArtist: jest.fn(),
  toggleStar: jest.fn(),
}));
jest.mock('../../services/playerService', () => ({ playTrack: jest.fn() }));

// The pull's 2s minimum spinner delay would outlive the test.
jest.mock('../../utils/stringHelpers', () => ({
  ...jest.requireActual('../../utils/stringHelpers'),
  minDelay: () => Promise.resolve(),
}));

jest.mock('../../store/persistence/db', () => ({ getDb: () => null }));
jest.mock('../../db/repository/details', () => ({ getArtistBase: jest.fn() }));
jest.mock('../../store/layoutPreferencesStore', () => ({
  layoutPreferencesStore: { getState: () => ({ artistAlbumSortOrder: 'newest' }) },
}));
jest.mock('../../store/moreOptionsStore', () => ({
  moreOptionsStore: { getState: () => ({ show: jest.fn() }) },
}));
jest.mock('../../store/offlineModeStore', () => ({
  offlineModeStore: Object.assign(
    (sel: (s: { offlineMode: boolean }) => unknown) => sel({ offlineMode: false }),
    { getState: () => ({ offlineMode: false }) },
  ),
}));
jest.mock('../../store/playbackSettingsStore', () => ({
  playbackSettingsStore: Object.assign(
    (sel: (s: { artistPlayMode: string }) => unknown) => sel({ artistPlayMode: 'topSongs' }),
    { getState: () => ({ artistPlayMode: 'topSongs', setArtistPlayMode: jest.fn() }) },
  ),
}));

import { ArtistDetailScreen } from '../artist-detail';
import { fetchArtistBase } from '../../services/detailFetchService';
import { refreshCoverArt } from '../../services/imageCacheService';

function artistBase(coverArt: string | undefined): ArtistBase {
  return {
    artist: {
      id: 'ar1',
      name: 'John Coltrane',
      albumCount: 0,
      coverArt,
      artistImageUrl: undefined,
      starred: undefined,
      userRating: undefined,
      musicBrainzId: undefined,
      sortName: undefined,
      roles: undefined,
    },
    albums: [],
  };
}

async function pullToRefresh() {
  render(<ArtistDetailScreen />);
  await waitFor(() => expect(mockRefreshControl).toBeDefined());
  await act(async () => {
    mockRefreshControl!.props.onRefresh();
  });
  await waitFor(() =>
    expect(fetchArtistBase).toHaveBeenCalledWith('ar1', { force: true }),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRefreshControl = undefined;
});

describe('ArtistDetailScreen — pull to refresh', () => {
  it('refreshes the cached cover under the artist coverArt id, not the artist id', async () => {
    jest.mocked(fetchArtistBase).mockResolvedValue(artistBase('ar-ar1_5f1c'));

    await pullToRefresh();

    await waitFor(() =>
      expect(refreshCoverArt).toHaveBeenCalledWith('ar-ar1_5f1c', 'artist-detail-pull'),
    );
    expect(refreshCoverArt).not.toHaveBeenCalledWith('ar1', expect.anything());
  });

  it('does not refresh a cover when the artist has no coverArt', async () => {
    jest.mocked(fetchArtistBase).mockResolvedValue(artistBase(undefined));

    await pullToRefresh();

    expect(refreshCoverArt).not.toHaveBeenCalled();
  });
});
