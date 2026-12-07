import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { checkCostAlerts } from '@/features/evaluators/cost-alert-check';
import { syncCostAlertTask } from '@/features/evaluators/cost-alert-task';
import { isCostAlertUrl } from '@/features/evaluators/cost-alerts';
import { isJsonString } from '@/lib/json';
import { useCostAlertStore } from '@/store/evaluator-cost-alerts';

/** While the app is open, how often evaluator costs are compared with their limits. */
const CheckIntervalMs = 15 * 60_000;

/**
 * Runs evaluator cost alerts: checks when the app becomes active and every
 * 15 minutes while it stays open, keeps the background task registered while
 * any alert exists, and opens the evaluator when its notification is tapped.
 * Mount once, at the root.
 */
export function CostAlertMonitor() {
  const hydrated = useCostAlertStore((state) => state.hasHydrated);
  const hasAlerts = useCostAlertStore((state) => Object.keys(state.alerts).length > 0);

  useEffect(() => {
    if (hydrated) void syncCostAlertTask(hasAlerts);
  }, [hasAlerts, hydrated]);

  useEffect(() => {
    if (!hydrated || !hasAlerts) return undefined;

    const check = () => {
      if (AppState.currentState === 'active') void checkCostAlerts().catch(() => 0);
    };

    check();

    const interval = setInterval(check, CheckIntervalMs);
    const appState = AppState.addEventListener('change', check);

    return () => {
      clearInterval(interval);
      appState.remove();
    };
  }, [hasAlerts, hydrated]);

  useEffect(() => {
    const open = (response: Notifications.NotificationResponse | null) => {
      const url = response?.notification.request.content.data?.url;

      if (!isJsonString(url) || !isCostAlertUrl(url)) return;
      // `isCostAlertUrl` admits only the evaluator route this feature builds.
      router.push(url);
      void Notifications.clearLastNotificationResponseAsync();
    };

    // The tap that launched the app arrives before any listener exists.
    void Notifications.getLastNotificationResponseAsync().then(open);

    const subscription = Notifications.addNotificationResponseReceivedListener(open);

    return () => subscription.remove();
  }, []);

  return null;
}
