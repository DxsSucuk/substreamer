import * as Notifications from 'expo-notifications';
import { AppState } from 'react-native';

let requested = false;

/**
 * Ask for notification permission at most once per process, and only while the app is
 * visible: a prompt raised as the app goes to the background cannot be answered.
 */
export function requestNotificationPermissionOnce(): void {
  if (requested || AppState.currentState !== 'active') return;
  requested = true;
  // A failed request leaves the permission as it was; the background check handles that.
  Notifications.requestPermissionsAsync().catch(() => {});
}

/** Whether notifications may be posted, without prompting. */
export async function hasNotificationPermission(): Promise<boolean> {
  try {
    const { granted } = await Notifications.getPermissionsAsync();
    return granted;
  } catch {
    return false;
  }
}

export function resetNotificationPermissionRequestForTests(): void {
  requested = false;
}
