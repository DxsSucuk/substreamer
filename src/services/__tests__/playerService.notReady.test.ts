/**
 * playerService before `initPlayer` has run. Kept apart from playerService.test.ts,
 * whose suite initialises the player up front.
 */
jest.mock('../../store/persistence/kvStorage', () => require('../../store/persistence/__mocks__/kvStorage'));
jest.mock('../scrobbleService', () => ({}));
jest.mock('../playStatsService', () => ({ registerPlayerPlayStatListener: jest.fn() }));
jest.mock('../sslTrustService', () => ({}));
jest.mock('../musicCacheService', () => ({}));
jest.mock('../queuePersistenceService', () => ({}));
jest.mock('../subsonicService', () => ({}));

import * as rnqpMock from 'react-native-queue-player';

import { applyPlayerSettings } from '../playerService';

// The root RNQP mock exposes its player and equalizer singletons.
const rnqp = rnqpMock as unknown as {
  __trackPlayer: Record<string, jest.Mock>;
  __equalizer: Record<string, jest.Mock>;
};
const mockTP = rnqp.__trackPlayer;
const mockEq = rnqp.__equalizer;

describe('applyPlayerSettings before initPlayer', () => {
  it('pushes nothing to the engine; initPlayer applies the settings itself', async () => {
    await applyPlayerSettings();

    expect(mockTP.setRemoteControls).not.toHaveBeenCalled();
    expect(mockTP.setRepeatMode).not.toHaveBeenCalled();
    expect(mockTP.setPlaybackSpeed).not.toHaveBeenCalled();
    expect(mockTP.setReplayGainMode).not.toHaveBeenCalled();
    expect(mockEq.setAllBandGains).not.toHaveBeenCalled();
    expect(mockEq.setEnabled).not.toHaveBeenCalled();
  });
});
