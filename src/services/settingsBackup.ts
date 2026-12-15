/**
 * The settings dataset of a backup: user preferences from an allowlist of
 * persisted stores, never credentials, device identity, permission state,
 * markers, caches or transient state.
 *
 * Every allowlisted key has a validator. On restore a value is written only
 * when its validator accepts it; a key absent from the snapshot keeps its
 * current value. Stores are written with `setState` (a merge), so the persist
 * middleware stores them, and their own subscribers apply the side effects.
 */
import { Platform } from 'react-native';
import { EQ_BAND_COUNT, EQ_GAIN_MAX_DB, EQ_GAIN_MIN_DB } from 'react-native-queue-player';

import i18n, { getInitialLocale } from '../i18n/i18n';
import { SUPPORTED_LOCALE_CODES } from '../i18n/languages';
import { AUTO_OFFLINE_MODES, autoOfflineStore } from '../store/autoOfflineStore';
import { backupStore } from '../store/backupStore';
import { EQ_CUSTOM_PRESET_LABEL, equalizerSettingsStore, type EqualizerSettingsState } from '../store/equalizerSettingsStore';
import {
  MAX_CONCURRENT_IMAGE_DOWNLOADS,
  imageCacheStore,
  type MaxConcurrentImageDownloads,
} from '../store/imageCacheStore';
import {
  ALBUM_SORT_ORDERS,
  ARTIST_ALBUM_SORT_ORDERS,
  DATE_FORMATS,
  ITEM_LAYOUTS,
  LIST_LENGTHS,
  SONG_COVER_ART_MODES,
  SONG_SORT_ORDERS,
  layoutPreferencesStore,
  type LayoutPreferencesState,
} from '../store/layoutPreferencesStore';
import { localeStore, type LocaleState } from '../store/localeStore';
import {
  MAX_CONCURRENT_DOWNLOADS,
  musicCacheStore,
  type MaxConcurrentDownloads,
} from '../store/musicCacheStore';
import { offlineModeStore } from '../store/offlineModeStore';
import {
  ARTIST_PLAY_MODES,
  CROSSFADE_DURATIONS_MS,
  LOOKAHEAD_COUNTS,
  PITCH_CORRECTION_MODES,
  PLAYBACK_MODES,
  PLAYBACK_RATES,
  REMOTE_CONTROL_MODES,
  REPEAT_MODES,
  REPLAY_GAIN_MODES,
  SCROBBLE_MILESTONES,
  SHUFFLE_ALL_LIMITS,
  SKIP_INTERVALS,
  playbackSettingsStore,
  type PlaybackSettingsState,
} from '../store/playbackSettingsStore';
import { searchSettingsStore } from '../store/searchSettingsStore';
import { shareSettingsStore } from '../store/shareSettingsStore';
import { STORAGE_LIMIT_MODES, storageLimitStore, type StorageLimitState } from '../store/storageLimitStore';
import { THEME_PREFERENCES, themeStore, type ThemeState } from '../store/themeStore';
import { MAX_BIT_RATES } from '../types/audio';
import { HOME_WIFI_SUPPORTED, checkLocationPermission } from './autoOfflineService';
import { applyPlayerSettings, hasEqualizerPreset } from './playerService';

/* ------------------------------------------------------------------ */
/*  Validators                                                         */
/* ------------------------------------------------------------------ */

export type Validator = (value: unknown) => boolean;
type Validators<T> = { readonly [K in keyof T]?: Validator };

const oneOf = (values: readonly unknown[]): Validator => (v) => values.includes(v);
const isBoolean: Validator = (v) => typeof v === 'boolean';
const isString: Validator = (v) => typeof v === 'string';
const isStringOrNull: Validator = (v) => v === null || typeof v === 'string';
/** Stream formats are free-form (custom formats); the setters normalise them. */
const isFormat: Validator = (v) => typeof v === 'string' && v.trim().length > 0;
const isHexColorOrNull: Validator = (v) =>
  v === null || (typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v));
const isLocaleOrNull: Validator = (v) =>
  v === null || (typeof v === 'string' && SUPPORTED_LOCALE_CODES.includes(v));
const isStringArray: Validator = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string');
const isEqGains: Validator = (v) =>
  Array.isArray(v) &&
  v.length === EQ_BAND_COUNT &&
  v.every((g) => typeof g === 'number' && g >= EQ_GAIN_MIN_DB && g <= EQ_GAIN_MAX_DB);
