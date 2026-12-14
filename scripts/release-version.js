#!/usr/bin/env node

/**
 * Derives the app versions from a release tag (vMAJ.MIN.PATCH or vMAJ.MIN.PATCH-N) and
 * prints them as KEY=value lines for $GITHUB_ENV:
 *
 *   VERSION_NAME  the tag without "v"                       8.1.9-5
 *   VERSION_CODE  MAJ*10^8 + MIN*10^6 + PATCH*10^4 + N      801090005
 *   IOS_VERSION   MAJ.MIN.(PATCH*1000 + N)                  8.1.9005
 *   IOS_OK        whether N fits the iOS scheme (N <= 999)  true
 *
 * Exits non-zero for any other tag, or when a part overflows the Android version code.
 */

const TAG_PATTERN = /^v(\d+)\.(\d+)\.(\d+)(?:-(\d+))?$/;
// Google Play's documented maximum versionCode.
const MAX_VERSION_CODE = 2100000000;

function releaseVersion(tag) {
  const match = TAG_PATTERN.exec(tag ?? '');
  if (!match) throw new Error(`not a release tag: ${tag}`);
  const [major, minor, patch, build = 0] = match.slice(1).map((part) => Number(part ?? 0));
  if (minor > 99 || patch > 99) throw new Error(`minor and patch must be 99 or less: ${tag}`);
  if (build > 9999) throw new Error(`build number must be 9999 or less: ${tag}`);
  const versionCode = major * 1e8 + minor * 1e6 + patch * 1e4 + build;
  if (versionCode > MAX_VERSION_CODE) throw new Error(`version code too large: ${versionCode}`);
  return {
    versionName: tag.slice(1),
    versionCode,
    iosVersion: `${major}.${minor}.${patch * 1000 + build}`,
    iosOk: build <= 999,
  };
}

if (require.main === module) {
  try {
    const v = releaseVersion(process.argv[2]);
    process.stdout.write(
      `VERSION_NAME=${v.versionName}\nVERSION_CODE=${v.versionCode}\n`
      + `IOS_VERSION=${v.iosVersion}\nIOS_OK=${v.iosOk}\n`,
    );
  } catch (err) {
    process.stderr.write(`release-version: ${err.message}\n`);
    process.exit(1);
  }
}

module.exports = { releaseVersion };
