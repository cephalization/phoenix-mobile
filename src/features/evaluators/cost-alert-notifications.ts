import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { type CostAlert, costAlertNotification } from './cost-alerts';

const ChannelId = 'evaluator-cost';

// Local notifications only: an alert raised while the app is open still shows.
Notifications.setNotificationHandler({
  handleNotification: () =>
    Promise.resolve({
      shouldPlaySound: false,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
});

/** Android shows its permission prompt only once a channel exists. */
async function ensureChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;

  await Notifications.setNotificationChannelAsync(ChannelId, {
    name: 'Evaluator cost alerts',
    importance: Notifications.AndroidImportance.DEFAULT,
  });
}

function isAllowed(settings: Notifications.NotificationPermissionsStatus): boolean {
  return (
    settings.granted || settings.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
  );
}

export async function notificationsAllowed(): Promise<boolean> {
  return isAllowed(await Notifications.getPermissionsAsync());
}

/** Asks once; iOS does not show its prompt again after an answer. */
export async function requestNotifications(): Promise<boolean> {
  await ensureChannel();

  const current = await Notifications.getPermissionsAsync();

  if (isAllowed(current) || !current.canAskAgain) return isAllowed(current);

  return isAllowed(
    await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: false, allowSound: false },
    }),
  );
}

export async function presentCostAlert(
  alert: CostAlert,
  cost: number,
  instanceName: string,
): Promise<void> {
  const { body, title, url } = costAlertNotification(alert, cost, instanceName);

  await ensureChannel();
  await Notifications.scheduleNotificationAsync({
    content: { body, data: { url }, title },
    trigger: Platform.OS === 'android' ? { channelId: ChannelId } : null,
  });
}
