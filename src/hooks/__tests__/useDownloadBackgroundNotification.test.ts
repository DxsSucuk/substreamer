import { renderHook } from '@testing-library/react-native';

const mockScheduleNotification = jest.fn(() => Promise.resolve('notif-1'));
const mockDismissNotification = jest.fn(() => Promise.resolve());
const mockRequestPermissions = jest.fn(() => Promise.resolve({ granted: true }));
const mockGetPermissions = jest.fn(() => Promise.resolve({ granted: true }));

jest.mock('expo-notifications', () => ({
  __esModule: true,
  setNotificationChannelAsync: jest.fn(() => Promise.resolve()),
  setNotificationHandler: jest.fn(),
  scheduleNotificationAsync: (...a: unknown[]) => (mockScheduleNotification as any)(...a),
  dismissNotificationAsync: (...a: unknown[]) => (mockDismissNotification as any)(...a),
  requestPermissionsAsync: (...a: unknown[]) => (mockRequestPermissions as any)(...a),
  getPermissionsAsync: (...a: unknown[]) => (mockGetPermissions as any)(...a),
  AndroidImportance: { LOW: 2 },
  SchedulableTriggerInputTypes: { TIME_INTERVAL: 'timeInterval' },
}));

let appStateListener: ((state: string) => Promise<void>) | null = null;
const mockAppState = { current: 'active' };

jest.mock('react-native', () => ({
  TurboModuleRegistry: { get: () => null },
  AppState: {
    get currentState() { return mockAppState.current; },
    addEventListener: (_event: string, cb: (state: string) => Promise<void>) => {
      appStateListener = cb;
      return { remove: () => { appStateListener = null; } };
    },
  },
  Platform: { OS: 'android' },
}));

jest.mock('../../store/musicCacheStore', () => {
  const { create } = require('zustand');
  return { musicCacheStore: create(() => ({ downloadQueue: [] as { status: string }[] })) };
});

import { Platform } from 'react-native';

import { resetNotificationPermissionRequestForTests } from '../../services/notificationPermissionService';
import { musicCacheStore } from '../../store/musicCacheStore';
import { useDownloadBackgroundNotification } from '../useDownloadBackgroundNotification';

const mockPlatform = Platform as { OS: string };

const setQueue = (...statuses: string[]) =>
  musicCacheStore.setState({
    downloadQueue: statuses.map((status) => ({ status })),
  } as unknown as Partial<ReturnType<typeof musicCacheStore.getState>>);

beforeEach(() => {
  jest.clearAllMocks();
  appStateListener = null;
  mockAppState.current = 'active';
  mockPlatform.OS = 'android';
  resetNotificationPermissionRequestForTests();
  setQueue();
});

describe('useDownloadBackgroundNotification', () => {
  it('asks for permission while visible when downloads start', () => {
    renderHook(() => useDownloadBackgroundNotification());
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    setQueue('queued');
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('asks on mount when downloads are already running', () => {
    setQueue('downloading');
    renderHook(() => useDownloadBackgroundNotification());
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('asks at most once per process', () => {
    renderHook(() => useDownloadBackgroundNotification());
    setQueue('queued');
    setQueue('queued', 'downloading');
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('does not ask for finished or failed items', () => {
    renderHook(() => useDownloadBackgroundNotification());
    setQueue('complete', 'error');
    expect(mockRequestPermissions).not.toHaveBeenCalled();
  });

  it('does not ask when downloads start while the app is in the background', () => {
    mockAppState.current = 'background';
    renderHook(() => useDownloadBackgroundNotification());
    setQueue('queued');
    expect(mockRequestPermissions).not.toHaveBeenCalled();
  });

  it('asks on return to the foreground when downloads are running', async () => {
    mockAppState.current = 'background';
    renderHook(() => useDownloadBackgroundNotification());
    setQueue('queued');
    mockAppState.current = 'active';
    await appStateListener!('active');
    expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
  });

  it('only checks permission when going to the background, then posts on iOS', async () => {
    mockPlatform.OS = 'ios';
    mockAppState.current = 'background';
    renderHook(() => useDownloadBackgroundNotification());
    setQueue('downloading');
    await appStateListener!('background');
    expect(mockRequestPermissions).not.toHaveBeenCalled();
    expect(mockGetPermissions).toHaveBeenCalled();
    expect(mockScheduleNotification).toHaveBeenCalledTimes(1);
  });

  it('posts nothing on Android, where the download keep-alive shows its own notification', async () => {
    setQueue('downloading');
    renderHook(() => useDownloadBackgroundNotification());
    await appStateListener!('background');
    expect(mockGetPermissions).not.toHaveBeenCalled();
    expect(mockScheduleNotification).not.toHaveBeenCalled();
  });

  it('posts nothing without permission', async () => {
    mockPlatform.OS = 'ios';
    mockGetPermissions.mockResolvedValueOnce({ granted: false });
    setQueue('downloading');
    renderHook(() => useDownloadBackgroundNotification());
    await appStateListener!('background');
    expect(mockScheduleNotification).not.toHaveBeenCalled();
  });

  it('posts nothing when no download is running', async () => {
    renderHook(() => useDownloadBackgroundNotification());
    await appStateListener!('background');
    expect(mockGetPermissions).not.toHaveBeenCalled();
    expect(mockScheduleNotification).not.toHaveBeenCalled();
  });

  it('dismisses the notification on return to the foreground', async () => {
    mockPlatform.OS = 'ios';
    setQueue('downloading');
    renderHook(() => useDownloadBackgroundNotification());
    await appStateListener!('background');
    setQueue();
    await appStateListener!('active');
    expect(mockDismissNotification).toHaveBeenCalledWith('notif-1');
  });

  it('stops listening on unmount', () => {
    const { unmount } = renderHook(() => useDownloadBackgroundNotification());
    unmount();
    expect(appStateListener).toBeNull();
    setQueue('queued');
    expect(mockRequestPermissions).not.toHaveBeenCalled();
  });
});
