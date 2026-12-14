jest.mock('../../store/persistence/kvStorage', () =>
  require('../../store/persistence/__mocks__/kvStorage'),
);

/** The list view has its own suite; record what it is handed on EVERY render. The
 *  regression is a single frame, so the render history — not the final state — is
 *  the assertion. */
interface ArtistRender {
  items: { id: string }[];
  loading?: boolean;
  emptyMessage?: string;
  emptySubtitle?: string;
  toArtist?: (item: never) => { id: string; name: string; albumCount?: number };
  sortKeyOf?: (item: never) => string;
  showAlphabetScroller?: boolean;
  replacesItems?: boolean;
  onRefresh?: () => Promise<void>;
  onEndReached?: () => Promise<unknown>;
  onStartReached?: () => Promise<unknown>;
  onSeekLetter?: (letter: string) => Promise<unknown>;
  onScrollToTop?: () => Promise<boolean>;
}
const mockRenders: ArtistRender[] = [];
jest.mock('../../components/ArtistListView', () => ({
  ArtistListView: (p: ArtistRender) => {
    mockRenders.push(p);
    return null;
  },
}));

// The unfiltered branch fetches on browse when the table is empty; that path has its own
// suite and would put a network call in the middle of a copy assertion.
jest.mock('../../services/normalizedLibrarySync', () => ({ refreshArtistLibrary: jest.fn() }));
const mockOnPullToRefresh = jest.fn(async (_scope: string) => undefined);
jest.mock('../../services/dataSyncService', () => ({
  onPullToRefresh: (scope: string) => mockOnPullToRefresh(scope),
}));

import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';

import type { ArtistID3 } from 'subsonic-api';

import { ensureNormalizedSchema } from '../../db/createNormalizedTables';
import { upsertArtists } from '../../db/repository/artists';
import { markStarredArtists } from '../../db/repository/favorites';
import { getDb } from '../../store/persistence/db';
import { favoritesStore } from '../../store/favoritesStore';
import { layoutPreferencesStore } from '../../store/layoutPreferencesStore';
import { musicCacheStore } from '../../store/musicCacheStore';
import { syncStatusStore } from '../../store/syncStatusStore';
import { ArtistListScreen } from '../artist-list';

const db = () => getDb()!;
const artist = (id: string, extra: Partial<ArtistID3> = {}): ArtistID3 => ({
  id,
  name: `Artist ${id}`,
  albumCount: 1,
  ...extra,
});

/** A downloaded album owned by `artistId`, in SQL. With `expected` above zero (and no
 *  songs) it is a partial download. */
const markDownloadedInDb = (id: string, artistId: string, expected = 0): void => {
  db().runSync(
    'INSERT INTO cached_items (item_id, type, name, expected_song_count, last_sync_at, ' +
      'downloaded_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, 'album', `Album ${id}`, expected, 0, 0],
  );
  db().runSync('INSERT INTO cached_albums (item_id, artist_id) VALUES (?, ?)', [id, artistId]);
};

/** The last render's props — `mockRenders` grows for the life of a test. */
const latest = (): ArtistRender => mockRenders[mockRenders.length - 1];

beforeAll(() => ensureNormalizedSchema(db()));

beforeEach(() => {
  mockRenders.length = 0;
  for (const t of ['artists', 'favorite_artists', 'cached_items', 'cached_albums', 'cached_artists']) {
    db().runSync(`DELETE FROM ${t}`);
  }
  favoritesStore.setState({ version: 0 });
  musicCacheStore.setState({ revision: 0 } as never);
  layoutPreferencesStore.setState({ includePartialInDownloadedFilter: false });
  mockOnPullToRefresh.mockClear();
});

