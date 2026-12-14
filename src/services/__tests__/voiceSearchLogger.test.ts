import { File, Paths } from 'expo-file-system';

import {
  VOICE_SEARCH_DIAG_FLAG_FILE,
  VOICE_SEARCH_DIAG_LOG_FILE,
  VOICE_SEARCH_DIAG_OLD_LOG_FILE,
  logVoiceSearch,
} from '../voiceSearchLogger';

const MAX_LOG_BYTES = 256 * 1024;

const file = (name: string) => new File(Paths.document, name);

/** The logger chains its writes on a private promise; let that chain drain. */
const drain = () => new Promise((r) => setTimeout(r, 0));

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

beforeEach(() => {
  for (const name of [VOICE_SEARCH_DIAG_FLAG_FILE, VOICE_SEARCH_DIAG_LOG_FILE, VOICE_SEARCH_DIAG_OLD_LOG_FILE]) {
    if (file(name).exists) file(name).delete();
  }
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});

afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  jest.restoreAllMocks();
});

describe('logVoiceSearch', () => {
  it('writes nothing when the flag file is absent', async () => {
    logVoiceSearch('ignored');
    await drain();

    expect(file(VOICE_SEARCH_DIAG_LOG_FILE).exists).toBe(false);
  });

  it('appends each line to the active log once enabled', async () => {
    file(VOICE_SEARCH_DIAG_FLAG_FILE).writeSync('');

    logVoiceSearch('first');
    logVoiceSearch('second');
    await drain();

    const text = await file(VOICE_SEARCH_DIAG_LOG_FILE).text();
    expect(text).toMatch(/\] first\n.*\] second\n$/s);
  });

  it('rotates a full log to the old log and starts the active log with the new line', async () => {
    file(VOICE_SEARCH_DIAG_FLAG_FILE).writeSync('');
    const full = 'x'.repeat(MAX_LOG_BYTES);
    file(VOICE_SEARCH_DIAG_LOG_FILE).writeSync(full);
    file(VOICE_SEARCH_DIAG_OLD_LOG_FILE).writeSync('older rotation');

    logVoiceSearch('after rotation');
    await drain();

    expect(await file(VOICE_SEARCH_DIAG_OLD_LOG_FILE).text()).toBe(full);
    expect(await file(VOICE_SEARCH_DIAG_LOG_FILE).text()).toMatch(/^\[[^\]]+\] after rotation\n$/);
  });

  it('swallows a rejected write and keeps logging afterwards', async () => {
    file(VOICE_SEARCH_DIAG_FLAG_FILE).writeSync('');
    jest.spyOn(File.prototype, 'write').mockRejectedValueOnce(new Error('disk full'));

    logVoiceSearch('lost');
    logVoiceSearch('kept');
    await drain();
    await drain();

    expect(unhandled).toEqual([]);
    expect(await file(VOICE_SEARCH_DIAG_LOG_FILE).text()).toContain('kept');
  });
});
