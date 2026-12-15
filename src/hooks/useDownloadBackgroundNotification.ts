import * as Notifications from 'expo-notifications';
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';

import {
  hasNotificationPermission,
  requestNotificationPermissionOnce,
} from '../services/notificationPermissionService';
import { musicCacheStore } from '../store/musicCacheStore';

const CHANNEL_ID = 'downloads';

if (Platform.OS === 'android') {
  Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: 'Downloads',
    importance: Notifications.AndroidImportance.LOW,
    sound: null,
  });
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: false,
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

function hasActiveDownloads(): boolean {
  return musicCacheStore.getState().downloadQueue
    .some((q) => q.status === 'queued' || q.status === 'downloading');
}

export function useDownloadBackgroundNotification() {
  const { t } = useTranslation();
  const notificationId = useRef<string | null>(null);

  useEffect(() => {
    // Ask while the app is visible, when downloads start or are found on return.
    if (hasActiveDownloads()) requestNotificationPermissionOnce();
    const unsubscribe = musicCacheStore.subscribe(() => {
      if (hasActiveDownloads()) requestNotificationPermissionOnce();
    });

    const sub = AppState.addEventListener('change', async (next) => {
      const hasActive = hasActiveDownloads();
      if (next === 'active' && hasActive) requestNotificationPermissionOnce();

      // On Android the native download keep-alive shows its own notification.
      if (next === 'background' && hasActive && Platform.OS !== 'android') {
        if (!(await hasNotificationPermission())) return;

        notificationId.current = await Notifications.scheduleNotificationAsync({
          content: {
            title: t('downloadsInProgress'),
            body: t('downloadsInProgressBody'),
          },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 1 },
        });
      } else if (next === 'active' && notificationId.current) {
        await Notifications.dismissNotificationAsync(notificationId.current);
        notificationId.current = null;
      }
    });

    return () => {
      unsubscribe();
      sub.remove();
    };
  }, [t]);
}
