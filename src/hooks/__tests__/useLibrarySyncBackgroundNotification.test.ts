import { renderHook } from '@testing-library/react-native';

const mockScheduleNotification = jest.fn(() => Promise.resolve('notif-1'));
const mockDismissNotification = jest.fn(() => Promise.resolve());
const mockRequestPermissions = jest.fn(() => Promise.resolve({ granted: true }));
const mockGetPermissions = jest.fn(() => Promise.resolve({ granted: true }));
const mockSetNotificationChannelAsync = jest.fn(() => Promise.resolve());

jest.mock('expo-notifications', () => ({
  __esModule: true,
  setNotificationChannelAsync: (...a: unknown[]) => (mockSetNotificationChannelAsync as any)(...a),
  scheduleNotificationAsync: (...a: unknown[]) => (mockScheduleNotification as any)(...a),
  dismissNotificationAsync: (...a: unknown[]) => (mockDismissNotification as any)(...a),
  requestPermissionsAsync: (...a: unknown[]) => (mockRequestPermissions as any)(...a),
  getPermissionsAsync: (...a: unknown[]) => (mockGetPermissions as any)(...a),
  AndroidImportance: { LOW: 2 },
  SchedulableTriggerInputTypes: { TIME_INTERVAL: 'timeInterval' },
}));

let appStateListener: ((state: string) => void) | null = null;
const mockAppState = { current: 'active' };
const mockAppStateAdd = jest.fn((_event: string, cb: (state: string) => void) => {
  appStateListener = cb;
  return { remove: () => { appStateListener = null; } };
});

jest.mock('react-native', () => ({
  // expo-modules-core looks optional native modules up here when expo-file-system loads.
  TurboModuleRegistry: { get: () => null },
  AppState: {
    get currentState() { return mockAppState.current; },
    addEventListener: (...a: any[]) => (mockAppStateAdd as any)(...a),
  },
  Platform: { OS: 'android' },
}));

jest.mock('../../store/persistence/kvStorage', () => require('../../store/persistence/__mocks__/kvStorage'));

import { resetNotificationPermissionRequestForTests } from '../../services/notificationPermissionService';
import { syncStatusStore } from '../../store/syncStatusStore';
import { useLibrarySyncBackgroundNotification } from '../useLibrarySyncBackgroundNotification';

beforeEach(() => {
  jest.clearAllMocks();
  appStateListener = null;
  mockAppState.current = 'active';
  resetNotificationPermissionRequestForTests();
  syncStatusStore.setState({ detailSyncPhase: 'idle', librarySyncPhase: 'idle' });
});

describe('useLibrarySyncBackgroundNotification', () => {
  it('posts a notification when backgrounded during an active sync', async () => {
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'basic' });
    renderHook(() => useLibrarySyncBackgroundNotification());
    mockRequestPermissions.mockClear();
    await appStateListener!('background');
    expect(mockGetPermissions).toHaveBeenCalled();
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    expect(mockScheduleNotification).toHaveBeenCalled();
  });

  it('does nothing when backgrounded while idle', async () => {
    renderHook(() => useLibrarySyncBackgroundNotification());
    await appStateListener!('background');
    expect(mockScheduleNotification).not.toHaveBeenCalled();
  });

  it('dismisses the notification when returning to active', async () => {
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'basic' });
    renderHook(() => useLibrarySyncBackgroundNotification());
    await appStateListener!('background');
    await appStateListener!('active');
    expect(mockDismissNotification).toHaveBeenCalledWith('notif-1');
  });

  it('skips scheduling when permissions are denied', async () => {
    mockGetPermissions.mockResolvedValueOnce({ granted: false });
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'basic' });
    renderHook(() => useLibrarySyncBackgroundNotification());
    await appStateListener!('background');
    expect(mockScheduleNotification).not.toHaveBeenCalled();
  });

  it('tears down the AppState listener on unmount', () => {
    const { unmount } = renderHook(() => useLibrarySyncBackgroundNotification());
    expect(appStateListener).not.toBeNull();
    unmount();
    expect(appStateListener).toBeNull();
  });

  it('asks for permission while visible when a basic walk starts', () => {
    renderHook(() => useLibrarySyncBackgroundNotification());
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    syncStatusStore.setState({ librarySyncPhase: 'fetching', albumSyncStrategy: 'basic' });
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('asks at most once per process', () => {
    renderHook(() => useLibrarySyncBackgroundNotification());
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'basic' });
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'basic', librarySyncPhase: 'fetching' });
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('does not ask when the walk starts while the app is in the background', async () => {
    mockAppState.current = 'background';
    renderHook(() => useLibrarySyncBackgroundNotification());
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'basic' });
    await appStateListener!('background');
    expect(mockRequestPermissions).not.toHaveBeenCalled();
  });

  it('asks on return to the foreground when a walk is running', async () => {
    mockAppState.current = 'background';
    renderHook(() => useLibrarySyncBackgroundNotification());
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'basic' });
    mockAppState.current = 'active';
    await appStateListener!('active');
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('does not ask for the fast paged sync', () => {
    renderHook(() => useLibrarySyncBackgroundNotification());
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'search3' });
    expect(mockRequestPermissions).not.toHaveBeenCalled();
  });

  it('stops watching the sync on unmount', () => {
    const { unmount } = renderHook(() => useLibrarySyncBackgroundNotification());
    unmount();
    syncStatusStore.setState({ detailSyncPhase: 'syncing', songSyncStrategy: 'basic' });
    expect(mockRequestPermissions).not.toHaveBeenCalled();
  });
});
