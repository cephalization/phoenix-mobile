import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { checkCostAlerts } from './cost-alert-check';

const CostAlertTask = 'evaluator-cost-alerts';

/** The shortest interval the system accepts; it decides when a run really happens. */
const MinimumIntervalMinutes = 15;

// Defined at module scope and imported by the root layout, so the task exists
// when the system launches the app in the background.
TaskManager.defineTask(CostAlertTask, async () => {
  try {
    await checkCostAlerts();

    return BackgroundTask.BackgroundTaskResult.Success;
  } catch {
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

/**
 * Keeps the background check registered only while there is an alert to
 * check. Background tasks are unavailable on simulators and when the user has
 * restricted background activity; the app still checks whenever it is open.
 */
export async function syncCostAlertTask(hasAlerts: boolean): Promise<void> {
  try {
    const registered = await TaskManager.isTaskRegisteredAsync(CostAlertTask);

    if (hasAlerts && !registered) {
      await BackgroundTask.registerTaskAsync(CostAlertTask, {
        minimumInterval: MinimumIntervalMinutes,
      });
    } else if (!hasAlerts && registered) {
      await BackgroundTask.unregisterTaskAsync(CostAlertTask);
    }
  } catch {
    // Not available here (a simulator, or background activity restricted).
  }
}
