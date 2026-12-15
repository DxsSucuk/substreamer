#!/usr/bin/env node

/**
 * Release notes for a tag, in the format the GitHub release body and CHANGELOG.md share:
 *
 *   # [8.1.9-6] - 2026-12-15
 *
 *   - <commit subject>
 *
 *   **Full Changelog**: https://github.com/<repo>/compare/v8.1.9-5...v8.1.9-6
 *
 *   node scripts/release-notes.js notes <tag> <owner/repo>       prints the entry
 *   node scripts/release-notes.js changelog <CHANGELOG.md> <entry file>   adds it at the top
 */

const fs = require('fs');
const { execFileSync } = require('child_process');

// Merges, bot commits ([skip ci]) and GitHub web-editor commits ("Update README.md").
function isNoteworthy(subject) {
  return !/\[skip ci\]/i.test(subject) && !/^Update [\w.-]+\.md$/.test(subject);
}

function releaseNotes({ version, date, subjects, compareUrl }) {
  const changes = [...new Set(subjects)].filter(isNoteworthy);
  const bullets = changes.length > 0 ? changes.map((s) => `- ${s}`) : ['- No notable changes'];
  return [`# [${version}] - ${date}`, '', ...bullets, '', `**Full Changelog**: ${compareUrl}`, ''].join('\n');
}

// Inserts the entry below the file's title block; a re-run for the same version changes nothing.
function addToChangelog(content, entry) {
  const heading = entry.slice(0, entry.indexOf(' - '));
  if (content.split('\n').some((line) => line.startsWith(`${heading} - `))) return content;
  const bodyStart = content.indexOf('\n\n');
  if (bodyStart === -1) return `${content.trimEnd()}\n\n${entry}`;
  return `${content.slice(0, bodyStart + 2)}${entry}\n${content.slice(bodyStart + 2)}`;
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf-8' }).trim();
}

function notesForTag(tag, repo) {
  const previous = git('describe', '--tags', '--abbrev=0', '--match', 'v*', `${tag}^`);
  const log = git('log', '--no-merges', '--format=%s', `${previous}..${tag}`);
  return releaseNotes({
    version: tag.replace(/^v/, ''),
    date: new Date().toISOString().slice(0, 10),
    subjects: log ? log.split('\n') : [],
    compareUrl: `https://github.com/${repo}/compare/${previous}...${tag}`,
  });
}

if (require.main === module) {
  const [command, a, b] = process.argv.slice(2);
  try {
    if (command === 'notes' && a && b) {
      process.stdout.write(notesForTag(a, b));
    } else if (command === 'changelog' && a && b) {
      fs.writeFileSync(a, addToChangelog(fs.readFileSync(a, 'utf-8'), fs.readFileSync(b, 'utf-8')));
    } else {
      throw new Error('usage: release-notes.js notes <tag> <owner/repo> | changelog <file> <entry file>');
    }
  } catch (err) {
    process.stderr.write(`release-notes: ${err.message}\n`);
    process.exit(1);
  }
}

module.exports = { releaseNotes, addToChangelog };
