const mockRequestPermissions = jest.fn();
const mockGetPermissions = jest.fn();

jest.mock('expo-notifications', () => ({
  __esModule: true,
  requestPermissionsAsync: (...a: unknown[]) => mockRequestPermissions(...a),
  getPermissionsAsync: (...a: unknown[]) => mockGetPermissions(...a),
}));

const mockAppState = { current: 'active' };
jest.mock('react-native', () => ({
  AppState: { get currentState() { return mockAppState.current; } },
}));

import {
  hasNotificationPermission,
  requestNotificationPermissionOnce,
  resetNotificationPermissionRequestForTests,
} from '../notificationPermissionService';

beforeEach(() => {
  jest.clearAllMocks();
  mockAppState.current = 'active';
  mockRequestPermissions.mockResolvedValue({ granted: true });
  resetNotificationPermissionRequestForTests();
});

describe('requestNotificationPermissionOnce', () => {
  it('asks once while the app is visible', () => {
    requestNotificationPermissionOnce();
    requestNotificationPermissionOnce();
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('does not ask, or use up its one request, while the app is not visible', () => {
    mockAppState.current = 'background';
    requestNotificationPermissionOnce();
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    mockAppState.current = 'active';
    requestNotificationPermissionOnce();
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('swallows a failed request', async () => {
    mockRequestPermissions.mockRejectedValueOnce(new Error('no activity'));
    expect(() => requestNotificationPermissionOnce()).not.toThrow();
    await Promise.resolve();
  });
});

describe('hasNotificationPermission', () => {
  it('reports the current permission without prompting', async () => {
    mockGetPermissions.mockResolvedValueOnce({ granted: true });
    await expect(hasNotificationPermission()).resolves.toBe(true);
    mockGetPermissions.mockResolvedValueOnce({ granted: false });
    await expect(hasNotificationPermission()).resolves.toBe(false);
    expect(mockRequestPermissions).not.toHaveBeenCalled();
  });

  it('reports false when the check fails', async () => {
    mockGetPermissions.mockRejectedValueOnce(new Error('boom'));
    await expect(hasNotificationPermission()).resolves.toBe(false);
  });
});
