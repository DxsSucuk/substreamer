import { File, Paths } from 'expo-file-system';

import { appendReidLog } from '../reidMigrationLog';

let mockServerInfo: { serverType: string | null; serverVersion: string | null } = {
  serverType: 'navidrome',
  serverVersion: '0.58.0',
};
let mockProbed: string | null = null;
let mockAnswered = true;
jest.mock('../reidMarker', () => ({
  currentServerInfo: () => mockServerInfo,
  hasServerAnswered: () => mockAnswered,
  probedServerVersion: () => mockProbed,
  reidVerdict: () => 'run',
}));

const logFile = () => new File(Paths.document, 'migration-log.txt');

beforeEach(() => {
  if (logFile().exists) logFile().delete();
  mockServerInfo = { serverType: 'navidrome', serverVersion: '0.58.0' };
  mockProbed = null;
  mockAnswered = true;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('appendReidLog', () => {
  it('has the section on disk, after the existing log, when it returns', () => {
    const write = jest.spyOn(File.prototype, 'write');
    const writeSync = jest.spyOn(File.prototype, 'writeSync');
    logFile().writeSync('numbered chain\n');
    writeSync.mockClear();

    appendReidLog('complete', ['ids changed: 3']);

    expect(write).not.toHaveBeenCalled();
    expect(writeSync).toHaveBeenCalledTimes(1);
    const text = logFile().textSync();
    expect(text.startsWith('numbered chain\n')).toBe(true);
    expect(text).toContain('--- Navidrome re-key: complete ---');
    expect(text).toContain('  verdict          : run');
    expect(text).toContain('  version (probed) : (no answer this launch)');
    expect(text).toContain('  ids changed: 3');
  });

  it('prints placeholders for server facts it does not have', () => {
    mockServerInfo = { serverType: null, serverVersion: null };
    mockAnswered = false;

    appendReidLog('deferred');

    const text = logFile().textSync();
    expect(text).toContain('  server type      : (unknown)');
    expect(text).toContain('  version (stored) : (none)');
    expect(text).toContain('  server answered  : no');
  });

  it('prints the probed version when the server answered', () => {
    mockProbed = '0.59.0';

    appendReidLog('complete');

    expect(logFile().textSync()).toContain('  version (probed) : 0.59.0');
  });

  it('records the verdict it is given', () => {
    appendReidLog('FAILED', [], 'skip');

    expect(logFile().textSync()).toContain('  verdict          : skip');
  });

  it('swallows a failed write', () => {
    jest.spyOn(File.prototype, 'writeSync').mockImplementation(() => {
      throw new Error('disk full');
    });

    expect(() => appendReidLog('deferred')).not.toThrow();
  });
});