describe('ArtistListScreen — favourites filter never flashes the empty state', () => {
  beforeEach(async () => {
    await upsertArtists(db(), [artist('star-a'), artist('plain-b')]);
    await markStarredArtists(db(), [{ id: 'star-a', starredAt: 400 }]);
  });

  it('is already loading on the FIRST render, before the SQL read resolves', async () => {
    render(<ArtistListScreen favoritesOnly />);
    // The read runs in an effect, i.e. after this frame is on screen. Loading has to be
    // seeded true or the list falls through to "No artists found" with zero rows.
    expect(mockRenders[0]).toMatchObject({ items: [], loading: true });
    // Let the read land inside the test, so its state update isn't left for after it.
    await waitFor(() => expect(latest().loading).toBe(false));
  });

  it('is never handed an empty, non-loading list while the read is in flight', async () => {
    render(<ArtistListScreen favoritesOnly />);
    await waitFor(() => expect(latest().items).toHaveLength(1));
    // Every frame either has rows or says it is loading — the exact invariant that
    // keeps ArtistListView off its `ListEmptyComponent` branch.
    expect(mockRenders.filter((r) => r.items.length === 0 && !r.loading)).toEqual([]);
  });

  it('clears loading and renders the starred rows once the read resolves', async () => {
    render(<ArtistListScreen favoritesOnly />);
    await waitFor(() => expect(latest().items).toHaveLength(1));
    expect(latest().items.map((a) => a.id)).toEqual(['star-a']);
    expect(latest().loading).toBe(false);
  });

  it('reports a genuinely empty favourites set only AFTER the read completes', async () => {
    db().runSync('DELETE FROM artists');
    render(<ArtistListScreen favoritesOnly />);
    expect(mockRenders[0].loading).toBe(true);
    // The placeholder is correct here — it just must not appear before the answer is known.
    await waitFor(() => expect(latest().loading).toBe(false));
    expect(latest().items).toEqual([]);
  });
});

/**
 * A list emptied BY A FILTER is a different statement from a library with no artists in
 * it.
 */
describe('ArtistListScreen — empty-state copy', () => {
  it('says the FILTER emptied it, under Favourites', async () => {
    render(<ArtistListScreen favoritesOnly />);
    await waitFor(() => expect(latest().loading).toBe(false));
    expect(latest()).toMatchObject({
      items: [],
      emptyMessage: 'Nothing matches your filters',
      emptySubtitle: 'Try adjusting your filters, or pull to refresh',
    });
  });

  it('leaves the empty message to the list view when NO filter is on', async () => {
    // The regression guard: unfiltered, `ArtistListView`'s own `noArtistsFound` stands.
    // A past fetch is needed for the keyset list to call an empty table definitive.
    syncStatusStore.setState({ artistLibraryLastFetchedAt: 1, artistLibraryLoading: false });
    render(<ArtistListScreen />);
    await waitFor(() => expect(latest().loading).toBe(false));
    expect(latest().items).toEqual([]);
    expect(mockRenders.every((r) => r.emptyMessage === undefined)).toBe(true);
    expect(mockRenders.every((r) => r.emptySubtitle === undefined)).toBe(true);
  });
});

describe('ArtistListScreen — the unfiltered keyset browse', () => {
  // 130 artists: more than one 120-row page. Names sort as A000..A064, then M000..M064.
  beforeEach(async () => {
    const names = [
      ...Array.from({ length: 65 }, (_, i) => `A${String(i).padStart(3, '0')}`),
      ...Array.from({ length: 65 }, (_, i) => `M${String(i).padStart(3, '0')}`),
    ];
    await upsertArtists(db(), names.map((n) => artist(n.toLowerCase(), { name: n })));
    syncStatusStore.setState({ artistLibraryLastFetchedAt: 1, artistLibraryLoading: false });
  });

  const ids = (): string[] => latest().items.map((a) => a.id);

  it('pages forward, seeks a letter, pages back and resets to the top', async () => {
    render(<ArtistListScreen />);
    await waitFor(() => expect(latest().items).toHaveLength(120));
    // Already at the start: the list scrolls itself.
    let reset: boolean | undefined;
    await act(async () => {
      reset = await latest().onScrollToTop!();
    });
    expect(reset).toBe(false);

    await act(async () => {
      await latest().onEndReached!();
    });
    expect(latest().items).toHaveLength(130);
    // Everything is loaded: a further page is a no-op.
    await act(async () => {
      await latest().onEndReached!();
    });
    expect(latest().items).toHaveLength(130);

    await act(async () => {
      await latest().onSeekLetter!('M');
    });
    expect(ids()[0]).toBe('m000');
    expect(latest().items).toHaveLength(65);

    await act(async () => {
      await latest().onStartReached!();
    });
    expect(latest().items).toHaveLength(130);
    expect(ids()[0]).toBe('a000');

    await act(async () => {
      await latest().onSeekLetter!('M');
    });
    await act(async () => {
      reset = await latest().onScrollToTop!();
    });
    expect(reset).toBe(true);
    expect(ids()[0]).toBe('a000');
  });

  it('refreshes the artist library and reloads the first page', async () => {
    render(<ArtistListScreen />);
    await waitFor(() => expect(latest().items).toHaveLength(120));
    await act(async () => {
      await latest().onSeekLetter!('M');
    });
    await act(async () => {
      await latest().onRefresh!();
    });
    expect(mockOnPullToRefresh).toHaveBeenLastCalledWith('artists');
    expect(ids()[0]).toBe('a000');
  });

  it('reloads the window when an artist fetch lands', async () => {
    render(<ArtistListScreen />);
    await waitFor(() => expect(latest().items).toHaveLength(120));
    await upsertArtists(db(), [artist('0first', { name: '0First' })]);
    await act(async () => {
      syncStatusStore.setState({ artistLibraryLastFetchedAt: 2 });
    });
    await waitFor(() => expect(ids()[0]).toBe('0first'));
  });

  it('refreshes the favourites under the Favourites filter', async () => {
    render(<ArtistListScreen favoritesOnly />);
    await waitFor(() => expect(latest().loading).toBe(false));
    await act(async () => {
      await latest().onRefresh!();
    });
    expect(mockOnPullToRefresh).toHaveBeenLastCalledWith('favorites');
  });
});

