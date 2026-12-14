const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const { releaseVersion } = require('./release-version');

const SCRIPT = path.join(__dirname, 'release-version.js');

test('a build tag gives every version', () => {
  assert.deepEqual(releaseVersion('v8.1.9-5'), {
    versionName: '8.1.9-5',
    versionCode: 801090005,
    iosVersion: '8.1.9005',
    iosOk: true,
  });
});

test('a tag without a build number counts as build 0', () => {
  assert.deepEqual(releaseVersion('v8.1.9'), {
    versionName: '8.1.9',
    versionCode: 801090000,
    iosVersion: '8.1.9000',
    iosOk: true,
  });
});

test('codes rise with the tag and stay above the last code built from app.json', () => {
  const codes = ['v8.1.9', 'v8.1.9-4', 'v8.1.9-5', 'v8.1.10', 'v8.2.0-1', 'v9.0.0']
    .map((tag) => releaseVersion(tag).versionCode);
  assert.ok(codes[0] > 80000186);
  for (let i = 1; i < codes.length; i++) assert.ok(codes[i] > codes[i - 1], `${codes[i]} > ${codes[i - 1]}`);
});

test('a build number above 999 still builds Android but not iOS', () => {
  const v = releaseVersion('v8.1.9-1000');
  assert.equal(v.versionCode, 801091000);
  assert.equal(v.iosOk, false);
  assert.equal(releaseVersion('v8.1.9-999').iosOk, true);
});

test('the largest parts are accepted and one more is refused', () => {
  assert.equal(releaseVersion('v20.99.99-9999').versionCode, 2099999999);
  assert.throws(() => releaseVersion('v8.100.0'), /minor and patch/);
  assert.throws(() => releaseVersion('v8.1.100'), /minor and patch/);
  assert.throws(() => releaseVersion('v8.1.9-10000'), /build number/);
  assert.equal(releaseVersion('v21.0.0').versionCode, 2100000000);
  assert.throws(() => releaseVersion('v21.0.0-1'), /version code too large/);
});

test('anything else is not a release tag', () => {
  for (const tag of ['sidestore-source', '8.1.9-5', 'v8.1', 'v8.1.9-', 'v8.1.9-beta', '', undefined]) {
    assert.throws(() => releaseVersion(tag), /not a release tag/, String(tag));
  }
});

test('the command prints the $GITHUB_ENV lines', () => {
  const out = execFileSync(process.execPath, [SCRIPT, 'v8.1.9-5'], { encoding: 'utf8' });
  assert.equal(out, 'VERSION_NAME=8.1.9-5\nVERSION_CODE=801090005\nIOS_VERSION=8.1.9005\nIOS_OK=true\n');
});

test('the command fails on a tag it cannot use', () => {
  const run = spawnSync(process.execPath, [SCRIPT, 'sidestore-source'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /not a release tag/);
});
