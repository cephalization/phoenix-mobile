import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { type CostAlert, costAlertKey } from '@/features/evaluators/cost-alerts';

type CostAlertState = {
  /** By `costAlertKey`: one alert per evaluator on an instance. */
  alerts: Record<string, CostAlert>;
  hasHydrated: boolean;
  setAlert: (alert: Omit<CostAlert, 'notifiedPeriodStart'>) => void;
  removeAlert: (instanceId: string, evaluatorId: string) => void;
  markNotified: (key: string, periodStart: number) => void;
  clearInstanceAlerts: (instanceIds: readonly string[]) => void;
  clearAllAlerts: () => void;
  setHasHydrated: (hasHydrated: boolean) => void;
};

/**
 * Evaluator cost alerts: local preferences, never sent to Phoenix. A changed
 * limit or period starts over, so the new rule can notify in the current
 * period even if the old one already had.
 */
export const useCostAlertStore = create<CostAlertState>()(
  persist(
    (set) => ({
      alerts: {},
      hasHydrated: false,
      setAlert: (alert) =>
        set((state) => ({
          alerts: {
            ...state.alerts,
            [costAlertKey(alert.instanceId, alert.evaluatorId)]: {
              ...alert,
              notifiedPeriodStart: null,
            },
          },
        })),
      removeAlert: (instanceId, evaluatorId) =>
        set((state) => {
          const { [costAlertKey(instanceId, evaluatorId)]: _removed, ...alerts } = state.alerts;

          return { alerts };
        }),
      markNotified: (key, periodStart) =>
        set((state) => {
          const alert = state.alerts[key];

          return alert
            ? { alerts: { ...state.alerts, [key]: { ...alert, notifiedPeriodStart: periodStart } } }
            : state;
        }),
      clearInstanceAlerts: (instanceIds) =>
        set((state) => ({
          alerts: Object.fromEntries(
            Object.entries(state.alerts).filter(
              ([, alert]) => !instanceIds.includes(alert.instanceId),
            ),
          ),
        })),
      clearAllAlerts: () => set({ alerts: {} }),
      setHasHydrated: (hasHydrated) => set({ hasHydrated }),
    }),
    {
      name: 'phoenix-evaluator-cost-alerts',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ alerts: state.alerts }),
      onRehydrateStorage: (initialState) => (restoredState) => {
        (restoredState ?? initialState).setHasHydrated(true);
      },
    },
  ),
);
