#!/usr/bin/env node

/**
 * Maintains the SideStore source (source.json) kept on the `sidestore-source` release.
 *
 *   node scripts/sidestore-source.js upsert <existing-source.json | -> <metadata.json> <output.json>
 *
 * `upsert` adds one IPA version to the app, replacing a version with the same version
 * string, and keeps the versions newest first: SideStore takes the first as the latest.
 * metadata.json is written by the iOS release job from the IPA's Info.plist.
 */

const fs = require('fs');

const MAIN_BUNDLE_ID = 'me.presti.substreamer';
const TINT_COLOR = '#1f6feb';

function string(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be a non-empty string`);
  return value;
}
function positiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}
function url(value, name) {
  const result = string(value, name);
  try {
    if (new URL(result).protocol !== 'https:') throw new Error();
  } catch {
    throw new Error(`${name} must be a valid HTTPS URL`);
  }
  return result;
}

function validateMetadata(raw) {
  if (raw.bundleIdentifier !== MAIN_BUNDLE_ID) throw new Error(`bundleIdentifier must be ${MAIN_BUNDLE_ID}`);
  const repository = string(raw.repository, 'repository');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('repository must be owner/name');
  const headSHA = string(raw.headSHA, 'headSHA');
  if (!/^[0-9a-f]{40}$/i.test(headSHA)) throw new Error('headSHA must be a 40-character SHA');
  const version = string(raw.version, 'version');
  if (!/^\d+(\.\d+)*$/.test(version)) throw new Error('version must be dotted numbers');
  const metadata = {
    repository, headSHA, version,
    buildVersion: string(raw.buildVersion, 'buildVersion'),
    date: string(raw.date, 'date'), downloadURL: url(raw.downloadURL, 'downloadURL'),
    size: positiveInteger(raw.size, 'size'), minOSVersion: string(raw.minOSVersion, 'minOSVersion'),
    privacy: raw.privacy,
  };
  if (!raw.privacy || typeof raw.privacy !== 'object' || Array.isArray(raw.privacy)) throw new Error('privacy must be an object');
  if (Number.isNaN(Date.parse(metadata.date))) throw new Error('date must be ISO-8601');
  return metadata;
}

function sourceDefaults(repository) {
  return {
    name: 'Substreamer',
    subtitle: 'Substreamer release builds',
    description: 'Unsigned Substreamer release builds for SideStore.',
    iconURL: `https://raw.githubusercontent.com/${repository}/HEAD/src/assets/icon.png`,
    website: `https://github.com/${repository}`,
    tintColor: TINT_COLOR, featuredApps: [], apps: [], news: [],
  };
}

function normalizeSource(current, repository) {
  const defaults = sourceDefaults(repository);
  if (current == null) return defaults;
  if (typeof current !== 'object' || Array.isArray(current) || !Array.isArray(current.apps)) throw new Error('existing source must contain an apps array');
  for (const app of current.apps) {
    if (!app || typeof app !== 'object' || app.bundleIdentifier !== MAIN_BUNDLE_ID || !Array.isArray(app.versions)) {
      throw new Error('existing source contains an invalid app');
    }
  }
  return { ...defaults, ...current, apps: [...current.apps] };
}

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function versionFrom(metadata) {
  return {
    version: metadata.version, buildVersion: metadata.buildVersion, date: metadata.date,
    localizedDescription: `Build ${metadata.headSHA.slice(0, 7)}`,
    downloadURL: metadata.downloadURL, size: metadata.size, minOSVersion: metadata.minOSVersion,
  };
}

function updateSource(current, operation, raw) {
  if (operation !== 'upsert') throw new Error(`unknown operation: ${operation}`);
  const metadata = validateMetadata(raw);
  const source = normalizeSource(current, metadata.repository);
  const previous = source.apps.find((app) => app.bundleIdentifier === MAIN_BUNDLE_ID);
  const versions = (previous?.versions ?? []).filter((v) => v.version !== metadata.version);
  versions.push(versionFrom(metadata));
  versions.sort((a, b) => compareVersions(b.version, a.version));
  source.apps = [{
    name: 'Substreamer',
    bundleIdentifier: MAIN_BUNDLE_ID,
    developerName: 'Substreamer contributors',
    subtitle: 'Music streaming for Subsonic servers',
    localizedDescription: 'Substreamer release build.',
    iconURL: source.iconURL, tintColor: TINT_COLOR,
    category: 'music',
    versions,
    appPermissions: { entitlements: [], privacy: metadata.privacy },
  }];
  source.featuredApps = [MAIN_BUNDLE_ID];
  return source;
}

function main([operation, sourcePath, input, outputPath]) {
  if (!operation || !sourcePath || !input || !outputPath) throw new Error('Usage: sidestore-source.js upsert <existing-source-or-dash> <metadata> <output>');
  const current = sourcePath === '-' ? null : JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
  const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
  fs.writeFileSync(outputPath, `${JSON.stringify(updateSource(current, operation, raw), null, 2)}\n`);
}
if (require.main === module) { try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { MAIN_BUNDLE_ID, updateSource, validateMetadata };
