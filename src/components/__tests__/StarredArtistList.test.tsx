jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

import React from 'react';
import { render, act, waitFor } from '@testing-library/react-native';

let artistProps: {
  items: { id: string }[];
  onEndReached?: () => void;
  replacesItems?: boolean;
};
jest.mock('../ArtistListView', () => ({
  ArtistListView: (p: typeof artistProps) => {
    artistProps = p;
    return null;
  },
}));

import type { ArtistID3 } from 'subsonic-api';

import { ensureNormalizedSchema } from '../../db/createNormalizedTables';
import { markStarredArtists, replaceFavoriteArtists } from '../../db/repository/favorites';
import { upsertArtists } from '../../db/repository/artists';
import { getDb } from '../../store/persistence/db';
import { favoritesStore } from '../../store/favoritesStore';
import { musicCacheStore } from '../../store/musicCacheStore';
import { StarredArtistList } from '../StarredArtistList';

const db = () => getDb()!;
const artist = (id: string, extra: Partial<ArtistID3> = {}): ArtistID3 => ({
  id,
  name: `Artist ${id}`,
  albumCount: 1,
  ...extra,
});

beforeAll(() => ensureNormalizedSchema(db()));

beforeEach(async () => {
  for (const t of ['artists', 'favorite_artists', 'cached_albums', 'cached_items']) {
    db().runSync(`DELETE FROM ${t}`);
  }
  favoritesStore.setState({ version: 0 });
  musicCacheStore.setState({ revision: 0 } as never);
  await upsertArtists(db(), [artist('lib-a'), artist('lib-b')]);
  await markStarredArtists(db(), [
    { id: 'lib-a', starredAt: 400 },
    { id: 'lib-b', starredAt: 100 },
  ]);
  await replaceFavoriteArtists(db(), [artist('rem-a', { starred: new Date(300) })]);
});

describe('StarredArtistList', () => {
  it('renders the merged first page, newest favourite first', async () => {
    render(<StarredArtistList downloadedOnly={false} includePartial={false} />);
    await waitFor(() => expect(artistProps.items).toHaveLength(3));
    expect(artistProps.items.map((a) => a.id)).toEqual(['lib-a', 'rem-a', 'lib-b']);
  });

  it('reloads when the membership version bumps', async () => {
    render(<StarredArtistList downloadedOnly={false} includePartial={false} />);
    await waitFor(() => expect(artistProps.items).toHaveLength(3));

    db().runSync("DELETE FROM artists WHERE id='lib-b'");
    await act(async () => {
      favoritesStore.setState({ version: 1 });
    });
    await waitFor(() => expect(artistProps.items).toHaveLength(2));
  });

  it('ignores downloads without the Downloaded filter — the full starred set renders', async () => {
    seedAlbumDownload('al1', 'lib-b');
    render(<StarredArtistList downloadedOnly={false} includePartial={false} />);
    await waitFor(() => expect(artistProps.items).toHaveLength(3));
    expect(artistProps.items.map((a) => a.id)).toEqual(['lib-a', 'rem-a', 'lib-b']);
    expect(artistProps.replacesItems).toBe(false);
  });
});

/** A downloaded album item by `artistId`; with `expected` above its one song it is partial. */
const seedAlbumDownload = (itemId: string, artistId: string, expected = 0): void => {
  db().runSync(
    'INSERT INTO cached_items (item_id, type, name, expected_song_count, last_sync_at, ' +
      'downloaded_at) VALUES (?, ?, ?, ?, ?, ?)',
    [itemId, 'album', 'A', expected, 0, 0],
  );
  db().runSync('INSERT INTO cached_albums (item_id, artist_id, artist) VALUES (?, ?, ?)', [
    itemId, artistId, `Artist ${artistId}`,
  ]);
};

describe('StarredArtistList under the Downloaded filter', () => {
  it('narrows to the starred artists that are downloaded, in starred order', async () => {
    seedAlbumDownload('al1', 'lib-b');
    seedAlbumDownload('al2', 'lib-a');
    seedAlbumDownload('al3', 'not-starred');
    render(<StarredArtistList downloadedOnly includePartial={false} />);
    await waitFor(() => expect(artistProps.items.map((a) => a.id)).toEqual(['lib-a', 'lib-b']));
    expect(artistProps.replacesItems).toBe(true);
  });

  it('applies the partial setting', async () => {
    seedAlbumDownload('al1', 'lib-a', 5); // 0 of 5 songs: partial
    const { rerender } = render(<StarredArtistList downloadedOnly includePartial={false} />);
    await waitFor(() => expect(artistProps.replacesItems).toBe(true));
    await waitFor(() => expect(artistProps.items).toEqual([]));
    rerender(<StarredArtistList downloadedOnly includePartial />);
    await waitFor(() => expect(artistProps.items.map((a) => a.id)).toEqual(['lib-a']));
  });

  it('re-reads when a download lands', async () => {
    render(<StarredArtistList downloadedOnly includePartial={false} />);
    await waitFor(() => expect(artistProps.replacesItems).toBe(true));
    await waitFor(() => expect(artistProps.items).toEqual([]));
    seedAlbumDownload('al1', 'lib-b');
    await act(async () => {
      musicCacheStore.setState({ revision: 1 } as never);
    });
    await waitFor(() => expect(artistProps.items.map((a) => a.id)).toEqual(['lib-b']));
  });
});
