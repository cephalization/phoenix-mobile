import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MotionPressable } from '@/components/motion-pressable';
import { AppFonts, Type, useAppColors } from '@/constants/theme';
import { useContentColumnStyle } from '@/features/duo/layout';
import { haptics } from '@/lib/haptics';
import { useInstanceStore } from '@/store/instances';

const MaxNameLength = 60;

/** Renames a saved connection. The name is local to this device. */
export default function RenameInstanceScreen() {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const column = useContentColumnStyle(20);
  const { instanceId } = useLocalSearchParams<{ instanceId: string }>();

  const instance = useInstanceStore((state) =>
    state.instances.find((item) => item.id === instanceId),
  );

  const renameInstance = useInstanceStore((state) => state.renameInstance);
  const [name, setName] = useState(instance?.name ?? '');

  const save = () => {
    if (!instance) return;
    // An empty name falls back to the host, as when the connection was added.
    renameInstance(instance.id, name.trim() || new URL(instance.baseUrl).host);
    haptics.success();
    router.back();
  };

  const content = (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={styles.scrollContent}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      style={[styles.screen, { backgroundColor: colors.background }]}
    >
      <View style={[styles.content, column, { paddingBottom: 24 + insets.bottom }]}>
        <View style={styles.field}>
          <Text style={[Type.label, { color: colors.textSecondary }]}>Name</Text>
          <TextInput
            accessibilityLabel="Display name"
            autoCapitalize="words"
            autoFocus
            maxLength={MaxNameLength}
            onChangeText={setName}
            onSubmitEditing={save}
            placeholder={instance ? new URL(instance.baseUrl).host : undefined}
            placeholderTextColor={colors.textTertiary}
            returnKeyType="done"
            selectTextOnFocus
            style={[
              styles.input,
              {
                backgroundColor: colors.backgroundElement,
                borderColor: colors.border,
                color: colors.text,
              },
            ]}
            value={name}
          />
          <Text style={[Type.subhead, { color: colors.textSecondary }]}>
            Shown only on this device. Phoenix is not changed.
          </Text>
        </View>
        <MotionPressable
          accessibilityLabel="Save name"
          accessibilityRole="button"
          disabled={!instance}
          onPress={save}
          style={[styles.submit, { backgroundColor: colors.accent }]}
        >
          <Text style={[styles.submitText, { color: colors.accentForeground }]}>Save</Text>
        </MotionPressable>
      </View>
    </ScrollView>
  );

  // Same split as the Add Instance sheet: iOS sizes the sheet from a root
  // ScrollView, and Android needs explicit keyboard avoidance.
  if (Platform.OS !== 'android') return content;

  return (
    <KeyboardAvoidingView behavior="height" style={styles.screen}>
      {content}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  content: { alignSelf: 'center', gap: 18, paddingTop: 16, width: '100%' },
  field: { gap: 6 },
  input: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    fontFamily: AppFonts.regular,
    fontSize: 16,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  submit: { alignItems: 'center', borderRadius: 24, justifyContent: 'center', minHeight: 50 },
  submitText: { fontFamily: AppFonts.semibold, fontSize: 15 },
});
