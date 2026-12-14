import Ionicons from "@react-native-vector-icons/ionicons/static";
import { useRouter } from 'expo-router';
import { HeaderHeightContext } from "expo-router/react-navigation";
import i18next from 'i18next';
import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { ActivityHeatmap } from '../components/ActivityHeatmap';
import { CachedImage } from '../components/CachedImage';
import { EmptyState } from '../components/EmptyState';
import { GenreChart } from '../components/GenreChart';
import { GradientBackground } from '../components/GradientBackground';
import { MiniBarChart } from '../components/MiniBarChart';
import { BottomChrome } from '../components/BottomChrome';
import { SectionTitle } from '../components/SectionTitle';
import { StatCard } from '../components/StatCard';
import { TopItemRow } from '../components/TopItemRow';
import { usePeriodAggregates, usePlaybackAnalytics, type TimePeriod } from '../hooks/usePlaybackAnalytics';
import { useRefreshControlKey } from '../hooks/useRefreshControlKey';
import { useTheme } from '../hooks/useTheme';
import { useTransitionComplete } from '../hooks/useTransitionComplete';
import { listDownloadedArtists } from '../db/repository/cachedArtists';
import { playTrack } from '../services/playerService';
import { type Child } from '../services/subsonicService';
import { completedScrobbleStore } from '../store/completedScrobbleStore';
import { layoutPreferencesStore } from '../store/layoutPreferencesStore';
import { musicCacheStore } from '../store/musicCacheStore';
import { offlineModeStore } from '../store/offlineModeStore';
import { pendingScrobbleStore } from '../store/pendingScrobbleStore';
import { getDb } from '../store/persistence/db';
import { fireAndForget } from '../utils/fireAndForget';
import { getDateTimeFormat } from '../utils/intl';
import { getArtistInitials, minDelay, timeAgo } from '../utils/stringHelpers';

const PERIODS: { key: TimePeriod; labelKey: string }[] = [
  { key: '7d', labelKey: 'period7d' },
  { key: '30d', labelKey: 'period30d' },
  { key: '90d', labelKey: 'period90d' },
  { key: 'all', labelKey: 'periodAll' },
];

function buildHourLabels(locale: string): string[] {
  const fmt = getDateTimeFormat(locale, { hour: 'numeric' });
  return Array.from({ length: 24 }, (_, h) => {
    if (h % 3 !== 0) return '';
    const d = new Date(2000, 0, 1, h);
    return fmt.format(d);
  });
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function formatHour(hour: number): string {
  const d = new Date(2000, 0, 1, hour);
  return getDateTimeFormat(i18next.language, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}


interface ScrobbleRowProps {
  song: Child;
  time: number;
  onPress?: () => void;
  showAlbumInSubtitle?: boolean;
}

function ScrobbleRow({ song, time, onPress, showAlbumInSubtitle }: ScrobbleRowProps) {
  const { colors } = useTheme();
  const { t } = useTranslation();

  const subtitle = showAlbumInSubtitle
    ? `${song.artist ?? t('unknownArtist')} — ${song.album ?? t('unknownAlbum')}`
    : (song.artist ?? t('unknownArtist'));

  const content = (
    <>
      <CachedImage
        coverArtId={song.coverArt}
        albumId={song.albumId}
        size={150}
        style={styles.recentThumb}
        resizeMode="cover"
      />
      <View style={styles.recentInfo}>
        <Text style={[styles.recentTitle, { color: colors.textPrimary }]} numberOfLines={1}>
          {song.title}
        </Text>
        <Text
          style={[styles.recentSubtitle, { color: colors.textSecondary }]}
          numberOfLines={1}
        >
          {subtitle}
        </Text>
      </View>
      <Text style={[styles.recentTime, { color: colors.textSecondary }]}>
        {timeAgo(time, t)}
      </Text>
    </>
  );

  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [
          styles.recentRow,
          { borderBottomColor: colors.border },
          pressed && { opacity: 0.6 },
        ]}
      >
        {content}
      </Pressable>
    );
  }

  return (
    <View style={[styles.recentRow, { borderBottomColor: colors.border }]}>
      {content}
    </View>
  );
}

