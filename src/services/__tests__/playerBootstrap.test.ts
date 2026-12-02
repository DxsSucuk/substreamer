const mockInstallHeadlessMediaService = jest.fn();
const mockInstallNowPlayingWidgetService = jest.fn();

jest.mock('../headlessMediaService', () => ({
  installHeadlessMediaService: () => mockInstallHeadlessMediaService(),
}));
jest.mock('../nowPlayingWidgetService', () => ({
  installNowPlayingWidgetService: () => mockInstallNowPlayingWidgetService(),
}));
jest.mock('../nowPlayingPlaceholder', () => ({
  ensureNowPlayingPlaceholderUri: () => 'file:///placeholder.png',
}));
jest.mock('../../store/playbackSettingsStore', () => ({ LOOKAHEAD_MAX_CACHE_MB: 512 }));

import { APP_USER_AGENT } from '../../constants/userAgent';

/** Loads a fresh copy of the module, which configures the player as it loads. */
async function loadBootstrap(configureResult: Promise<void> = Promise.resolve()): Promise<jest.Mock> {
  let configure!: jest.Mock;
  jest.isolateModules(() => {
    configure = require('react-native-queue-player').getTrackPlayer().configure;
    configure.mockReturnValueOnce(configureResult);
    require('../playerBootstrap');
  });
  await new Promise((resolve) => setImmediate(resolve));
  return configure;
}

beforeEach(() => {
  mockInstallHeadlessMediaService.mockClear();
  mockInstallNowPlayingWidgetService.mockClear();
});

describe('playerBootstrap', () => {
  it('configures the player with the app User-Agent', async () => {
    const configure = await loadBootstrap();
    expect(configure).toHaveBeenCalledWith(expect.objectContaining({ userAgent: APP_USER_AGENT }));
  });

  it('registers the browse and widget services once the player is configured', async () => {
    await loadBootstrap();
    expect(mockInstallHeadlessMediaService).toHaveBeenCalledTimes(1);
    expect(mockInstallNowPlayingWidgetService).toHaveBeenCalledTimes(1);
  });

  it('logs and skips both services when configure fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await loadBootstrap(Promise.reject(new Error('no native player')));
    expect(mockInstallHeadlessMediaService).not.toHaveBeenCalled();
    expect(mockInstallNowPlayingWidgetService).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[playerBootstrap] configure failed:', 'no native player');
    warn.mockRestore();
  });
});
