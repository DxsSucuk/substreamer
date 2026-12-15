const test = require('node:test');
const assert = require('node:assert/strict');

const { releaseNotes, addToChangelog } = require('./release-notes');

const COMPARE = 'https://github.com/owner/repo/compare/v8.1.9-5...v8.1.9-6';

function notes(subjects) {
  return releaseNotes({ version: '8.1.9-6', date: '2026-12-15', subjects, compareUrl: COMPARE });
}

test('the entry has the heading, one bullet per commit and the compare link', () => {
  assert.equal(
    notes(['Store lyrics for downloaded songs', 'fix: empty downloads counted as successful']),
    '# [8.1.9-6] - 2026-12-15\n\n'
      + '- Store lyrics for downloaded songs\n'
      + '- fix: empty downloads counted as successful\n\n'
      + `**Full Changelog**: ${COMPARE}\n`,
  );
});

test('bot and web-editor commits are left out', () => {
  const entry = notes([
    'ci: update coverage badge [skip ci]',
    'Add CHANGELOG entry for v8.1.9-5 [skip ci]',
    'Update README.md',
    'Update CHANGELOG.md',
    'Keep downloads running in the background on Android',
  ]);
  assert.deepEqual(entry.split('\n').filter((line) => line.startsWith('- ')), [
    '- Keep downloads running in the background on Android',
  ]);
});

test('a release with nothing noteworthy says so', () => {
  assert.match(notes([]), /^- No notable changes$/m);
  assert.match(notes(['ci: update coverage badge [skip ci]']), /^- No notable changes$/m);
});

const CHANGELOG = '# Changelog\n\n## [8.1.9-4] - 2026-12-14\n\n- Older change\n';

test('the entry goes above the newest entry and the old ones stay as they are', () => {
  const entry = notes(['New change']);
  assert.equal(addToChangelog(CHANGELOG, entry), `# Changelog\n\n${entry}\n## [8.1.9-4] - 2026-12-14\n\n- Older change\n`);
});

test('adding the same version again changes nothing', () => {
  const once = addToChangelog(CHANGELOG, notes(['New change']));
  assert.equal(addToChangelog(once, notes(['Different text'])), once);
});

test('a changelog with only a title gets the entry after it', () => {
  const entry = notes(['New change']);
  assert.equal(addToChangelog('# Changelog\n', entry), `# Changelog\n\n${entry}`);
});

test('a commit cherry-picked onto another branch is listed once', () => {
  const entry = notes(['Add the v8.1.9-5 release notes', 'Add the v8.1.9-5 release notes', 'Other change']);
  assert.deepEqual(entry.split('\n').filter((line) => line.startsWith('- ')), [
    '- Add the v8.1.9-5 release notes',
    '- Other change',
  ]);
});
