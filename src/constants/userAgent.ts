import pkg from '../../package.json';

/**
 * User-Agent sent on every request to the user's Subsonic server. Without one,
 * Android's HTTP stack identifies itself as a bare `okhttp/x.y.z`, which
 * reverse proxies commonly reject.
 */
export const APP_USER_AGENT = `Substreamer/${pkg.version.split('.')[0]} (+https://github.com/ghenry22/substreamer)`;
