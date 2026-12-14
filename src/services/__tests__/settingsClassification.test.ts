/**
 * Every persisted store is either in the settings backup or excluded from it
 * with a reason, and every persisted key of an included store is either
 * allowlisted (with a validator) or excluded with a reason. A new store or key
 * fails here until it is classified.
 */
import fs from 'fs';
import path from 'path';

jest.mock('../../store/persistence/kvStorage', () => require('../../store/persistence/__mocks__/kvStorage'));
jest.mock('../playerService', () => ({ applyPlayerSettings: jest.fn(), hasEqualizerPreset: jest.fn() }));
jest.mock('../autoOfflineService', () => ({ checkLocationPermission: jest.fn() }));
jest.mock('../../i18n/i18n', () => ({ __esModule: true, default: {}, getInitialLocale: jest.fn() }));

import { SETTINGS_BLOBS, SETTINGS_STORES, persistName } from '../settingsBackup';
import * as autoOffline from '../../store/autoOfflineStore';
import * as backup from '../../store/backupStore';
import * as equalizerSettings from '../../store/equalizerSettingsStore';
import * as layoutPreferences from '../../store/layoutPreferencesStore';
import * as locale from '../../store/localeStore';
import * as offlineMode from '../../store/offlineModeStore';
import * as playbackSettings from '../../store/playbackSettingsStore';
import * as searchSettings from '../../store/searchSettingsStore';
import * as shareSettings from '../../store/shareSettingsStore';
import * as storageLimit from '../../store/storageLimitStore';
import * as theme from '../../store/themeStore';

/** Store file -> its module and persist name, for the stores in the settings backup. */
const INCLUDED: Record<string, { module: object; name: string }> = {
  playbackSettingsStore: { module: playbackSettings, name: 'substreamer-playback-settings' },
  layoutPreferencesStore: { module: layoutPreferences, name: 'substreamer-layout-preferences' },
  themeStore: { module: theme, name: 'substreamer-theme' },
  localeStore: { module: locale, name: 'substreamer-locale' },
  equalizerSettingsStore: { module: equalizerSettings, name: 'substreamer-equalizer-settings' },
  storageLimitStore: { module: storageLimit, name: 'substreamer-storage-limit' },
  autoOfflineStore: { module: autoOffline, name: 'substreamer-auto-offline' },
  offlineModeStore: { module: offlineMode, name: 'substreamer-offline-mode' },
  shareSettingsStore: { module: shareSettings, name: 'substreamer-share-settings' },
  backupStore: { module: backup, name: 'substreamer-backup-settings' },
  searchSettingsStore: { module: searchSettings, name: 'substreamer-search-settings' },
};

/** Store file -> why it is not in the settings backup. */
const EXCLUDED: Record<string, string> = {
  authStore: 'credentials',
  deviceIdentityStore: 'per-install identity; the backup meta carries it',
  onboardingStore: 'one-off marker',
  backgroundPlaybackPromptStore: 'one-off marker',
  batteryOptimizationStore: 'permission state',
  migrationStore: 'migration marker',
  albumListsStore: 'server data cache',
  scanStatusStore: 'server data cache',
  serverInfoStore: 'server data cache',
  syncStatusStore: 'server data cache',
  genreStore: 'server data cache',
  sharesStore: 'server data cache',
  ratingStore: 'server data cache',
  recentSearchStore: 'history, not a preference',
  bookmarksStore: 'its own backup dataset',
  mbidOverrideStore: 'its own backup dataset',
  scrobbleExclusionStore: 'its own backup dataset',
};

/** Persist name -> persisted keys of an included store that are not restored, with why. */
const EXCLUDED_KEYS: Record<string, Record<string, string>> = {
  'substreamer-auto-offline': { locationPermissionGranted: 'per-install permission state' },
  'substreamer-offline-mode': { offlineMode: 'transient' },
  'substreamer-backup-settings': { lastBackupTimes: 'state, not a preference' },
};

const STORE_DIR = path.join(__dirname, '../../store');

function persistedStoreFiles(): string[] {
  return fs
    .readdirSync(STORE_DIR)
    .filter((f) => f.endsWith('.ts'))
    .filter((f) => {
      const code = fs
        .readFileSync(path.join(STORE_DIR, f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      return /\bpersist\s*\(/.test(code);
    })
    .map((f) => f.replace(/\.ts$/, ''));
}

type PersistApi = { persist: { getOptions: () => { name?: string; partialize?: (s: unknown) => object } } };

function partializedKeys(store: { getState(): object } & PersistApi): string[] {
  const { partialize } = store.persist.getOptions();
  return Object.keys(partialize ? partialize(store.getState()) : store.getState());
}

describe('settings backup classification', () => {
  it('classifies every persisted store exactly once', () => {
    const files = persistedStoreFiles();
    const classified = [...Object.keys(INCLUDED), ...Object.keys(EXCLUDED)];

    expect(files.length).toBeGreaterThan(0);
    expect(new Set(classified).size).toBe(classified.length);
    expect(files.filter((f) => !classified.includes(f))).toEqual([]);
    expect(classified.filter((f) => !files.includes(f))).toEqual([]);
  });

  it('does not count a persist( in a comment', () => {
    expect(persistedStoreFiles()).not.toContain('musicCacheStore');
  });

  it('includes exactly the stores the INCLUDED files export', () => {
    const fromFiles = Object.values(INCLUDED).map(({ module, name }) => {
      const store = Object.values(module).find(
        (v) => (v as Partial<PersistApi>)?.persist?.getOptions().name === name,
      );
      expect(store).toBeDefined();
      return store;
    });

    expect(SETTINGS_STORES.map((s) => s.store)).toEqual(expect.arrayContaining(fromFiles));
    expect(SETTINGS_STORES).toHaveLength(fromFiles.length);
  });

  it.each(SETTINGS_STORES.map((s) => [persistName(s.store), s] as const))(
    '%s: every persisted key is allowlisted with a validator or excluded',
    (name, spec) => {
      const persisted = partializedKeys(spec.store as never);
      const allowlisted = Object.keys(spec.validators);
      const excluded = Object.keys(EXCLUDED_KEYS[name] ?? {});

      for (const key of allowlisted) expect(typeof spec.validators[key]).toBe('function');
      expect(persisted.filter((k) => !allowlisted.includes(k) && !excluded.includes(k))).toEqual([]);
      expect([...allowlisted, ...excluded].filter((k) => !persisted.includes(k))).toEqual([]);
      expect(allowlisted.filter((k) => excluded.includes(k))).toEqual([]);
    },
  );

  it('gives every hand-rolled settings blob a validator', () => {
    for (const blob of SETTINGS_BLOBS) {
      expect(typeof blob.validator).toBe('function');
      expect(blob.validator(blob.get())).toBe(true);
    }
  });
});
