jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

/**
 * Pull to refresh must refresh the cached hero cover under the album's coverArt id,
 * which is the cache key. On Navidrome that id differs from the album id.
 *
 * The screen's chrome is stubbed down to the FlashList so its RefreshControl can be
 * captured and fired.
 */

import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';

import type { AlbumWithSongsID3, Child } from '../../services/subsonicService';

let mockRefreshControl: React.ReactElement<{ onRefresh: () => void }> | undefined;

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
    useLocalSearchParams: () => ({ id: 'a1' }),
    useNavigation: () => ({ setOptions: jest.fn() }),
    useRouter: () => ({ push: jest.fn() }),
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
jest.mock('../../hooks/useDownloadStatus', () => ({ useDownloadStatus: () => 'none' }));
jest.mock('../../hooks/useIsStarred', () => ({ useIsStarred: () => false }));
jest.mock('../../hooks/useLayoutMode', () => ({ useLayoutMode: () => 'compact' }));
jest.mock('../../hooks/useRefreshControlKey', () => ({ useRefreshControlKey: () => 0 }));

jest.mock('../../components/CachedImage', () => ({ CachedImage: () => null }));
jest.mock('../../components/MarqueeText', () => {
  const { Text } = require('react-native');
  return { MarqueeText: ({ children }: { children: React.ReactNode }) => <Text>{children}</Text> };
});
jest.mock('../../components/TrackRow', () => ({ TrackRow: () => null }));
jest.mock('../../components/DetailScreenBackground', () => ({ DetailScreenBackground: () => null }));
jest.mock('../../components/BottomChrome', () => ({ BottomChrome: () => null }));
jest.mock('../../components/DownloadButton', () => ({ DownloadButton: () => null }));
jest.mock('../../components/MoreOptionsButton', () => ({ MoreOptionsButton: () => null }));
jest.mock('../../components/EmptyState', () => ({ EmptyState: () => null }));
jest.mock('../../components/DetailHeroButtons', () => ({
  PlayAllButton: () => null,
  ShufflePlayButton: () => null,
}));
jest.mock('../../components/SwipeableRow', () => ({ closeOpenRow: jest.fn() }));

jest.mock('../../services/detailFetchService', () => ({
  fetchAlbumDetail: jest.fn(),
}));
jest.mock('../../services/imageCacheService', () => ({
  refreshCoverArt: jest.fn(async () => undefined),
}));
jest.mock('../../services/moreOptionsService', () => ({ toggleStar: jest.fn() }));
jest.mock('../../services/musicCacheService', () => ({ enqueueAlbumDownload: jest.fn() }));
jest.mock('../../services/playerService', () => ({ playTrack: jest.fn() }));

// The pull's 2s minimum spinner delay would outlive the test.
jest.mock('../../utils/stringHelpers', () => ({
  ...jest.requireActual('../../utils/stringHelpers'),
  minDelay: () => Promise.resolve(),
}));

jest.mock('../../store/persistence/db', () => ({ getDb: () => null }));
jest.mock('../../db/repository/details', () => ({ getAlbumDetail: jest.fn() }));
jest.mock('../../store/moreOptionsStore', () => ({
  moreOptionsStore: { getState: () => ({ show: jest.fn() }) },
}));
jest.mock('../../store/offlineModeStore', () => ({
  offlineModeStore: Object.assign(
    (sel: (s: { offlineMode: boolean }) => unknown) => sel({ offlineMode: false }),
    { getState: () => ({ offlineMode: false }) },
  ),
}));

import { AlbumDetailScreen } from '../album-detail';
import { fetchAlbumDetail } from '../../services/detailFetchService';
import { refreshCoverArt } from '../../services/imageCacheService';

const baseAlbum: AlbumWithSongsID3 = {
  id: 'a1',
  name: 'Blue Train',
  artist: 'John Coltrane',
  artistId: 'ar1',
  songCount: 1,
  duration: 180,
  song: [{ id: 's1', title: 'Blue Train', track: 1, duration: 180 } as Child],
};

async function pullToRefresh() {
  render(<AlbumDetailScreen />);
  await waitFor(() => expect(mockRefreshControl).toBeDefined());
  await act(async () => {
    mockRefreshControl!.props.onRefresh();
  });
  await waitFor(() =>
    expect(fetchAlbumDetail).toHaveBeenCalledWith('a1', { force: true }),
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRefreshControl = undefined;
});

describe('AlbumDetailScreen — pull to refresh', () => {
  it('refreshes the cached cover under the album coverArt id, not the album id', async () => {
    jest.mocked(fetchAlbumDetail).mockResolvedValue({ ...baseAlbum, coverArt: 'al-a1_5f1c' });

    await pullToRefresh();

    await waitFor(() =>
      expect(refreshCoverArt).toHaveBeenCalledWith('al-a1_5f1c', 'album-detail-pull'),
    );
    expect(refreshCoverArt).not.toHaveBeenCalledWith('a1', expect.anything());
  });

  it('does not refresh a cover when the album has no coverArt', async () => {
    jest.mocked(fetchAlbumDetail).mockResolvedValue({ ...baseAlbum });

    await pullToRefresh();

    expect(refreshCoverArt).not.toHaveBeenCalled();
  });
});
