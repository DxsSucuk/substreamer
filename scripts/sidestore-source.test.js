const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { MAIN_BUNDLE_ID, updateSource, validateMetadata } = require('./sidestore-source');

const SCRIPT = path.join(__dirname, 'sidestore-source.js');
const SHA = '1234567890abcdef1234567890abcdef12345678';

function metadata(overrides = {}) {
  return {
    repository: 'owner/substreamer',
    headSHA: SHA,
    bundleIdentifier: MAIN_BUNDLE_ID,
    version: '8.1.9006',
    buildVersion: '42.1',
    date: '2026-12-15T12:00:00Z',
    downloadURL: 'https://github.com/owner/substreamer/releases/download/v8.1.9-6/Substreamer-8.1.9006.ipa',
    size: 123,
    minOSVersion: '15.1',
    privacy: { NSLocationWhenInUseUsageDescription: 'Wi-Fi name' },
    ...overrides,
  };
}

const versionsOf = (source) => source.apps[0].versions.map((v) => v.version);

test('creates the first source with the app featured', () => {
  const source = updateSource(null, 'upsert', metadata());
  assert.deepEqual(source.apps.map((a) => a.bundleIdentifier), [MAIN_BUNDLE_ID]);
  assert.deepEqual(source.featuredApps, [MAIN_BUNDLE_ID]);
  assert.equal(source.website, 'https://github.com/owner/substreamer');
  assert.equal(source.apps[0].iconURL, 'https://raw.githubusercontent.com/owner/substreamer/HEAD/src/assets/icon.png');
  assert.deepEqual(source.apps[0].appPermissions, {
    entitlements: [],
    privacy: { NSLocationWhenInUseUsageDescription: 'Wi-Fi name' },
  });
  assert.deepEqual(source.apps[0].versions, [{
    version: '8.1.9006',
    buildVersion: '42.1',
    date: '2026-12-15T12:00:00Z',
    localizedDescription: 'Build 1234567',
    downloadURL: metadata().downloadURL,
    size: 123,
    minOSVersion: '15.1',
  }]);
});

test('keeps earlier versions, newest first', () => {
  let source = updateSource(null, 'upsert', metadata({ version: '8.1.9006' }));
  source = updateSource(source, 'upsert', metadata({ version: '8.1.10000' }));
  source = updateSource(source, 'upsert', metadata({ version: '8.2.1' }));
  assert.deepEqual(versionsOf(source), ['8.2.1', '8.1.10000', '8.1.9006']);
});

test('an older version published late stays below the newer ones', () => {
  let source = updateSource(null, 'upsert', metadata({ version: '8.1.9007' }));
  source = updateSource(source, 'upsert', metadata({ version: '8.1.9006' }));
  assert.deepEqual(versionsOf(source), ['8.1.9007', '8.1.9006']);
});

test('a rebuilt version replaces its own entry', () => {
  let source = updateSource(null, 'upsert', metadata({ version: '8.1.9006', buildVersion: '42.1' }));
  source = updateSource(source, 'upsert', metadata({ version: '8.1.9007', buildVersion: '43.1' }));
  source = updateSource(source, 'upsert', metadata({ version: '8.1.9006', buildVersion: '42.2' }));
  assert.deepEqual(versionsOf(source), ['8.1.9007', '8.1.9006']);
  assert.equal(source.apps[0].versions[1].buildVersion, '42.2');
});

test('keeps the existing source fields', () => {
  const first = updateSource(null, 'upsert', metadata());
  const source = updateSource({ ...first, name: 'Renamed' }, 'upsert', metadata({ version: '8.1.9007' }));
  assert.equal(source.name, 'Renamed');
  assert.deepEqual(source.news, []);
});

test('rejects invalid metadata', () => {
  const cases = [
    [{ bundleIdentifier: 'com.ghenry22.substream2' }, /bundleIdentifier/],
    [{ repository: 'not a repo' }, /repository/],
    [{ headSHA: 'short' }, /40-character/],
    [{ version: '8.1.9-6' }, /version/],
    [{ buildVersion: '' }, /buildVersion/],
    [{ date: 'yesterday' }, /ISO-8601/],
    [{ downloadURL: 'http://example.com/a.ipa' }, /HTTPS/],
    [{ downloadURL: 'bad' }, /HTTPS/],
    [{ size: 0 }, /size/],
    [{ minOSVersion: undefined }, /minOSVersion/],
    [{ privacy: [] }, /privacy/],
  ];
  for (const [override, message] of cases) {
    assert.throws(() => validateMetadata(metadata(override)), message);
  }
});

test('rejects a malformed existing source', () => {
  assert.throws(() => updateSource({ apps: 'bad' }, 'upsert', metadata()), /apps array/);
  assert.throws(() => updateSource([], 'upsert', metadata()), /apps array/);
  assert.throws(() => updateSource({ apps: [{ bundleIdentifier: 'other', versions: [] }] }, 'upsert', metadata()), /invalid app/);
  assert.throws(() => updateSource({ apps: [{ bundleIdentifier: MAIN_BUNDLE_ID }] }, 'upsert', metadata()), /invalid app/);
});

test('rejects an unknown operation', () => {
  assert.throws(() => updateSource(null, 'remove-pr', metadata()), /unknown operation/);
});

test('the command line creates and then updates a source file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidestore-source-'));
  try {
    const meta = path.join(dir, 'metadata.json');
    const first = path.join(dir, 'first.json');
    const second = path.join(dir, 'second.json');
    fs.writeFileSync(meta, JSON.stringify(metadata()));
    assert.equal(spawnSync(process.execPath, [SCRIPT, 'upsert', '-', meta, first]).status, 0);
    fs.writeFileSync(meta, JSON.stringify(metadata({ version: '8.1.9007' })));
    assert.equal(spawnSync(process.execPath, [SCRIPT, 'upsert', first, meta, second]).status, 0);
    assert.deepEqual(versionsOf(JSON.parse(fs.readFileSync(second, 'utf8'))), ['8.1.9007', '8.1.9006']);

    const failed = spawnSync(process.execPath, [SCRIPT, 'upsert', '-'], { encoding: 'utf8' });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /Usage/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
