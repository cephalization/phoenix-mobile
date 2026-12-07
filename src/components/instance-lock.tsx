import { router, useRootNavigationState } from 'expo-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState, Modal, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState } from '@/components/ui/empty-state';
import { ListRow, RowInset, RowSeparator } from '@/components/ui/list-row';
import { SectionHeader } from '@/components/ui/section-header';
import { useAppColors } from '@/constants/theme';
import { useUnlockMethodName, verifyDeviceOwner } from '@/features/lock/authenticate';
import { lockedInstanceInView } from '@/features/lock/model';
import { useInstanceLockStore } from '@/features/lock/store';
import { usePxiPaneStore } from '@/features/pxi/pane-store';
import { haptics } from '@/lib/haptics';
import { isJsonObject, isJsonString } from '@/lib/json';
import { useActiveInstance, useInstanceStore } from '@/store/instances';
import type { PhoenixInstance } from '@/types/instance';

/**
 * Covers the app while an instance that requires unlocking is on screen and
 * locked. It is a native modal rather than a view over the navigator because
 * form sheets and the PXI inspector are presented above the React root; a
 * modal is presented above those too. Everything locks again when the app
 * goes to the background.
 */
export function InstanceLockGate() {
  const instances = useInstanceStore((state) => state.instances);
  const active = useActiveInstance();
  const navigation = useRootNavigationState();
  const pxiInstanceId = usePxiPaneStore((state) => state.instanceId);
  const unlocked = useInstanceLockStore((state) => state.unlocked);
  const lockAll = useInstanceLockStore((state) => state.lockAll);
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'background') lockAll();
      setAppActive(next === 'active');
    });

    return () => subscription.remove();
  }, [lockAll]);

  // A notification or link can open a route of an instance that is not the
  // active one, so every mounted route counts, not only the root's instance.
  const routeIds = (navigation?.routes ?? []).map((route) =>
    isJsonObject(route.params) && isJsonString(route.params.id) ? route.params.id : null,
  );

  const locked = lockedInstanceInView({
    instances,
    unlocked,
    visibleIds: [active?.id, pxiInstanceId, ...routeIds],
  });

  return (
    <Modal
      animationType="none"
      onRequestClose={() => undefined}
      presentationStyle="fullScreen"
      statusBarTranslucent
      visible={locked !== undefined}
    >
      {locked ? <LockScreen appActive={appActive} instance={locked} key={locked.id} /> : null}
    </Modal>
  );
}

function LockScreen({ appActive, instance }: { appActive: boolean; instance: PhoenixInstance }) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const method = useUnlockMethodName();
  const instances = useInstanceStore((state) => state.instances);
  const setActiveInstanceId = useInstanceStore((state) => state.setActiveInstanceId);
  const unlock = useInstanceLockStore((state) => state.unlock);
  const closePxi = usePxiPaneStore((state) => state.close);
  const [failure, setFailure] = useState<string | null>(null);
  // One system prompt per visit to the foreground; after a cancel the button asks again.
  const prompted = useRef(false);
  const verifying = useRef(false);
  const others = instances.filter((item) => item.id !== instance.id);

  const verify = async () => {
    if (verifying.current) return;
    verifying.current = true;
    prompted.current = true;
    setFailure(null);

    try {
      const result = await verifyDeviceOwner(`Unlock ${instance.name}`);

      if (result.unlocked) {
        haptics.success();
        unlock(instance.id);
      } else {
        setFailure(result.message);
      }
    } catch {
      setFailure('Unlocking didn’t finish. Try again.');
    } finally {
      verifying.current = false;
    }
  };

  const followForeground = useEffectEvent((active: boolean) => {
    if (active) {
      if (!prompted.current) void verify();
    } else if (!verifying.current) {
      // Android shows the screen-lock fallback in another activity; a prompt
      // still in flight must not be asked again when the app returns from it.
      prompted.current = false;
    }
  });

  useEffect(() => {
    followForeground(appActive);
  }, [appActive]);

  const switchTo = (other: PhoenixInstance) => {
    haptics.selection();
    // Leave the locked instance's pages before showing another instance.
    closePxi();
    router.dismissTo('/');
    setActiveInstanceId(other.id);
  };

  return (
    <ScrollView
      alwaysBounceVertical={false}
      contentContainerStyle={[
        styles.content,
        {
          paddingBottom: 24 + insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          paddingTop: insets.top,
        },
      ]}
      style={[styles.screen, { backgroundColor: colors.background }]}
    >
      <EmptyState
        action={{ label: `Unlock with ${method}`, onPress: () => void verify() }}
        message={failure ?? 'This instance is locked on this device.'}
        symbol={{ android: 'lock', ios: 'lock.fill' }}
        title={instance.name}
      />
      {others.length > 0 ? (
        <View>
          <SectionHeader label="Other instances" />
          {others.map((other, index) => (
            <View key={other.id}>
              {index > 0 ? <RowSeparator inset={RowInset} /> : null}
              <ListRow
                accessibilityHint="Shows this instance instead"
                onPress={() => switchTo(other)}
                subtitle={other.baseUrl}
                subtitleMono
                title={other.name}
                variant="flat"
              />
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1 },
});