describe('ArtistListScreen — favourites without the Downloaded filter', () => {
  it('ignores downloads: a downloaded artist that is not starred stays out', async () => {
    await upsertArtists(db(), [artist('star-a'), artist('plain-b')]);
    await markStarredArtists(db(), [{ id: 'star-a', starredAt: 400 }]);
    markDownloadedInDb('al1', 'plain-b');

    render(<ArtistListScreen favoritesOnly />);
    await waitFor(() => expect(latest().loading).toBe(false));
    expect(latest().items.map((a) => a.id)).toEqual(['star-a']);
  });
});

describe('ArtistListScreen — the Downloaded filter', () => {
  beforeEach(async () => {
    await upsertArtists(db(), [
      artist('zulu', { name: 'Zulu', albumCount: 9 }),
      artist('alpha', { name: 'The Alpha', albumCount: 4 }),
      artist('plain', { name: 'Plain' }),
    ]);
    markDownloadedInDb('al1', 'zulu');
    markDownloadedInDb('al2', 'alpha');
  });

  it('lists the downloaded artists A–Z on sort_title, with the scroller on that key', async () => {
    render(<ArtistListScreen downloadedOnly />);
    await waitFor(() => expect(latest().items).toHaveLength(2));
    const view = latest();
    expect(view.items.map((a) => a.id)).toEqual(['alpha', 'zulu']);
    expect(view.showAlphabetScroller).toBe(true);
    expect(view.items.map((r) => view.sortKeyOf!(r as never))).toEqual(['alpha', 'zulu']);
    // The data is replaced on every re-read, never appended.
    expect(view.replacesItems).toBe(true);
    expect(view).toMatchObject({
      emptyMessage: 'Nothing matches your filters',
      emptySubtitle: 'Try adjusting your filters, or pull to refresh',
    });
  });

  it('is loading on the first render and never empty-and-idle before the read lands', async () => {
    render(<ArtistListScreen downloadedOnly />);
    expect(mockRenders[0]).toMatchObject({ items: [], loading: true });
    await waitFor(() => expect(latest().items).toHaveLength(2));
    expect(mockRenders.filter((r) => r.items.length === 0 && !r.loading)).toEqual([]);
  });

  it('shows the library album count, else the number of downloaded albums', async () => {
    // Known only through its downloads: a captured name, no library row.
    db().runSync(
      'INSERT INTO cached_artists (artist_id, name, sort_title) VALUES (?, ?, ?)',
      ['ghost', 'Ghost', 'ghost'],
    );
    markDownloadedInDb('al3', 'ghost');
    markDownloadedInDb('al4', 'ghost');
    render(<ArtistListScreen downloadedOnly />);
    await waitFor(() => expect(latest().items).toHaveLength(3));
    const view = latest();
    const counts = view.items.map((r) => {
      const a = view.toArtist!(r as never);
      return [a.id, a.name, a.albumCount];
    });
    expect(counts).toEqual([
      ['alpha', 'The Alpha', 4],
      ['ghost', 'Ghost', 2],
      ['zulu', 'Zulu', 9],
    ]);
  });

  it('applies the partial setting', async () => {
    markDownloadedInDb('al5', 'plain', 3);
    render(<ArtistListScreen downloadedOnly />);
    await waitFor(() => expect(latest().items).toHaveLength(2));
    await act(async () => {
      layoutPreferencesStore.setState({ includePartialInDownloadedFilter: true });
    });
    await waitFor(() =>
      expect(latest().items.map((a) => a.id)).toEqual(['alpha', 'plain', 'zulu']),
    );
  });

  it('re-reads when the download tables change', async () => {
    render(<ArtistListScreen downloadedOnly />);
    await waitFor(() => expect(latest().items).toHaveLength(2));
    markDownloadedInDb('al6', 'plain');
    await act(async () => {
      musicCacheStore.setState({ revision: 1 } as never);
    });
    await waitFor(() => expect(latest().items).toHaveLength(3));
  });

  it('narrows to starred artists under Favourites as well, and follows the starred set', async () => {
    await markStarredArtists(db(), [
      { id: 'zulu', starredAt: 1 },
      { id: 'plain', starredAt: 2 },
    ]);
    render(<ArtistListScreen downloadedOnly favoritesOnly />);
    await waitFor(() => expect(latest().loading).toBe(false));
    expect(latest().items.map((a) => a.id)).toEqual(['zulu']);
    await markStarredArtists(db(), [{ id: 'alpha', starredAt: 3 }]);
    await act(async () => {
      favoritesStore.setState({ version: 1 });
    });
    await waitFor(() => expect(latest().items.map((a) => a.id)).toEqual(['alpha', 'zulu']));
  });

  it('refreshes the artist library, or the favourites under Favourites', async () => {
    const { rerender } = render(<ArtistListScreen downloadedOnly />);
    await waitFor(() => expect(latest().loading).toBe(false));
    await act(async () => {
      await latest().onRefresh!();
    });
    expect(mockOnPullToRefresh).toHaveBeenLastCalledWith('artists');
    rerender(<ArtistListScreen downloadedOnly favoritesOnly />);
    await waitFor(() => expect(latest().loading).toBe(false));
    await act(async () => {
      await latest().onRefresh!();
    });
    expect(mockOnPullToRefresh).toHaveBeenLastCalledWith('favorites');
  });
});