/** Not bounded by this device's disk: the storage-limit subscription reacts to it. */
const isCacheSizeGB: Validator = (v) => Number.isInteger(v) && (v as number) >= 0;

const PLAYBACK_VALIDATORS = {
  maxBitRate: oneOf(MAX_BIT_RATES),
  streamFormat: isFormat,
  estimateContentLength: isBoolean,
  repeatMode: oneOf(REPEAT_MODES),
  playbackRate: oneOf(PLAYBACK_RATES),
  pitchCorrection: oneOf(PITCH_CORRECTION_MODES),
  downloadMaxBitRate: oneOf(MAX_BIT_RATES),
  downloadFormat: isFormat,
  showSkipIntervalButtons: isBoolean,
  showSleepTimerButton: isBoolean,
  skipBackwardInterval: oneOf(SKIP_INTERVALS),
  skipForwardInterval: oneOf(SKIP_INTERVALS),
  remoteControlMode: oneOf(REMOTE_CONTROL_MODES),
  artistPlayMode: oneOf(ARTIST_PLAY_MODES),
  lookaheadEnabled: isBoolean,
  lookaheadCount: oneOf(LOOKAHEAD_COUNTS),
  scrobbleTrigger: oneOf(SCROBBLE_MILESTONES),
  playbackMode: oneOf(PLAYBACK_MODES),
  crossfadeDurationMs: oneOf(CROSSFADE_DURATIONS_MS),
  replayGainMode: oneOf(REPLAY_GAIN_MODES),
  shuffleAllLimit: oneOf(SHUFFLE_ALL_LIMITS),
} satisfies Validators<PlaybackSettingsState>;

const LAYOUT_VALIDATORS = {
  albumLayout: oneOf(ITEM_LAYOUTS),
  artistLayout: oneOf(ITEM_LAYOUTS),
  playlistLayout: oneOf(ITEM_LAYOUTS),
  songLayout: oneOf(ITEM_LAYOUTS),
  favSongLayout: oneOf(ITEM_LAYOUTS),
  favAlbumLayout: oneOf(ITEM_LAYOUTS),
  favArtistLayout: oneOf(ITEM_LAYOUTS),
  albumSortOrder: oneOf(ALBUM_SORT_ORDERS),
  songSortOrder: oneOf(SONG_SORT_ORDERS),
  artistAlbumSortOrder: oneOf(ARTIST_ALBUM_SORT_ORDERS),
  dateFormat: oneOf(DATE_FORMATS),
  songCoverArtMode: oneOf(SONG_COVER_ART_MODES),
  listLength: oneOf(LIST_LENGTHS),
  includePartialInDownloadedFilter: isBoolean,
} satisfies Validators<LayoutPreferencesState>;

const THEME_VALIDATORS = {
  themePreference: oneOf(THEME_PREFERENCES),
  primaryColor: isHexColorOrNull,
} satisfies Validators<ThemeState>;

const LOCALE_VALIDATORS = {
  locale: isLocaleOrNull,
} satisfies Validators<LocaleState>;

const EQUALIZER_VALIDATORS = {
  enabled: isBoolean,
  gains: isEqGains,
  presetName: isString,
} satisfies Validators<EqualizerSettingsState>;

const STORAGE_LIMIT_VALIDATORS = {
  limitMode: oneOf(STORAGE_LIMIT_MODES),
  maxCacheSizeGB: isCacheSizeGB,
} satisfies Validators<StorageLimitState>;

const AUTO_OFFLINE_VALIDATORS = {
  enabled: isBoolean,
  mode: oneOf(AUTO_OFFLINE_MODES),
  homeSSIDs: isStringArray,
} satisfies Validators<ReturnType<typeof autoOfflineStore.getState>>;

const OFFLINE_MODE_VALIDATORS = {
  showInFilterBar: isBoolean,
} satisfies Validators<ReturnType<typeof offlineModeStore.getState>>;

const SEARCH_VALIDATORS = {
  alwaysSearchServer: isBoolean,
} satisfies Validators<ReturnType<typeof searchSettingsStore.getState>>;

const SHARE_VALIDATORS = {
  shareBaseUrl: isStringOrNull,
} satisfies Validators<ReturnType<typeof shareSettingsStore.getState>>;

