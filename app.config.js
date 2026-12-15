/**
 * Dynamic Expo config — extends `app.json` with values that can't live in
 * static JSON. Currently used only to inject `android.extraProguardRules`
 * from `plugins/proguard-rules.pro` (Phase 8 of
 * `plans/2026-05-22-audit-remediation-roadmap.md`).
 *
 * It also sets this fork's app id on both platforms. `app.json` keeps the
 * upstream id, so upstream release edits next to those lines merge cleanly.
 *
 * `SUBSTREAMER_IOS_SIDESTORE=1` resolves the SideStore build, which a free Apple ID
 * signs: no CarPlay, Siri or Wi-Fi info entitlements, and `extra.wifiSsidAvailable`
 * false because NetInfo reads no SSID without the Wi-Fi info entitlement.
 *
 * Everything else stays in `app.json`. Expo's resolution: this function
 * receives the parsed `app.json` in `context.config` and we patch the
 * `expo-build-properties` plugin's android config.
 */
const fs = require('fs');
const path = require('path');

const PROGUARD_RULES_PATH = path.join(__dirname, 'plugins', 'proguard-rules.pro');
const FORK_APP_ID = 'me.presti.substreamer';
const CARPLAY_APPEARANCE_PLUGIN = './plugins/with-carplay-appearance-fix';

module.exports = ({ config }) => {
  const extraProguardRules = fs.readFileSync(PROGUARD_RULES_PATH, 'utf8');
  const isSideStore = process.env.SUBSTREAMER_IOS_SIDESTORE === '1';

  const plugins = (config.plugins ?? [])
    .filter((entry) => !isSideStore || entry !== CARPLAY_APPEARANCE_PLUGIN)
    .map((entry) => {
      if (!Array.isArray(entry)) return entry;
      const [name, options] = entry;
      if (name === 'expo-build-properties') {
        return [
          name,
          {
            ...options,
            android: {
              ...(options?.android ?? {}),
              extraProguardRules,
            },
          },
        ];
      }
      if (isSideStore && name === 'react-native-queue-player') {
        return [name, { ...options, carplay: false, siri: false }];
      }
      return entry;
    });

  const resolved = {
    ...config,
    plugins,
    ios: { ...config.ios, bundleIdentifier: FORK_APP_ID },
    android: { ...config.android, package: FORK_APP_ID },
  };
  if (!isSideStore) return resolved;

  const entitlements = { ...(config.ios?.entitlements ?? {}) };
  delete entitlements['com.apple.developer.networking.wifi-info'];
  delete entitlements['com.apple.developer.carplay-audio'];

  return {
    ...resolved,
    ios: { ...resolved.ios, entitlements },
    extra: { ...config.extra, wifiSsidAvailable: false },
  };
};
