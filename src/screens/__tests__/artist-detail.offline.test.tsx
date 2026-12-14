jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

/**
 * Offline, the artist page shows what is on disk: its base is read through the offline
 * reader (downloaded albums only), and a switch to or from offline re-reads the base and
 * re-runs the parts (offline top songs are the downloaded ones).
 *
 * The screen's chrome is stubbed down to the FlashList so the album list it is handed can
 * be read.
 */

import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';

import type { ArtistBase } from '../../db/repository/details';

let mockAlbumIds: string[] | undefined;

// The header nests horizontal FlashLists; only the outer list carries the header.
jest.mock('@shopify/flash-list', () => {
  const { View } = require('react-native');
  return {
    FlashList: ({
      data,
      ListHeaderComponent,
    }: {
      data: { id: string }[];
      ListHeaderComponent?: React.ReactNode;
    }) => {
      if (ListHeaderComponent) mockAlbumIds = data.map((a) => a.id);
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
  fetchArtistBase: jest.fn(async () => null),
  fetchArtistInfo: jest.fn(async () => null),
  fetchArtistBio: jest.fn(async () => null),
  fetchArtistTopSongs: jest.fn(async () => null),
  getOfflineArtistBase: jest.fn(),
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

jest.mock('../../store/persistence/db', () => ({ getDb: () => ({}) }));
jest.mock('../../db/repository/details', () => ({ getArtistBase: jest.fn() }));
jest.mock('../../store/layoutPreferencesStore', () => ({
  layoutPreferencesStore: { getState: () => ({ artistAlbumSortOrder: 'newest' }) },
}));
jest.mock('../../store/moreOptionsStore', () => ({
  moreOptionsStore: { getState: () => ({ show: jest.fn() }) },
}));
jest.mock('../../store/offlineModeStore', () => {
  const { create } = require('zustand');
  return { offlineModeStore: create(() => ({ offlineMode: false })) };
});
jest.mock('../../store/playbackSettingsStore', () => ({
  playbackSettingsStore: Object.assign(
    (sel: (s: { artistPlayMode: string }) => unknown) => sel({ artistPlayMode: 'topSongs' }),
    { getState: () => ({ artistPlayMode: 'topSongs', setArtistPlayMode: jest.fn() }) },
  ),
}));

import { ArtistDetailScreen } from '../artist-detail';
import { getArtistBase } from '../../db/repository/details';
import { fetchArtistTopSongs, getOfflineArtistBase } from '../../services/detailFetchService';
import { offlineModeStore } from '../../store/offlineModeStore';

function base(albumIds: string[]): ArtistBase {
  return {
    artist: {
      id: 'ar1',
      name: 'John Coltrane',
      albumCount: albumIds.length,
      coverArt: undefined,
      artistImageUrl: undefined,
      starred: undefined,
      userRating: undefined,
      musicBrainzId: undefined,
      sortName: undefined,
      roles: undefined,
    },
    albums: albumIds.map((id) => ({ id, name: id }) as ArtistBase['albums'][number]),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAlbumIds = undefined;
  offlineModeStore.setState({ offlineMode: false });
  jest.mocked(getArtistBase).mockResolvedValue(base(['lib1', 'lib2']));
  jest.mocked(getOfflineArtistBase).mockResolvedValue(base(['lib1']));
});

describe('ArtistDetailScreen — offline', () => {
  it('reads the base through the offline reader when offline', async () => {
    offlineModeStore.setState({ offlineMode: true });
    render(<ArtistDetailScreen />);
    await waitFor(() => expect(mockAlbumIds).toEqual(['lib1']));
    expect(getOfflineArtistBase).toHaveBeenCalledWith('ar1');
    expect(getArtistBase).not.toHaveBeenCalled();
  });

  it('reads the library base when online', async () => {
    render(<ArtistDetailScreen />);
    await waitFor(() => expect(mockAlbumIds).toEqual(['lib1', 'lib2']));
    expect(getOfflineArtistBase).not.toHaveBeenCalled();
  });

  it('re-reads the base and re-runs top songs on an offline switch', async () => {
    render(<ArtistDetailScreen />);
    await waitFor(() => expect(mockAlbumIds).toEqual(['lib1', 'lib2']));
    expect(fetchArtistTopSongs).toHaveBeenCalledTimes(1);

    await act(async () => {
      offlineModeStore.setState({ offlineMode: true });
    });

    await waitFor(() => expect(mockAlbumIds).toEqual(['lib1']));
    expect(fetchArtistTopSongs).toHaveBeenCalledTimes(2);
  });
});
