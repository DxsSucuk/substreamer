const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const appConfig = require(path.join(ROOT, 'app.config.js'));

function appJson() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8')).expo;
}

test('the resolved config carries the fork app id on both platforms', () => {
  const config = appConfig({ config: appJson() });
  assert.equal(config.ios.bundleIdentifier, 'me.presti.substreamer');
  assert.equal(config.android.package, 'me.presti.substreamer');
});

test('app.json keeps the upstream id', () => {
  const json = appJson();
  assert.equal(json.ios.bundleIdentifier, 'com.ghenry22.substream2');
  assert.equal(json.android.package, 'com.ghenry22.substream2');
});

test('everything else is app.json plus the ProGuard rules', () => {
  const json = appJson();
  const config = appConfig({ config: appJson() });
  const rules = fs.readFileSync(path.join(ROOT, 'plugins', 'proguard-rules.pro'), 'utf8');

  const expected = structuredClone(json);
  expected.ios.bundleIdentifier = 'me.presti.substreamer';
  expected.android.package = 'me.presti.substreamer';
  expected.plugins = json.plugins.map((entry) =>
    Array.isArray(entry) && entry[0] === 'expo-build-properties'
      ? [entry[0], { ...entry[1], android: { ...(entry[1]?.android ?? {}), extraProguardRules: rules } }]
      : entry,
  );
  assert.deepEqual(config, expected);
});

test('the input config is not modified', () => {
  const json = appJson();
  const before = structuredClone(json);
  appConfig({ config: json });
  assert.deepEqual(json, before);
});

function sideStoreConfig() {
  process.env.SUBSTREAMER_IOS_SIDESTORE = '1';
  try {
    return appConfig({ config: appJson() });
  } finally {
    delete process.env.SUBSTREAMER_IOS_SIDESTORE;
  }
}

function queuePlayerOptions(config) {
  return config.plugins.find((entry) => Array.isArray(entry) && entry[0] === 'react-native-queue-player')[1];
}

test('production keeps the CarPlay and Wi-Fi info capabilities', () => {
  const config = appConfig({ config: appJson() });
  assert.equal(config.ios.entitlements['com.apple.developer.networking.wifi-info'], true);
  assert.equal(config.ios.entitlements['com.apple.developer.carplay-audio'], true);
  assert.ok(config.plugins.includes('./plugins/with-carplay-appearance-fix'));
  assert.equal(queuePlayerOptions(config).carplay, true);
  assert.equal(queuePlayerOptions(config).siri, true);
  assert.equal(config.extra.wifiSsidAvailable, undefined);
});

test('the SideStore build keeps the fork app id', () => {
  const config = sideStoreConfig();
  assert.equal(config.ios.bundleIdentifier, 'me.presti.substreamer');
  assert.equal(config.android.package, 'me.presti.substreamer');
});

test('the SideStore build drops the entitlements a free Apple ID cannot sign', () => {
  const json = appJson();
  const config = sideStoreConfig();
  const expected = { ...json.ios.entitlements };
  delete expected['com.apple.developer.networking.wifi-info'];
  delete expected['com.apple.developer.carplay-audio'];
  assert.deepEqual(config.ios.entitlements, expected);
});

test('the SideStore build drops the CarPlay plugin and turns off CarPlay and Siri', () => {
  const json = appJson();
  const config = sideStoreConfig();
  assert.ok(!config.plugins.includes('./plugins/with-carplay-appearance-fix'));
  assert.equal(config.plugins.length, json.plugins.length - 1);
  const jsonOptions = json.plugins.find((entry) => Array.isArray(entry) && entry[0] === 'react-native-queue-player')[1];
  assert.deepEqual(queuePlayerOptions(config), { ...jsonOptions, carplay: false, siri: false });
});

test('the SideStore build marks the Wi-Fi name as unavailable', () => {
  const json = appJson();
  const config = sideStoreConfig();
  assert.deepEqual(config.extra, { ...json.extra, wifiSsidAvailable: false });
});

test('the SideStore build does not modify the input config', () => {
  const json = appJson();
  const before = structuredClone(json);
  process.env.SUBSTREAMER_IOS_SIDESTORE = '1';
  try {
    appConfig({ config: json });
  } finally {
    delete process.env.SUBSTREAMER_IOS_SIDESTORE;
  }
  assert.deepEqual(json, before);
});
