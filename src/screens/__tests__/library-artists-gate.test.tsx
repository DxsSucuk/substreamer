jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

jest.mock('expo-router/react-navigation', () => ({ useIsFocused: () => true }));

// The four segment screens have their own suites; here they only need to be
// distinguishable, so the gate's two branches can be told apart.
jest.mock('../album-library-list', () => ({ AlbumLibraryListScreen: () => null }));
jest.mock('../playlist-list', () => ({ PlaylistListScreen: () => null }));
jest.mock('../song-library-list', () => ({ SongLibraryListScreen: () => null }));
jest.mock('../artist-list', () => {
  const { Text } = require('react-native');
  return {
    ArtistListScreen: ({
      downloadedOnly,
      favoritesOnly,
    }: {
      downloadedOnly?: boolean;
      favoritesOnly?: boolean;
    }) => (
      <Text testID="artist-list">{`downloaded:${downloadedOnly} favorites:${favoritesOnly}`}</Text>
    ),
  };
});

import React from 'react';
import { act, fireEvent, render, waitFor, type RenderAPI } from '@testing-library/react-native';

import { filterBarStore } from '../../store/filterBarStore';
import { layoutPreferencesStore } from '../../store/layoutPreferencesStore';
import { offlineModeStore } from '../../store/offlineModeStore';
import { LibraryScreen } from '../library';

/** Open the Artists segment. The screen defers segment content past an idle window
 *  (`runWhenIdle`), so callers assert inside `waitFor`; until it elapses only a spinner is
 *  mounted. */
const showArtists = (): RenderAPI => {
  const r = render(<LibraryScreen />);
  fireEvent.press(r.getByText('Artists'));
  return r;
};

const listProps = (r: RenderAPI): string => {
  const node = r.getByTestId('artist-list');
  return String(node.props.children);
};

beforeEach(() => {
  filterBarStore.setState({ downloadedOnly: false, favoritesOnly: false, hideDownloaded: true });
  offlineModeStore.setState({ offlineMode: false });
});

/** The Artists segment lists the downloaded artists under the Downloaded filter (and so
 *  offline, which enforces that filter), and keeps the Downloaded chip available. */
describe('LibraryScreen — the Artists segment under the Downloaded filter', () => {
  it('renders the unfiltered artist list when no filter is on', async () => {
    const r = showArtists();
    await waitFor(() => expect(r.queryByTestId('artist-list')).not.toBeNull());
    expect(listProps(r)).toBe('downloaded:false favorites:false');
  });

  it('passes the Downloaded filter to the artist list, online', async () => {
    filterBarStore.setState({ downloadedOnly: true });
    const r = showArtists();
    await waitFor(() => expect(r.queryByTestId('artist-list')).not.toBeNull());
    expect(listProps(r)).toBe('downloaded:true favorites:false');
  });

  it('passes the Downloaded filter to the artist list, offline', async () => {
    offlineModeStore.setState({ offlineMode: true });
    filterBarStore.setState({ downloadedOnly: true }); // offline enforces this
    const r = showArtists();
    await waitFor(() => expect(r.queryByTestId('artist-list')).not.toBeNull());
    expect(listProps(r)).toBe('downloaded:true favorites:false');
  });

  it('passes both filters through together', async () => {
    filterBarStore.setState({ downloadedOnly: true, favoritesOnly: true });
    const r = showArtists();
    await waitFor(() => expect(r.queryByTestId('artist-list')).not.toBeNull());
    expect(listProps(r)).toBe('downloaded:true favorites:true');
  });

  it("flips each segment's layout through the filter bar toggle", async () => {
    const r = render(<LibraryScreen />);
    for (const [label, key] of [
      ['Songs', 'songLayout'],
      ['Albums', 'albumLayout'],
      ['Artists', 'artistLayout'],
      ['Playlists', 'playlistLayout'],
    ] as const) {
      fireEvent.press(r.getByText(label));
      for (const start of ['list', 'grid'] as const) {
        act(() => {
          layoutPreferencesStore.setState({ [key]: start });
        });
        act(() => {
          filterBarStore.getState().layoutToggle!.onToggle();
        });
        expect(layoutPreferencesStore.getState()[key]).toBe(start === 'list' ? 'grid' : 'list');
      }
    }
    await waitFor(() => expect(r.queryByText('Artists')).not.toBeNull());
  });

  it('keeps the Downloaded chip on the Artists segment', async () => {
    const r = showArtists();
    await waitFor(() => expect(r.queryByTestId('artist-list')).not.toBeNull());
    expect(filterBarStore.getState().hideDownloaded).toBe(false);
  });
});
