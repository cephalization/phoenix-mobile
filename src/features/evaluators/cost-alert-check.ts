import { useCostAlertStore } from '@/store/evaluator-cost-alerts';
import { useInstanceStore } from '@/store/instances';

import { fetchEvaluatorCosts } from './api';
import { notificationsAllowed, presentCostAlert } from './cost-alert-notifications';
import { costAlertKey, isCostAlertDue, periodStart } from './cost-alerts';

let running: Promise<number> | null = null;

/**
 * Reads every alert's cost for its current period and notifies for the ones
 * newly over their limit; returns how many it raised. Runs from the app while
 * it is open and from the background task, so it waits for both stores to
 * load and never overlaps itself. A server that cannot be reached is skipped
 * and tried again on the next run.
 */
export function checkCostAlerts(now: number = Date.now()): Promise<number> {
  running ??= runCheck(now).finally(() => {
    running = null;
  });

  return running;
}

async function runCheck(now: number): Promise<number> {
  await Promise.all([hydrated(useCostAlertStore), hydrated(useInstanceStore)]);

  const alerts = Object.values(useCostAlertStore.getState().alerts);

  // Nothing to show them with: leave every alert unnotified for when it is allowed.
  if (alerts.length === 0 || !(await notificationsAllowed())) return 0;

  const { instances } = useInstanceStore.getState();
  let raised = 0;

  for (const instance of instances) {
    const mine = alerts.filter((alert) => alert.instanceId === instance.id);

    if (mine.length === 0) continue;

    let costs: (number | null)[];

    try {
      costs = await fetchEvaluatorCosts(
        instance,
        mine.map((alert) => ({
          evaluatorId: alert.evaluatorId,
          since: periodStart(alert.period, now),
        })),
        now,
      );
    } catch {
      continue;
    }

    for (const [index, alert] of mine.entries()) {
      const cost = costs[index] ?? null;

      if (cost === null || !isCostAlertDue(alert, cost, now)) continue;

      await presentCostAlert(alert, cost, instance.name);
      useCostAlertStore
        .getState()
        .markNotified(
          costAlertKey(alert.instanceId, alert.evaluatorId),
          periodStart(alert.period, now),
        );
      raised += 1;
    }
  }

  return raised;
}

type PersistedStore = {
  persist: { hasHydrated: () => boolean; onFinishHydration: (listener: () => void) => () => void };
};

function hydrated(store: PersistedStore): Promise<void> {
  if (store.persist.hasHydrated()) return Promise.resolve();

  return new Promise((resolve) => {
    const off = store.persist.onFinishHydration(() => {
      off();
      resolve();
    });
  });
}