const BACKUP_VALIDATORS = {
  autoBackupEnabled: isBoolean,
} satisfies Validators<ReturnType<typeof backupStore.getState>>;

/* ------------------------------------------------------------------ */
/*  Included stores                                                    */
/* ------------------------------------------------------------------ */

/** The slice of a zustand `persist` store this module uses. */
interface PersistedStore {
  getState(): object;
  setState(partial: object): void;
  persist: {
    getOptions(): {
      name?: string;
      version?: number;
      migrate?: (state: unknown, version: number) => unknown;
    };
  };
}

interface ApplyContext {
  sameServer: boolean;
  samePlatform: boolean;
}

export interface SettingsStoreSpec {
  store: PersistedStore;
  /** The allowlist: every restorable key, with its validator. */
  validators: Readonly<Record<string, Validator>>;
  /** A key this returns false for is skipped on this restore. */
  accepts?: (key: string, ctx: ApplyContext) => boolean;
  /** Writes the accepted values. Default: one `setState` merge. */
  apply?: (values: Record<string, unknown>) => Promise<void> | void;
}

/** A `setState` merge, so the persist middleware stores the values. */
function write(store: PersistedStore, values: Record<string, unknown>): void {
  store.setState(values);
}

export const SETTINGS_STORES: readonly SettingsStoreSpec[] = [
  {
    store: playbackSettingsStore,
    validators: PLAYBACK_VALIDATORS,
    // Its default differs per platform.
    accepts: (key, ctx) => key !== 'estimateContentLength' || ctx.samePlatform,
    apply: (values) => {
      write(playbackSettingsStore, values);
      // The setters normalise a format as the picker does.
      const s = playbackSettingsStore.getState();
      if ('streamFormat' in values) s.setStreamFormat(s.streamFormat);
      if ('downloadFormat' in values) s.setDownloadFormat(s.downloadFormat);
    },
  },
  { store: layoutPreferencesStore, validators: LAYOUT_VALIDATORS },
  { store: themeStore, validators: THEME_VALIDATORS },
  {
    store: localeStore,
    validators: LOCALE_VALIDATORS,
    apply: async (values) => {
      write(localeStore, values);
      await i18n.changeLanguage(getInitialLocale());
    },
  },
  {
    store: equalizerSettingsStore,
    validators: EQUALIZER_VALIDATORS,
    apply: (values) => {
      // Preset definitions live natively in RNQP and are not in the backup.
      if ('presetName' in values && !hasEqualizerPreset(values.presetName as string)) {
        values.presetName = EQ_CUSTOM_PRESET_LABEL;
      }
      write(equalizerSettingsStore, values);
    },
  },
  { store: storageLimitStore, validators: STORAGE_LIMIT_VALIDATORS },
  {
    store: autoOfflineStore,
    validators: AUTO_OFFLINE_VALIDATORS,
    apply: async (values) => {
      // Home Wi-Fi mode without location permission reads no SSID: it would go
      // offline on leaving Wi-Fi and never come back online.
      const mode = values.mode ?? autoOfflineStore.getState().mode;
      if (mode === 'home-wifi' && !HOME_WIFI_SUPPORTED) {
        // This build reads no SSID at all. The networks are kept.
        values.mode = 'wifi-only';
        values.enabled = false;
      } else if (values.enabled === true && mode === 'home-wifi' && !(await checkLocationPermission())) {
        values.enabled = false;
      }
      write(autoOfflineStore, values);
    },
  },
  { store: offlineModeStore, validators: OFFLINE_MODE_VALIDATORS },
  {
    store: shareSettingsStore,
    validators: SHARE_VALIDATORS,
    // An alternate share address belongs to the server it was set for.
    accepts: (_key, ctx) => ctx.sameServer,
  },
  { store: backupStore, validators: BACKUP_VALIDATORS },
  { store: searchSettingsStore, validators: SEARCH_VALIDATORS },
];

