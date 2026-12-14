/**
 * Shared player lyrics fetch coordination. Owns the store selectors, the
 * fetch-attempt guard ref, the gated effect, and the retry handler. The
 * Shared by the phone (`player-phone-portrait.tsx`) and tablet
 * (`PlayerTabletLandscape.tsx`) surfaces.
 *
 * Fetch policy: lyrics load only while a player surface is on screen
 * (`enabled`) and the app is foreground. App-active is read here rather than at
 * each call site so no call site can forget it, and the effect re-runs when
 * either gate opens — so a player opened on an already-playing track loads that
 * track's lyrics instead of waiting for the next track change.
 *
 * No refresh handler: neither surface exposes one for lyrics, matching the
 * existing UX (refresh is album-info only).
 *
 * Timeout / error-reset semantics live inside `lyricsStore.fetchLyrics()`
 * (15s `withTimeout`), so this hook is a thin coordination layer.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { useAppActive } from './useAppActive';
import { lyricsStore, type LyricsErrorKind } from '../store/lyricsStore';
import { offlineModeStore } from '../store/offlineModeStore';
import { type LyricsData } from '../services/subsonicService';

export interface PlayerLyricsResult {
  entry: LyricsData | undefined;
  loading: boolean;
  error: LyricsErrorKind | null;
  /**
   * Whether the current track has lyrics in memory. Keeps its last value until the
   * current track's lookup settles, so a track change does not drop the offline
   * Lyrics tab mid-lookup.
   */
  hasLyrics: boolean;
  handleRetry: () => void;
}

export function usePlayerLyrics(
  trackId: string | null,
  artist: string | null | undefined,
  title: string | null | undefined,
  /** Whether a player surface is actually on screen. */
  enabled: boolean,
): PlayerLyricsResult {
  const appActive = useAppActive();
  const offline = offlineModeStore((s) => s.offlineMode);
  const shouldFetch = enabled && appActive;

  const entry = lyricsStore((s) => (trackId ? s.entries[trackId] : undefined));
  const loading = lyricsStore((s) => (trackId ? (s.loading[trackId] ?? false) : false));
  const error = lyricsStore((s) => (trackId ? (s.errors[trackId] ?? null) : null));

  /**
   * The track and mode a fetch was last started for. Comparing the key IS the
   * per-track reset — a new track never matches, so it gets exactly one attempt
   * per mode. Offline the attempt reads stored lyrics only, so reconnecting gets
   * one network attempt.
   */
  const attemptKey = trackId ? `${trackId}:${offline ? 'offline' : 'online'}` : null;
  const fetchAttemptedRef = useRef<string | null>(null);

  const [hasLyrics, setHasLyrics] = useState(false);
  // Declared before the fetch effect so it sees the guard as it was at render: the
  // fetch effect marks the attempt and sets loading in the same pass.
  useEffect(() => {
    if (entry) setHasLyrics(true);
    else if (!loading && attemptKey !== null && fetchAttemptedRef.current === attemptKey) {
      setHasLyrics(false);
    }
  }, [entry, loading, attemptKey]);

  useEffect(() => {
    // Bail before touching the guard: marking a track attempted while gated off
    // would poison it, and it would never fetch once the player opens.
    if (!shouldFetch) return;
    if (!trackId || entry || loading) return;
    if (fetchAttemptedRef.current === attemptKey) return;
    fetchAttemptedRef.current = attemptKey;
    lyricsStore.getState().fetchLyrics(
      trackId,
      artist ?? undefined,
      title ?? undefined,
    );
  }, [shouldFetch, trackId, attemptKey, entry, loading, artist, title]);

  const handleRetry = useCallback(() => {
    if (!trackId) return;
    // User-initiated, so never gated. Records the attempt so the effect does not
    // fire a second fetch when this one settles.
    fetchAttemptedRef.current = attemptKey;
    lyricsStore.getState().fetchLyrics(
      trackId,
      artist ?? undefined,
      title ?? undefined,
    );
  }, [trackId, attemptKey, artist, title]);

  return { entry, loading, error, hasLyrics, handleRetry };
}
