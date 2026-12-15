jest.mock('../../store/persistence/kvStorage', () => require('../../store/persistence/__mocks__/kvStorage'));

const mockApplyPlayerSettings = jest.fn();
const mockHasEqualizerPreset = jest.fn();
jest.mock('../playerService', () => ({
  applyPlayerSettings: () => mockApplyPlayerSettings(),
  hasEqualizerPreset: (name: string) => mockHasEqualizerPreset(name),
}));

const mockCheckLocationPermission = jest.fn();
let mockHomeWifiSupported = true;
jest.mock('../autoOfflineService', () => ({
  get HOME_WIFI_SUPPORTED() {
    return mockHomeWifiSupported;
  },
  checkLocationPermission: () => mockCheckLocationPermission(),
}));

const mockChangeLanguage = jest.fn();
const mockGetInitialLocale = jest.fn();
jest.mock('../../i18n/i18n', () => ({
  __esModule: true,
  default: { changeLanguage: (...args: unknown[]) => mockChangeLanguage(...args) },
  getInitialLocale: () => mockGetInitialLocale(),
}));

import { Platform } from 'react-native';
import { EQ_BAND_COUNT } from 'react-native-queue-player';

import { authStore } from '../../store/authStore';
import { autoOfflineStore } from '../../store/autoOfflineStore';
import { backupStore } from '../../store/backupStore';
import { EQ_CUSTOM_PRESET_LABEL, equalizerSettingsStore } from '../../store/equalizerSettingsStore';
import { imageCacheStore } from '../../store/imageCacheStore';
import { layoutPreferencesStore } from '../../store/layoutPreferencesStore';
import { localeStore } from '../../store/localeStore';
import { musicCacheStore } from '../../store/musicCacheStore';
import { offlineModeStore } from '../../store/offlineModeStore';
import { playbackSettingsStore } from '../../store/playbackSettingsStore';
import { searchSettingsStore } from '../../store/searchSettingsStore';
import { shareSettingsStore } from '../../store/shareSettingsStore';
import { storageLimitStore } from '../../store/storageLimitStore';
import { themeStore } from '../../store/themeStore';
import {
  SETTINGS_STORES,
  applySettingsSnapshot,
  collectSettingsSnapshot,
  persistName,
  type SettingsSnapshot,
} from '../settingsBackup';

const THEME = 'substreamer-theme';
const PLAYBACK = 'substreamer-playback-settings';
const LAYOUT = 'substreamer-layout-preferences';
const LOCALE = 'substreamer-locale';
const EQ = 'substreamer-equalizer-settings';
const STORAGE = 'substreamer-storage-limit';
const AUTO_OFFLINE = 'substreamer-auto-offline';
const SHARE = 'substreamer-share-settings';
const BACKUP = 'substreamer-backup-settings';

const OTHER_PLATFORM = Platform.OS === 'android' ? 'ios' : 'android';

/** A snapshot holding only the given store entries. */
function snapshotOf(
  stores: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { schema: 1, platform: Platform.OS, stores, ...extra };
}

const initial = new Map<object, object>();
beforeAll(() => {
  for (const spec of SETTINGS_STORES) initial.set(spec.store, { ...spec.store.getState() });
});

beforeEach(() => {
  for (const [store, state] of initial) (store as typeof themeStore).setState(state as never);
  mockApplyPlayerSettings.mockReset().mockResolvedValue(undefined);
  mockHasEqualizerPreset.mockReset().mockImplementation((n: string) => ['Flat', 'Rock'].includes(n));
  mockCheckLocationPermission.mockReset().mockResolvedValue(false);
  mockHomeWifiSupported = true;
  mockChangeLanguage.mockReset().mockResolvedValue(undefined);
  mockGetInitialLocale.mockReset().mockReturnValue('de');
  musicCacheStore.getState().setMaxConcurrentDownloads(3);
  imageCacheStore.getState().setMaxConcurrentImageDownloads(5);
});