/** Settings kept in hand-rolled KV blobs rather than a `persist` store. */
export const SETTINGS_BLOBS = [
  {
    section: 'musicCache',
    key: 'maxConcurrentDownloads',
    validator: oneOf(MAX_CONCURRENT_DOWNLOADS),
    get: () => musicCacheStore.getState().maxConcurrentDownloads,
    set: (v: unknown) =>
      musicCacheStore.getState().setMaxConcurrentDownloads(v as MaxConcurrentDownloads),
  },
  {
    section: 'imageCache',
    key: 'maxConcurrentImageDownloads',
    validator: oneOf(MAX_CONCURRENT_IMAGE_DOWNLOADS),
    get: () => imageCacheStore.getState().maxConcurrentImageDownloads,
    set: (v: unknown) =>
      imageCacheStore.getState().setMaxConcurrentImageDownloads(v as MaxConcurrentImageDownloads),
  },
] as const;

export function persistName(store: PersistedStore): string {
  // Every included store is created with a `name`.
  return store.persist.getOptions().name as string;
}

/* ------------------------------------------------------------------ */
/*  Snapshot                                                           */
/* ------------------------------------------------------------------ */

export interface SettingsSnapshot {
  schema: 1;
  platform: string;
  stores: Record<string, { version: number; state: Record<string, unknown> }>;
  musicCache: { maxConcurrentDownloads: number };
  imageCache: { maxConcurrentImageDownloads: number };
}

export function collectSettingsSnapshot(): SettingsSnapshot {
  const stores: SettingsSnapshot['stores'] = {};
  for (const spec of SETTINGS_STORES) {
    const current = spec.store.getState() as Record<string, unknown>;
    const state: Record<string, unknown> = {};
    for (const key of Object.keys(spec.validators)) state[key] = current[key];
    stores[persistName(spec.store)] = {
      version: spec.store.persist.getOptions().version ?? 0,
      state,
    };
  }
  const [music, image] = SETTINGS_BLOBS;
  return {
    schema: 1,
    platform: Platform.OS,
    stores,
    musicCache: { maxConcurrentDownloads: music.get() },
    imageCache: { maxConcurrentImageDownloads: image.get() },
  };
}

/* ------------------------------------------------------------------ */
/*  Restore                                                            */
/* ------------------------------------------------------------------ */

export interface SettingsApplyResult {
  /** Values written. */
  applied: number;
  /** Values present in the snapshot but not written (invalid, or not for this server, platform or version). */
  skipped: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Write a settings snapshot. Unknown stores and keys are ignored. A store saved
 * by a newer store version is skipped; an older one goes through the store's own
 * migrate first. Afterwards the player is pushed the restored values.
 */
export async function applySettingsSnapshot(
  snapshot: unknown,
  opts: { sameServer: boolean },
): Promise<SettingsApplyResult> {
  let applied = 0;
  let skipped = 0;
  if (!isRecord(snapshot)) return { applied, skipped };

  const ctx: ApplyContext = {
    sameServer: opts.sameServer,
    samePlatform: snapshot.platform === Platform.OS,
  };
  const stores = isRecord(snapshot.stores) ? snapshot.stores : {};

  for (const spec of SETTINGS_STORES) {
    const entry = stores[persistName(spec.store)];
    if (!isRecord(entry) || !isRecord(entry.state) || typeof entry.version !== 'number') continue;
    // Each store on its own: one malformed entry does not stop the others.
    try {
      const options = spec.store.persist.getOptions();
      const current = options.version ?? 0;
      let state = entry.state;
      if (entry.version > current) {
        skipped += Object.keys(spec.validators).filter((k) => k in state).length;
        continue;
      }
      if (entry.version < current && options.migrate) {
        state = (await options.migrate(state, entry.version)) as Record<string, unknown>;
      }
      const values: Record<string, unknown> = {};
      for (const key of Object.keys(spec.validators)) {
        if (!(key in state)) continue;
        if (spec.validators[key](state[key]) && (spec.accepts?.(key, ctx) ?? true)) {
          values[key] = state[key];
        } else {
          skipped++;
        }
      }
      const count = Object.keys(values).length;
      if (count === 0) continue;
      if (spec.apply) await spec.apply(values);
      else write(spec.store, values);
      applied += count;
    } catch {
      /* A malformed entry skips its own store only. */
    }
  }

  for (const blob of SETTINGS_BLOBS) {
    const section = snapshot[blob.section];
    if (!isRecord(section) || !(blob.key in section)) continue;
    if (blob.validator(section[blob.key])) {
      blob.set(section[blob.key]);
      applied++;
    } else {
      skipped++;
    }
  }

  try {
    await applyPlayerSettings();
  } catch {
    /* The stores hold the restored values; the next player start applies them. */
  }
  return { applied, skipped };
}