/** The favourites filter is A–Z, not newest-favourite-first: it is a LIBRARY tab view of
 *  the same list the keyset browse shows, so a filter toggle must not reorder it. */
describe('ArtistListScreen — the favourites filter replaces its rows', () => {
  it('turns off scroll anchoring for the favourites list', async () => {
    render(<ArtistListScreen favoritesOnly />);
    await waitFor(() => expect(latest().loading).toBe(false));
    expect(latest().replacesItems).toBe(true);
  });
});

describe('ArtistListScreen — the favourites filter is name-ordered', () => {
  it('orders A–Z regardless of when each artist was starred', async () => {
    await upsertArtists(db(), [
      artist('zulu', { name: 'Zulu' }),
      artist('alpha', { name: 'Alpha' }),
    ]);
    await markStarredArtists(db(), [
      { id: 'zulu', starredAt: 900 }, // newest — first under the Favourites TAB's order
      { id: 'alpha', starredAt: 100 },
    ]);
    render(<ArtistListScreen favoritesOnly />);
    await waitFor(() => expect(latest().items).toHaveLength(2));
    expect(latest().items.map((a) => a.id)).toEqual(['alpha', 'zulu']);
  });

  it('strips articles and leading punctuation, exactly as the browse list does', async () => {
    await upsertArtists(db(), [
      artist('the-b', { name: 'The Zebra' }),
      artist('quoted', { name: '"Alpaca"' }),
    ]);
    await markStarredArtists(db(), [
      { id: 'the-b', starredAt: 1 },
      { id: 'quoted', starredAt: 2 },
    ]);
    render(<ArtistListScreen favoritesOnly />);
    await waitFor(() => expect(latest().items).toHaveLength(2));
    // "Alpaca" → a…, "The Zebra" → zebra.
    expect(latest().items.map((a) => a.id)).toEqual(['quoted', 'the-b']);
  });
});