describe('collectSettingsSnapshot', () => {
  it('holds exactly the allowlisted keys of each included store', () => {
    const snapshot = collectSettingsSnapshot();

    expect(Object.keys(snapshot.stores).sort()).toEqual(
      SETTINGS_STORES.map((s) => persistName(s.store)).sort(),
    );
    for (const spec of SETTINGS_STORES) {
      expect(Object.keys(snapshot.stores[persistName(spec.store)].state).sort())
        .toEqual(Object.keys(spec.validators).sort());
    }
    expect(snapshot.stores[AUTO_OFFLINE].state).not.toHaveProperty('locationPermissionGranted');
    expect(snapshot.stores['substreamer-offline-mode'].state).not.toHaveProperty('offlineMode');
    expect(snapshot.stores[BACKUP].state).not.toHaveProperty('lastBackupTimes');
    expect(snapshot.stores[STORAGE].state).not.toHaveProperty('isStorageFull');
  });

  it('records each store version, the platform and the concurrency settings', () => {
    musicCacheStore.getState().setMaxConcurrentDownloads(5);
    imageCacheStore.getState().setMaxConcurrentImageDownloads(10);

    const snapshot = collectSettingsSnapshot();

    expect(snapshot.schema).toBe(1);
    expect(snapshot.platform).toBe(Platform.OS);
    expect(snapshot.stores[PLAYBACK].version).toBe(1);
    expect(snapshot.stores[BACKUP].version).toBe(1);
    expect(snapshot.stores[THEME].version).toBe(0);
    expect(snapshot.musicCache).toEqual({ maxConcurrentDownloads: 5 });
    expect(snapshot.imageCache).toEqual({ maxConcurrentImageDownloads: 10 });
  });

  it('never contains credentials or the session', () => {
    authStore.setState({
      serverUrl: 'https://secret-server.example',
      primaryServerUrl: 'https://secret-server.example',
      username: 'secret-user',
      password: 'secret-password',
      isLoggedIn: true,
    });

    const json = JSON.stringify(collectSettingsSnapshot());

    expect(json).not.toContain('secret-password');
    expect(json).not.toContain('secret-user');
    expect(json).not.toContain('secret-server');
    for (const key of Object.keys(authStore.getState())) {
      expect(json).not.toContain(`"${key}"`);
    }
  });
});