export function MyListeningScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const router = useRouter();
  const transitionComplete = useTransitionComplete();
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const refreshControlKey = useRefreshControlKey();
  const [period, setPeriod] = useState<TimePeriod>('30d');
  const [refreshing, setRefreshing] = useState(false);

  const hourLabels = useMemo(() => buildHourLabels(i18next.language), []);
  const pendingScrobbles = pendingScrobbleStore((s) => s.pendingScrobbles);
  // All-time aggregates (SQL, cached in the store) drive the heatmap + streaks;
  // the period-scoped aggregates come from a SQL query for the selected period.
  const allTimeAggregates = completedScrobbleStore((s) => s.aggregates);
  const totalPlays = completedScrobbleStore((s) => s.stats.totalPlays);
  const recentScrobblesSlice = completedScrobbleStore((s) => s.recentScrobbles);
  const { aggregates: periodAggregates, refresh: refreshPeriod } = usePeriodAggregates(period);
  const dateFormat = layoutPreferencesStore((s) => s.dateFormat);
  const offlineMode = offlineModeStore((s) => s.offlineMode);
  const includePartial = layoutPreferencesStore((s) => s.includePartialInDownloadedFilter);
  // `revision` is the download tables' change signal: SQL has no Zustand subscription.
  const revision = musicCacheStore((s) => s.revision);

  // Offline, an artist opens only when it is a downloaded artist: its page shows downloads.
  const [downloadedArtistIds, setDownloadedArtistIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!offlineMode) return;
    let alive = true;
    void (async () => {
      const db = getDb();
      const rows = db ? await listDownloadedArtists(db, includePartial) : [];
      if (alive) setDownloadedArtistIds(new Set(rows.map((r) => r.id)));
    })();
    return () => {
      alive = false;
    };
  }, [offlineMode, includePartial, revision]);

  const analytics = usePlaybackAnalytics(period, periodAggregates, allTimeAggregates, pendingScrobbles);

  const handlePeriodChange = useCallback((p: TimePeriod) => {
    setPeriod(p);
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    const delay = minDelay();
    // Refresh the SQL aggregates: the store's all-time cache + the period query.
    await completedScrobbleStore.getState().refreshFromDb();
    refreshPeriod();
    await delay;
    setRefreshing(false);
  }, [refreshPeriod]);

  // Tap handlers for the various item rows. They return `undefined` when offline (artists:
  // unless downloaded) so callers can pass the value straight through to TopItemRow's
  // `onPress`, which collapses to a non-interactive View when omitted.
  const onPlaySong = useCallback(
    (song: Child) => {
      if (offlineMode) return undefined;
      return () => fireAndForget(playTrack(song, [song]), 'my-listening:playSong');
    },
    [offlineMode],
  );

  const onOpenAlbum = useCallback(
    (albumId: string | undefined) => {
      if (offlineMode || !albumId) return undefined;
      return () => router.push(`/album/${albumId}`);
    },
    [offlineMode, router],
  );

  const onOpenArtist = useCallback(
    (artistId: string | undefined) => {
      if (!artistId || (offlineMode && !downloadedArtistIds.has(artistId))) return undefined;
      return () => router.push(`/artist/${artistId}`);
    },
    [offlineMode, downloadedArtistIds, router],
  );

  if (!transitionComplete) {
    return (
      <GradientBackground style={styles.loadingContainer}>
        <ActivityIndicator color={colors.primary} size="large" />
        <BottomChrome withSafeAreaPadding />
      </GradientBackground>
    );
  }

  const isEmpty = totalPlays === 0 && pendingScrobbles.length === 0;

  if (isEmpty) {
    return (
      <GradientBackground style={styles.loadingContainer}>
        <EmptyState
          icon="musical-notes-outline"
          title={t('noListeningHistoryYet')}
          subtitle={t('noListeningHistorySubtitle')}
        >
          <Text style={[styles.emptyDisclaimer, { color: colors.textSecondary }]}>
            {t('listeningHistoryDisclaimer')}
          </Text>
        </EmptyState>
        <BottomChrome withSafeAreaPadding />
      </GradientBackground>
    );
  }

  const dailyBarData = analytics.dailyActivity.map((d) => {
    const [, mm, dd] = d.date.split('-');
    return {
      value: d.count,
      label: dateFormat === 'yyyy/dd/mm' ? `${dd}/${mm}` : `${mm}/${dd}`,
    };
  });

  const hourlyBarData = analytics.hourlyDistribution.map((count, i) => ({
    value: count,
    label: hourLabels[i],
  }));

  // Latest 20 for the "recent" list — the store keeps a bounded newest-first
  // recent slice (full history lives in SQL).
  const recentScrobbles = recentScrobblesSlice.slice(0, 20);

  return (
    <GradientBackground scrollable>
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingTop: headerHeight + 8 }]}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          key={refreshControlKey}
          refreshing={refreshing}
          onRefresh={handleRefresh}
          tintColor={colors.primary}
          progressViewOffset={headerHeight}
        />
      }
    >
      {/* Period selector */}
      <View style={[styles.periodRow, { backgroundColor: colors.card }]}>
        {PERIODS.map((p) => (
          <Pressable
            key={p.key}
            onPress={() => handlePeriodChange(p.key)}
            style={[
              styles.periodButton,
              period === p.key && { backgroundColor: colors.primary },
            ]}
          >
            <Text
              style={[
                styles.periodLabel,
                { color: period === p.key ? '#fff' : colors.textSecondary },
                period === p.key && styles.periodLabelActive,
              ]}
            >
              {t(p.labelKey)}
            </Text>
          </Pressable>
        ))}
      </View>

      {/* Hero stat cards */}
      <View style={styles.statsGrid}>
        <View style={styles.statsRow}>
          <StatCard
            icon="musical-notes"
            value={analytics.totalPlays.toLocaleString(i18next.language)}
            label={t('totalPlays')}
            colors={colors}
            index={0}
          />
          <StatCard
            icon="time-outline"
            value={formatDuration(analytics.totalListeningSeconds)}
            label={t('listeningTime')}
            colors={colors}
            index={1}
          />
        </View>
        <View style={styles.statsRow}>
          <StatCard
            icon="people-outline"
            value={analytics.uniqueArtists.toLocaleString(i18next.language)}
            label={t('uniqueArtists')}
            colors={colors}
            index={2}
          />
          <StatCard
            icon="flame-outline"
            value={t('streakDays', { count: analytics.currentStreak })}
            label={analytics.longestStreak > analytics.currentStreak ? t('streakWithBest', { best: analytics.longestStreak }) : t('streak')}
            colors={colors}
            index={3}
          />
        </View>
      </View>

      {/* Daily activity */}
      {analytics.dailyActivity.length > 0 && (
        <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
          <SectionTitle title={t('dailyActivity')} color={colors.textSecondary} />
          <MiniBarChart
            data={dailyBarData}
            colors={colors}
            highlightIndex={dailyBarData.length - 1}
          />
        </View>
      )}

      {/* Peak listening hours */}
      <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
        <View style={styles.sectionHeader}>
          <SectionTitle title={t('listeningHours')} color={colors.textSecondary} />
          <View style={styles.peakBadge}>
            <Ionicons name="sunny-outline" size={12} color={colors.primary} />
            <Text style={[styles.peakText, { color: colors.primary }]}>
              {t('peakHour', { hour: formatHour(analytics.peakHour) })}
            </Text>
          </View>
        </View>
        <MiniBarChart data={hourlyBarData} colors={colors} highlightIndex={analytics.peakHour} />
      </View>

      {/* Top songs */}
      {analytics.topSongs.length > 0 && (
        <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
          <SectionTitle title={t('mostPlayedSongs')} color={colors.textSecondary} />
          {analytics.topSongs.map((item, i) => (
            <TopItemRow
              key={item.song.id}
              rank={i + 1}
              title={item.song.title}
              subtitle={item.song.artist ?? undefined}
              count={item.count}
              maxCount={analytics.topSongs[0].count}
              coverArtId={item.song.coverArt}
              albumId={item.song.albumId}
              colors={colors}
              index={i}
              onPress={onPlaySong(item.song)}
            />
          ))}
        </View>
      )}

      {/* Top artists */}
      {analytics.topArtists.length > 0 && (
        <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
          <SectionTitle title={t('mostPlayedArtists')} color={colors.textSecondary} />
          {analytics.topArtists.map((item, i) => (
            <TopItemRow
              key={item.artist}
              rank={i + 1}
              title={item.artist}
              count={item.count}
              maxCount={analytics.topArtists[0].count}
              colors={colors}
              initials={getArtistInitials(item.artist)}
              index={i}
              onPress={onOpenArtist(item.artistId)}
            />
          ))}
        </View>
      )}

      {/* Top albums */}
      {analytics.topAlbums.length > 0 && (
        <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
          <SectionTitle title={t('topAlbums')} color={colors.textSecondary} />
          {analytics.topAlbums.map((item, i) => (
            <TopItemRow
              key={`${item.album}-${item.artist}`}
              rank={i + 1}
              title={item.album}
              subtitle={item.artist}
              count={item.count}
              maxCount={analytics.topAlbums[0].count}
              // The aggregate carries the album's own cover.
              coverArtId={item.coverArt}
              colors={colors}
              index={i}
              onPress={onOpenAlbum(item.albumId)}
            />
          ))}
        </View>
      )}

      {/* Genre breakdown */}
      <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
        <SectionTitle title={t('genres')} color={colors.textSecondary} />
        <GenreChart
          data={analytics.genreBreakdown}
          totalPlays={analytics.totalPlays}
          colors={colors}
        />
      </View>

      {/* Activity heatmap */}
      <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
        <SectionTitle title={t('listeningHistory')} color={colors.textSecondary} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <ActivityHeatmap data={analytics.heatmapData} colors={colors} />
        </ScrollView>
      </View>

      {/* Pending scrobbles */}
      {pendingScrobbles.length > 0 && (
        <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
          <View style={styles.sectionHeader}>
            <SectionTitle title={t('pendingScrobbles')} color={colors.textSecondary} />
            <View style={[styles.pendingBadge, { backgroundColor: colors.red + '20' }]}>
              <Text style={[styles.pendingCount, { color: colors.red }]}>
                {pendingScrobbles.length}
              </Text>
            </View>
          </View>
          <Text style={[styles.pendingHint, { color: colors.textSecondary }]}>
            {t('waitingToBeSubmitted')}
          </Text>
          {[...pendingScrobbles].reverse().slice(0, 10).map((s) => (
            <ScrobbleRow
              key={s.id}
              song={s.song}
              time={s.time}
              onPress={onPlaySong(s.song)}
            />
          ))}
        </View>
      )}

      {/* Recent scrobble timeline */}
      {recentScrobbles.length > 0 && (
        <View style={[styles.section, styles.card, { backgroundColor: colors.card }]}>
          <SectionTitle title={t('recentPlays')} color={colors.textSecondary} />
          {recentScrobbles.map((s) => (
            <ScrobbleRow
              key={s.id}
              song={s.song}
              time={s.time}
              onPress={onPlaySong(s.song)}
              showAlbumInSubtitle
            />
          ))}
        </View>
      )}

      <View style={styles.footer} />
    </ScrollView>
    <BottomChrome withSafeAreaPadding />
    </GradientBackground>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 16,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emptyDisclaimer: {
    fontSize: 12,
    textAlign: 'center',
    marginTop: 16,
    lineHeight: 17,
    fontStyle: 'italic',
  },
  periodRow: {
    flexDirection: 'row',
    borderRadius: 12,
    padding: 4,
    marginBottom: 16,
  },
  periodButton: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  periodLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  periodLabelActive: {
    fontWeight: '700',
  },
  statsGrid: {
    gap: 12,
    marginBottom: 16,
  },
  statsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  section: {
    marginBottom: 16,
  },
  card: {
    borderRadius: 12,
    padding: 16,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  peakBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 10,
  },
  peakText: {
    fontSize: 12,
    fontWeight: '600',
  },
  pendingBadge: {
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginBottom: 10,
  },
  pendingCount: {
    fontSize: 12,
    fontWeight: '700',
  },
  pendingHint: {
    fontSize: 12,
    marginBottom: 10,
  },
  recentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  recentThumb: {
    width: 40,
    height: 40,
    borderRadius: 6,
  },
  recentInfo: {
    flex: 1,
    gap: 4,
  },
  recentTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  recentSubtitle: {
    fontSize: 12,
  },
  recentTime: {
    fontSize: 12,
    fontWeight: '500',
  },
  footer: {
    height: 40,
  },
});
