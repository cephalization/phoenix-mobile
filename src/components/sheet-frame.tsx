import type { NativeStackNavigationOptions } from 'expo-router/native-stack';
import type { ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { RowInset } from '@/components/ui/list-row';
import { Type, useAppColors } from '@/constants/theme';

/**
 * Android's form sheets have no navigation bar, so a route's `title` was never
 * shown. This is the Material bottom sheet's own top: a drag handle and the
 * title, above the route's content. It is the navigator's `screenLayout` on
 * Android only; iOS shows the title in the sheet's native bar.
 */
export function sheetScreenLayout({
  children,
  options,
}: {
  children: ReactElement;
  options: NativeStackNavigationOptions;
}): ReactElement {
  if (options.presentation !== 'formSheet' || options.title === undefined) {
    return children;
  }

  return <SheetFrame title={options.title}>{children}</SheetFrame>;
}

function SheetFrame({ children, title }: { children: ReactElement; title: string }) {
  const colors = useAppColors();

  return (
    <View style={[styles.frame, { backgroundColor: colors.background }]}>
      <View style={[styles.handle, { backgroundColor: colors.textTertiary }]} />
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        style={[Type.title, styles.title, { color: colors.text }]}
      >
        {title}
      </Text>
      <View style={styles.content}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1 },
  // Material 3's drag handle: 32 by 4dp, centred.
  handle: { alignSelf: 'center', borderRadius: 2, height: 4, marginTop: 14, width: 32 },
  title: { paddingBottom: 8, paddingHorizontal: RowInset, paddingTop: 14 },
  content: { flex: 1 },
});
