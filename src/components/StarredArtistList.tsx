import { useCallback, useEffect, useRef } from 'react';

import { getDb } from '../store/persistence/db';
import { favoritesStore } from '../store/favoritesStore';
import { musicCacheStore } from '../store/musicCacheStore';
import { listDownloadedArtists } from '../db/repository/cachedArtists';
import { listAllStarredArtists, starredArtistsPage } from '../db/repository/favorites';
import { useKeysetList } from '../hooks/useKeysetList';
import type { Cursor } from '../db/repository/core';
import type { ArtistID3 } from '../services/subsonicService';
import { ArtistListView, artistIdentity, type ArtistLayout } from './ArtistListView';

const PAGE = 120;

export interface StarredArtistListProps {
  layout?: ArtistLayout;
  downloadedOnly: boolean;
  includePartial: boolean;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
  refreshing?: boolean;
  emptyMessage?: string;
  emptySubtitle?: string;
  emptyIcon?: React.ComponentProps<typeof ArtistListView>['emptyIcon'];
  contentInsetTop?: number;
}

/** The Favourites tab's artist list — see `StarredSongList` for the shape.
 *
 *  Under the Downloaded filter it is the starred artists that are downloaded artists, read
 *  whole (bounded by the downloads) as one page, in the same starred order. */
export function StarredArtistList({
  layout = 'list',
  downloadedOnly,
  includePartial,
  loading = false,
  error = null,
  onRefresh,
  refreshing = false,
  emptyMessage,
  emptySubtitle,
  emptyIcon,
  contentInsetTop = 0,
}: StarredArtistListProps) {
  const version = favoritesStore((s) => s.version);
  // See `StarredAlbumList`: a completing download reaches the downloaded view through this.
  const revision = musicCacheStore((s) => s.revision);

  const loadPage = useCallback(
    async (cursor: Cursor | null) => {
      const db = getDb();
      if (!db) return { rows: [] as ArtistID3[], nextCursor: null };
      if (downloadedOnly) {
        const [starred, downloaded] = await Promise.all([
          listAllStarredArtists(db),
          listDownloadedArtists(db, includePartial),
        ]);
        const onDisk = new Set(downloaded.map((r) => r.id));
        return { rows: starred.filter((e) => onDisk.has(e.id)).map((e) => e.item), nextCursor: null };
      }
      const page = await starredArtistsPage(db, { cursor, limit: PAGE });
      return { rows: page.rows.map((e) => e.item), nextCursor: page.nextCursor };
    },
    [downloadedOnly, includePartial],
  );

  const { rows, initialLoading, loadMore, reload } = useKeysetList<ArtistID3>(loadPage);

  const changeKey = `${version}:${revision}`;
  const seenRef = useRef(changeKey);
  useEffect(() => {
    if (changeKey === seenRef.current) return;
    seenRef.current = changeKey;
    reload();
  }, [changeKey, reload]);

  return (
    <ArtistListView
      items={rows}
      toArtist={artistIdentity}
      layout={layout}
      loading={initialLoading || loading}
      error={error}
      onRefresh={onRefresh}
      refreshing={refreshing}
      onEndReached={loadMore}
      emptyMessage={emptyMessage}
      emptySubtitle={emptySubtitle}
      emptyIcon={emptyIcon}
      scrollToTopTrigger={`${downloadedOnly}`}
      contentInsetTop={contentInsetTop}
      replacesItems={downloadedOnly}
    />
  );
}
