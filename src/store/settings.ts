import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import type { ProjectSort } from '@/features/metrics/project-sort';

export type Appearance = 'system' | 'light' | 'dark';

export type TraceRangePreset = 'hour' | 'day' | 'week' | 'month';

type SettingsState = {
  appearance: Appearance;
  traceRangePreset: TraceRangePreset;
  /** How the projects list is ordered. */
  projectSort: ProjectSort;
  traceStreaming: boolean;
  /** Save Phoenix pages as they load so they can be read offline. */
  offlineCacheEnabled: boolean;
  /** Project IDs per instance, most recently opened first. */
  recentProjects: Record<string, string[]>;
  noteProjectOpened: (instanceId: string, projectId: string) => void;
  setAppearance: (appearance: Appearance) => void;
  setOfflineCacheEnabled: (offlineCacheEnabled: boolean) => void;
  setTraceRangePreset: (traceRangePreset: TraceRangePreset) => void;
  setProjectSort: (projectSort: ProjectSort) => void;
  setTraceStreaming: (traceStreaming: boolean) => void;
};

const RecentProjectLimit = 4;

const storage = createJSONStorage(() => AsyncStorage);

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      appearance: 'system',
      traceRangePreset: 'day',
      projectSort: 'attention',
      traceStreaming: false,
      offlineCacheEnabled: true,
      recentProjects: {},
      noteProjectOpened: (instanceId, projectId) =>
        set((state) => {
          const current = state.recentProjects[instanceId] ?? [];

          if (current[0] === projectId) return state;

          return {
            recentProjects: {
              ...state.recentProjects,
              [instanceId]: [projectId, ...current.filter((id) => id !== projectId)].slice(
                0,
                RecentProjectLimit,
              ),
            },
          };
        }),
      setAppearance: (appearance) => set({ appearance }),
      setOfflineCacheEnabled: (offlineCacheEnabled) => set({ offlineCacheEnabled }),
      setTraceRangePreset: (traceRangePreset) => set({ traceRangePreset }),
      setProjectSort: (projectSort) => set({ projectSort }),
      setTraceStreaming: (traceStreaming) => set({ traceStreaming }),
    }),
    { name: 'phoenix-settings', storage },
  ),
);
