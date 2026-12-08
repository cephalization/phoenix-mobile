import { MenuView, type MenuComponentRef } from '@expo/ui/community/menu';
import { SymbolView } from 'expo-symbols';
import type { NativeStackNavigationOptions } from 'expo-router/native-stack';
import { useRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAppColors } from '@/constants/theme';
import { haptics } from '@/lib/haptics';

export type HeaderMenuAction = {
  id: string;
  title: string;
  onPress: () => void;
  /** Marks the current choice of a single-choice menu with a checkmark. */
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
};

/**
 * Android's stand-in for a native bar menu: a Material icon button in the top
 * app bar that opens a dropdown menu. iOS puts the same actions in a
 * `UIBarButtonItem` menu (`barMenu`) and never renders this.
 *
 * The dropdown is opened imperatively from a zero-size anchor under the
 * button, as `NativeContextMenu` does: hosting React Native content inside
 * the menu's Compose trigger lays it out from an unbounded root.
 */
export function HeaderMenuButton({
  accessibilityLabel,
  actions,
  symbol,
}: {
  accessibilityLabel: string;
  actions: readonly HeaderMenuAction[];
  symbol: 'more' | 'sort';
}) {
  const colors = useAppColors();
  const menuRef = useRef<MenuComponentRef>(null);

  return (
    <View style={styles.button}>
      <View pointerEvents="none" style={styles.anchor}>
        <MenuView
          actions={actions.map((action) => ({
            attributes: { destructive: action.destructive, disabled: action.disabled },
            id: action.id,
            state: action.checked ? 'on' : 'off',
            title: action.title,
          }))}
          onPressAction={(event) =>
            actions.find((action) => action.id === event.nativeEvent.event)?.onPress()
          }
          ref={menuRef}
        >
          <View style={styles.anchorTarget} />
        </MenuView>
      </View>
      <Pressable
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        android_ripple={{ borderless: true, color: colors.backgroundSelected, radius: 20 }}
        onPress={() => {
          haptics.selection();
          menuRef.current?.show();
        }}
        style={styles.target}
      >
        <SymbolView
          name={
            symbol === 'sort'
              ? { android: 'sort', ios: 'arrow.up.arrow.down' }
              : { android: 'more_vert', ios: 'ellipsis' }
          }
          size={24}
          tintColor={colors.text}
        />
      </Pressable>
    </View>
  );
}

type HeaderRight = NonNullable<NativeStackNavigationOptions['headerRight']>;

/**
 * The trailing end of Android's top app bar: an optional menu, then whatever
 * the screen already shows there (PXI). A menu with no actions is left out.
 */
export function headerRightWithMenu(
  menu: {
    accessibilityLabel: string;
    actions: readonly HeaderMenuAction[];
    symbol: 'more' | 'sort';
  },
  trailing: HeaderRight | undefined,
): HeaderRight {
  return (props) => (
    <View style={styles.actions}>
      {menu.actions.length > 0 ? (
        <HeaderMenuButton
          accessibilityLabel={menu.accessibilityLabel}
          actions={menu.actions}
          symbol={menu.symbol}
        />
      ) : null}
      {trailing?.(props)}
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { alignItems: 'center', flexDirection: 'row', gap: 4 },
  // Material's minimum touch target around a 24dp icon.
  button: { height: 48, width: 48 },
  target: { alignItems: 'center', height: 48, justifyContent: 'center', width: 48 },
  anchor: { bottom: 0, left: 0, position: 'absolute' },
  anchorTarget: { height: 1, width: 1 },
});