describe('applySettingsSnapshot', () => {
  it('round-trips a collected snapshot', async () => {
    themeStore.getState().setThemePreference('light');
    themeStore.getState().setPrimaryColor('#E91429');
    layoutPreferencesStore.getState().setListLength(50);
    playbackSettingsStore.getState().setPlaybackMode('crossfade');
    storageLimitStore.setState({ limitMode: 'fixed', maxCacheSizeGB: 12 });
    musicCacheStore.getState().setMaxConcurrentDownloads(1);
    const snapshot = JSON.parse(JSON.stringify(collectSettingsSnapshot())) as SettingsSnapshot;
    for (const [store, state] of initial) (store as typeof themeStore).setState(state as never);
    musicCacheStore.getState().setMaxConcurrentDownloads(3);

    const result = await applySettingsSnapshot(snapshot, { sameServer: true });

    expect(themeStore.getState().themePreference).toBe('light');
    expect(themeStore.getState().primaryColor).toBe('#E91429');
    expect(layoutPreferencesStore.getState().listLength).toBe(50);
    expect(playbackSettingsStore.getState().playbackMode).toBe('crossfade');
    expect(storageLimitStore.getState()).toMatchObject({ limitMode: 'fixed', maxCacheSizeGB: 12 });
    expect(musicCacheStore.getState().maxConcurrentDownloads).toBe(1);
    const total = SETTINGS_STORES.reduce((n, s) => n + Object.keys(s.validators).length, 0) + 2;
    expect(result).toEqual({ applied: total, skipped: 0 });
  });

  it('ignores unknown stores and unknown keys', async () => {
    const result = await applySettingsSnapshot(snapshotOf({
      'substreamer-from-a-newer-app': { version: 0, state: { themePreference: 'light' } },
      [THEME]: { version: 0, state: { themePreference: 'light', futureKey: 1 } },
    }), { sameServer: true });

    expect(themeStore.getState().themePreference).toBe('light');
    expect(themeStore.getState()).not.toHaveProperty('futureKey');
    expect(result).toEqual({ applied: 1, skipped: 0 });
  });

  it('rejects values outside each key\'s allowed set and keeps the current value', async () => {
    const result = await applySettingsSnapshot(snapshotOf({
      [THEME]: { version: 0, state: { themePreference: 'purple', primaryColor: 'red' } },
      [LAYOUT]: { version: 0, state: { listLength: 25, albumLayout: 'grid', dateFormat: 7 } },
      [PLAYBACK]: { version: 1, state: { maxBitRate: 100, lookaheadCount: 4, repeatMode: 'one' } },
      [STORAGE]: { version: 0, state: { maxCacheSizeGB: 2.5, limitMode: 'unlimited' } },
    }), { sameServer: true });

    expect(themeStore.getState().themePreference).toBe('dark');
    expect(themeStore.getState().primaryColor).toBeNull();
    expect(layoutPreferencesStore.getState().listLength).toBe(20);
    expect(layoutPreferencesStore.getState().albumLayout).toBe('grid');
    expect(playbackSettingsStore.getState().maxBitRate).toBeNull();
    expect(playbackSettingsStore.getState().lookaheadCount).toBe(3);
    expect(playbackSettingsStore.getState().repeatMode).toBe('one');
    expect(storageLimitStore.getState().maxCacheSizeGB).toBe(0);
    expect(result).toEqual({ applied: 2, skipped: 8 });
  });

  it('restores a value onto a null default, and null onto a non-null default', async () => {
    await applySettingsSnapshot(snapshotOf({
      [THEME]: { version: 0, state: { primaryColor: '#ff0000' } },
      [PLAYBACK]: { version: 1, state: { maxBitRate: 320, downloadMaxBitRate: null } },
    }), { sameServer: true });

    expect(themeStore.getState().primaryColor).toBe('#ff0000');
    expect(playbackSettingsStore.getState().maxBitRate).toBe(320);
    expect(playbackSettingsStore.getState().downloadMaxBitRate).toBeNull();
  });

  it('restores the search setting and the shuffle limit, and rejects an unknown limit', async () => {
    await applySettingsSnapshot(snapshotOf({
      'substreamer-search-settings': { version: 0, state: { alwaysSearchServer: true } },
      [PLAYBACK]: { version: 1, state: { shuffleAllLimit: 1000 } },
    }), { sameServer: true });
    expect(searchSettingsStore.getState().alwaysSearchServer).toBe(true);
    expect(playbackSettingsStore.getState().shuffleAllLimit).toBe(1000);

    const result = await applySettingsSnapshot(snapshotOf({
      [PLAYBACK]: { version: 1, state: { shuffleAllLimit: 333 } },
    }), { sameServer: true });
    expect(playbackSettingsStore.getState().shuffleAllLimit).toBe(1000);
    expect(result.skipped).toBe(1);
  });

  it('keeps the current value of a key the snapshot does not hold', async () => {
    layoutPreferencesStore.getState().setSongLayout('grid');

    await applySettingsSnapshot(snapshotOf({
      [LAYOUT]: { version: 0, state: { albumLayout: 'grid' } },
    }), { sameServer: true });

    expect(layoutPreferencesStore.getState().songLayout).toBe('grid');
    expect(layoutPreferencesStore.getState().artistLayout).toBe('list');
  });

  it('normalises custom formats through the setters and rejects an empty one', async () => {
    const result = await applySettingsSnapshot(snapshotOf({
      [PLAYBACK]: { version: 1, state: { streamFormat: ' OPUS_custom ', downloadFormat: '  ' } },
    }), { sameServer: true });

    expect(playbackSettingsStore.getState().streamFormat).toBe('opus_custom');
    expect(playbackSettingsStore.getState().downloadFormat).toBe('mp3');
    expect(result).toEqual({ applied: 1, skipped: 1 });
  });

  it('runs an older playback snapshot through the store\'s migrate', async () => {
    playbackSettingsStore.setState({ showSkipIntervalButtons: false, showSleepTimerButton: false });

    await applySettingsSnapshot(snapshotOf({
      [PLAYBACK]: {
        version: 0,
        state: { showSkipIntervalButtons: false, showSleepTimerButton: false, skipForwardInterval: 60 },
      },
    }), { sameServer: true });

    expect(playbackSettingsStore.getState().showSkipIntervalButtons).toBe(true);
    expect(playbackSettingsStore.getState().showSleepTimerButton).toBe(true);
    expect(playbackSettingsStore.getState().skipForwardInterval).toBe(60);
  });

  it('runs an older backup-settings snapshot through its migrate', async () => {
    backupStore.setState({ lastBackupTimes: { k: 1 } });

    await applySettingsSnapshot(snapshotOf({
      [BACKUP]: { version: 0, state: { autoBackupEnabled: false, lastBackupTime: 5 } },
    }), { sameServer: true });

    expect(backupStore.getState().autoBackupEnabled).toBe(false);
    expect(backupStore.getState().lastBackupTimes).toEqual({ k: 1 });
  });

  it('skips a store saved by a newer store version', async () => {
    const result = await applySettingsSnapshot(snapshotOf({
      [THEME]: { version: 1, state: { themePreference: 'light', primaryColor: null } },
      [LAYOUT]: { version: 0, state: { albumLayout: 'grid' } },
    }), { sameServer: true });

    expect(themeStore.getState().themePreference).toBe('dark');
    expect(layoutPreferencesStore.getState().albumLayout).toBe('grid');
    expect(result).toEqual({ applied: 1, skipped: 2 });
  });

  it('restores the share address only onto the same server', async () => {
    const snap = snapshotOf({ [SHARE]: { version: 0, state: { shareBaseUrl: 'https://share.example' } } });

    const other = await applySettingsSnapshot(snap, { sameServer: false });
    expect(shareSettingsStore.getState().shareBaseUrl).toBeNull();
    expect(other).toEqual({ applied: 0, skipped: 1 });

    await applySettingsSnapshot(snap, { sameServer: true });
    expect(shareSettingsStore.getState().shareBaseUrl).toBe('https://share.example');
  });

  it('restores estimateContentLength only from the same platform', async () => {
    const current = playbackSettingsStore.getState().estimateContentLength;

    await applySettingsSnapshot(snapshotOf(
      { [PLAYBACK]: { version: 1, state: { estimateContentLength: !current } } },
      { platform: OTHER_PLATFORM },
    ), { sameServer: true });
    expect(playbackSettingsStore.getState().estimateContentLength).toBe(current);

    await applySettingsSnapshot(snapshotOf(
      { [PLAYBACK]: { version: 1, state: { estimateContentLength: !current } } },
    ), { sameServer: true });
    expect(playbackSettingsStore.getState().estimateContentLength).toBe(!current);
  });

  describe('auto offline', () => {
    const autoOffline = (state: Record<string, unknown>) =>
      snapshotOf({ [AUTO_OFFLINE]: { version: 0, state } });

    it('restores home Wi-Fi disabled when location permission is not granted', async () => {
      await applySettingsSnapshot(
        autoOffline({ enabled: true, mode: 'home-wifi', homeSSIDs: ['Home'] }),
        { sameServer: true },
      );

      expect(mockCheckLocationPermission).toHaveBeenCalled();
      expect(autoOfflineStore.getState()).toMatchObject({
        enabled: false,
        mode: 'home-wifi',
        homeSSIDs: ['Home'],
      });
    });

    it('restores home Wi-Fi enabled when location permission is granted', async () => {
      mockCheckLocationPermission.mockResolvedValue(true);

      await applySettingsSnapshot(
        autoOffline({ enabled: true, mode: 'home-wifi', homeSSIDs: ['Home'] }),
        { sameServer: true },
      );

      expect(autoOfflineStore.getState().enabled).toBe(true);
    });

    it('restores Wi-Fi-only mode enabled without a permission check', async () => {
      await applySettingsSnapshot(autoOffline({ enabled: true, mode: 'wifi-only' }), { sameServer: true });

      expect(mockCheckLocationPermission).not.toHaveBeenCalled();
      expect(autoOfflineStore.getState().enabled).toBe(true);
    });

    it('checks the permission against the current mode when the snapshot has none', async () => {
      autoOfflineStore.setState({ mode: 'home-wifi' });

      await applySettingsSnapshot(autoOffline({ enabled: true }), { sameServer: true });

      expect(autoOfflineStore.getState().enabled).toBe(false);
    });

    describe('on a build that cannot read the Wi-Fi name', () => {
      beforeEach(() => {
        mockHomeWifiSupported = false;
        mockCheckLocationPermission.mockResolvedValue(true);
      });

      it('restores home Wi-Fi as Wi-Fi only, off, keeping the networks', async () => {
        await applySettingsSnapshot(
          autoOffline({ enabled: true, mode: 'home-wifi', homeSSIDs: ['Home'] }),
          { sameServer: true },
        );

        expect(autoOfflineStore.getState()).toMatchObject({
          enabled: false,
          mode: 'wifi-only',
          homeSSIDs: ['Home'],
        });
      });

      it('maps the current home Wi-Fi mode when the snapshot has none', async () => {
        autoOfflineStore.setState({ mode: 'home-wifi', enabled: false });

        await applySettingsSnapshot(autoOffline({ enabled: true }), { sameServer: true });

        expect(autoOfflineStore.getState()).toMatchObject({ enabled: false, mode: 'wifi-only' });
      });

      it('restores Wi-Fi only mode as saved', async () => {
        await applySettingsSnapshot(autoOffline({ enabled: true, mode: 'wifi-only' }), { sameServer: true });

        expect(autoOfflineStore.getState()).toMatchObject({ enabled: true, mode: 'wifi-only' });
      });
    });

    it('rejects a non-string SSID list', async () => {
      const result = await applySettingsSnapshot(autoOffline({ homeSSIDs: ['ok', 3] }), { sameServer: true });

      expect(autoOfflineStore.getState().homeSSIDs).toEqual([]);
      expect(result).toEqual({ applied: 0, skipped: 1 });
    });
  });

  describe('equalizer', () => {
    const eq = (state: Record<string, unknown>) => snapshotOf({ [EQ]: { version: 0, state } });
    const gains = (v: number) => new Array<number>(EQ_BAND_COUNT).fill(v);

    it('keeps a preset this install has', async () => {
      await applySettingsSnapshot(eq({ enabled: true, gains: gains(2), presetName: 'Rock' }), { sameServer: true });

      expect(equalizerSettingsStore.getState()).toMatchObject({ enabled: true, gains: gains(2), presetName: 'Rock' });
    });

    it('shows an unknown preset as Custom', async () => {
      await applySettingsSnapshot(eq({ gains: gains(1), presetName: 'My Old Preset' }), { sameServer: true });

      expect(equalizerSettingsStore.getState().presetName).toBe(EQ_CUSTOM_PRESET_LABEL);
      expect(equalizerSettingsStore.getState().gains).toEqual(gains(1));
    });

    it('rejects gains of the wrong band count or out of range', async () => {
      const wrongCount = await applySettingsSnapshot(eq({ gains: [1, 2, 3] }), { sameServer: true });
      const outOfRange = await applySettingsSnapshot(eq({ gains: gains(40) }), { sameServer: true });
      const notNumbers = await applySettingsSnapshot(eq({ gains: gains(0).map(String) }), { sameServer: true });

      expect(equalizerSettingsStore.getState().gains).toEqual(gains(0));
      expect([wrongCount.skipped, outOfRange.skipped, notNumbers.skipped]).toEqual([1, 1, 1]);
    });
  });

  it('switches the language through getInitialLocale after restoring the locale', async () => {
    await applySettingsSnapshot(snapshotOf({ [LOCALE]: { version: 0, state: { locale: null } } }), { sameServer: true });
    localeStore.setState({ locale: 'en' });

    await applySettingsSnapshot(snapshotOf({ [LOCALE]: { version: 0, state: { locale: 'fr' } } }), { sameServer: true });

    expect(localeStore.getState().locale).toBe('fr');
    expect(mockChangeLanguage).toHaveBeenCalledTimes(2);
    expect(mockChangeLanguage).toHaveBeenLastCalledWith('de');
  });

  it('rejects an unsupported locale and leaves the language alone', async () => {
    const result = await applySettingsSnapshot(
      snapshotOf({ [LOCALE]: { version: 0, state: { locale: 'xx-unsupported' } } }),
      { sameServer: true },
    );

    expect(localeStore.getState().locale).toBeNull();
    expect(mockChangeLanguage).not.toHaveBeenCalled();
    expect(result).toEqual({ applied: 0, skipped: 1 });
  });

  it('restores the concurrency settings through their setters', async () => {
    const result = await applySettingsSnapshot(snapshotOf({}, {
      musicCache: { maxConcurrentDownloads: 5 },
      imageCache: { maxConcurrentImageDownloads: 7 },
    }), { sameServer: true });

    expect(musicCacheStore.getState().maxConcurrentDownloads).toBe(5);
    expect(imageCacheStore.getState().maxConcurrentImageDownloads).toBe(5);
    expect(result).toEqual({ applied: 1, skipped: 1 });
  });

  it('pushes the restored values to the player', async () => {
    await applySettingsSnapshot(snapshotOf({
      [PLAYBACK]: { version: 1, state: { repeatMode: 'all' } },
    }), { sameServer: true });

    expect(mockApplyPlayerSettings).toHaveBeenCalledTimes(1);
  });

  it('keeps the restored values when the player push fails', async () => {
    mockApplyPlayerSettings.mockRejectedValue(new Error('engine gone'));

    const result = await applySettingsSnapshot(snapshotOf({
      [PLAYBACK]: { version: 1, state: { repeatMode: 'all' } },
    }), { sameServer: true });

    expect(playbackSettingsStore.getState().repeatMode).toBe('all');
    expect(result.applied).toBe(1);
  });

  it('applies nothing from a snapshot that is not an object', async () => {
    await expect(applySettingsSnapshot(null, { sameServer: true })).resolves.toEqual({ applied: 0, skipped: 0 });
    await expect(applySettingsSnapshot('x', { sameServer: true })).resolves.toEqual({ applied: 0, skipped: 0 });
    await expect(applySettingsSnapshot({ stores: [] }, { sameServer: true }))
      .resolves.toEqual({ applied: 0, skipped: 0 });
  });

  it('ignores a malformed store entry and carries on with the others', async () => {
    mockChangeLanguage.mockRejectedValue(new Error('i18n failed'));

    const result = await applySettingsSnapshot(snapshotOf({
      [LAYOUT]: { version: 0 },
      [STORAGE]: { version: 'x', state: { limitMode: 'fixed' } },
      [LOCALE]: { version: 0, state: { locale: 'fr' } },
      [THEME]: { version: 0, state: { themePreference: 'light' } },
    }), { sameServer: true });

    expect(storageLimitStore.getState().limitMode).toBe('none');
    expect(themeStore.getState().themePreference).toBe('light');
    expect(result).toEqual({ applied: 1, skipped: 0 });
  });
});
