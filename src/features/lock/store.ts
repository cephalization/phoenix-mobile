import { create } from 'zustand';

type InstanceLockState = {
  /** Instances unlocked since the app last left the foreground. Never persisted. */
  unlocked: Record<string, true>;
  unlock: (instanceId: string) => void;
  lockAll: () => void;
};

export const useInstanceLockStore = create<InstanceLockState>()((set) => ({
  unlocked: {},
  unlock: (instanceId) => set((state) => ({ unlocked: { ...state.unlocked, [instanceId]: true } })),
  lockAll: () =>
    set((state) => (Object.keys(state.unlocked).length === 0 ? state : { unlocked: {} })),
}));
