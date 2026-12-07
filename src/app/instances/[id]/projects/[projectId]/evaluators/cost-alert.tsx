import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MotionPressable } from '@/components/motion-pressable';
import { ListRow, RowInset } from '@/components/ui/list-row';
import { SectionHeader } from '@/components/ui/section-header';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { StatusLabel } from '@/components/ui/status-label';
import { AppFonts, Fonts, Type, useAppColors } from '@/constants/theme';
import { useContentColumnStyle } from '@/features/duo/layout';
import { fetchEvaluatorCosts } from '@/features/evaluators/api';
import { checkCostAlerts } from '@/features/evaluators/cost-alert-check';
import { requestNotifications } from '@/features/evaluators/cost-alert-notifications';
import {
  costAlertKey,
  type CostAlertPeriod,
  CostAlertPeriods,
  parseCostLimit,
  periodLabel,
  periodPhrase,
  periodStart,
} from '@/features/evaluators/cost-alerts';
import { formatCost } from '@/features/metrics/health';
import { evaluatorQueryKeys } from '@/hooks/use-phoenix-evaluators';
import { haptics } from '@/lib/haptics';
import { useCostAlertStore } from '@/store/evaluator-cost-alerts';
import { useInstanceStore } from '@/store/instances';

const PeriodOptions = CostAlertPeriods.map((period) => ({
  label: periodLabel(period),
  value: period,
}));

/**
 * A cost alert for one evaluator: a dollar limit and the calendar period it
 * applies to. The alert is a preference on this device; the app compares the
 * evaluator's cost with it and raises a local notification.
 */
export default function EvaluatorCostAlertSheet() {
  const { evaluatorId, evaluatorName, id, projectId } = useLocalSearchParams<{
    evaluatorId: string;
    evaluatorName: string;
    id: string;
    projectId: string;
  }>();

  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  // Pads clear of iPhone Duo's vertical bar, which runs down a sheet's trailing edge.
  const column = useContentColumnStyle(0);
  const instance = useInstanceStore((state) => state.instances.find((item) => item.id === id));
  const existing = useCostAlertStore((state) => state.alerts[costAlertKey(id, evaluatorId)]);
  const setAlert = useCostAlertStore((state) => state.setAlert);
  const removeAlert = useCostAlertStore((state) => state.removeAlert);
  const [amount, setAmount] = useState(() => (existing ? String(existing.limit) : ''));
  const [period, setPeriod] = useState<CostAlertPeriod>(existing?.period ?? 'day');
  const [notificationsOff, setNotificationsOff] = useState(false);
  const limit = parseCostLimit(amount);

  const spent = useQuery({
    queryKey: [...evaluatorQueryKeys.project(id, projectId), 'cost', evaluatorId, period],
    queryFn: async ({ signal }) => {
      if (!instance) throw new Error('Phoenix instance not found.');
      const now = Date.now();

      const [cost] = await fetchEvaluatorCosts(
        instance,
        [{ evaluatorId, since: periodStart(period, now) }],
        now,
        signal,
      );

      return { cost: cost ?? null };
    },
    enabled: Boolean(instance),
  });

  const close = () => {
    if (router.canGoBack()) router.back();
  };

  const save = async () => {
    if (limit === null) return;

    setAlert({ evaluatorId, evaluatorName, instanceId: id, limit, period, projectId });

    if (!(await requestNotifications())) {
      // The alert is saved; it has nothing to show itself with until this changes.
      haptics.warning();
      setNotificationsOff(true);

      return;
    }

    haptics.success();
    // Already over the limit: say so now instead of at the next check.
    void checkCostAlerts().catch(() => 0);
    close();
  };

  const remove = () => {
    removeAlert(id, evaluatorId);
    haptics.success();
    close();
  };

  const cost = spent.data?.cost;

  return (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={[styles.content, column, { paddingBottom: 28 + insets.bottom }]}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      style={[styles.screen, { backgroundColor: colors.background }]}
    >
      <Text style={[Type.subhead, styles.inset, { color: colors.textSecondary }]}>
        Get a notification on this phone when {evaluatorName} spends more than a limit. The alert
        stays on this device.
      </Text>

      <SectionHeader label="Notify when cost passes" />
      <View style={[styles.inset, styles.field]}>
        <Text style={[Type.monoValue, { color: colors.textSecondary }]}>$</Text>
        <TextInput
          accessibilityLabel="Cost limit in dollars"
          autoFocus={!existing}
          inputMode="decimal"
          onChangeText={setAmount}
          placeholder="5.00"
          placeholderTextColor={colors.textTertiary}
          returnKeyType="done"
          style={[
            styles.input,
            {
              backgroundColor: colors.backgroundSelected,
              borderColor: colors.border,
              color: colors.text,
            },
          ]}
          value={amount}
        />
      </View>

      <SectionHeader label="In one" />
      <View style={styles.inset}>
        <SegmentedControl onChange={setPeriod} options={PeriodOptions} value={period} />
      </View>
      <Text style={[Type.mono, styles.inset, styles.spent, { color: colors.textSecondary }]}>
        {spent.isPending
          ? `Reading cost ${periodPhrase(period)}…`
          : cost === undefined
            ? `Couldn’t read cost ${periodPhrase(period)}.`
            : cost === null
              ? 'No cost is measured for this evaluator yet. Phoenix prices model calls from its traces, so code evaluators and evaluators with tracing off never reach a limit.'
              : `${formatCost(cost)} spent ${periodPhrase(period)}`}
      </Text>

      {notificationsOff ? (
        <View style={[styles.inset, styles.notice]}>
          <StatusLabel label="Notifications are off" tone="error" />
          <Text style={[Type.subhead, { color: colors.textSecondary }]}>
            The alert is saved, but Phoenix Mobile isn’t allowed to notify you. Allow notifications
            in Settings and it will start working.
          </Text>
        </View>
      ) : null}

      <View style={[styles.inset, styles.actions]}>
        {notificationsOff ? (
          <MotionPressable
            accessibilityRole="button"
            onPress={() => void Linking.openSettings()}
            style={[styles.saveButton, { backgroundColor: colors.accent }]}
          >
            <Text style={[styles.saveLabel, { color: colors.accentForeground }]}>
              Open Settings
            </Text>
          </MotionPressable>
        ) : (
          <MotionPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: limit === null }}
            disabled={limit === null}
            haptic="none"
            onPress={() => void save()}
            style={[
              styles.saveButton,
              { backgroundColor: colors.accent, opacity: limit === null ? 0.4 : 1 },
            ]}
          >
            <Text style={[styles.saveLabel, { color: colors.accentForeground }]}>
              {existing ? 'Save alert' : 'Add alert'}
            </Text>
          </MotionPressable>
        )}
      </View>

      {existing ? (
        <ListRow onPress={remove} title="Remove alert" titleTone="danger" variant="flat" />
      ) : null}

      <Text style={[Type.label, styles.inset, styles.footnote, { color: colors.textTertiary }]}>
        Cost is checked whenever the app is open, and from time to time in the background; iOS and
        Android decide how often. You are notified once per {period}.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { alignSelf: 'center', gap: 4, paddingTop: 12, width: '100%' },
  inset: { paddingHorizontal: RowInset },
  field: { alignItems: 'center', flexDirection: 'row', gap: 10, paddingTop: 4 },
  input: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flex: 1,
    fontFamily: Fonts.mono,
    fontSize: 17,
    minHeight: 48,
    paddingHorizontal: 14,
  },
  spent: { paddingTop: 10 },
  notice: { gap: 4, paddingTop: 16 },
  actions: { gap: 10, paddingBottom: 8, paddingTop: 20 },
  saveButton: {
    alignItems: 'center',
    borderRadius: 24,
    justifyContent: 'center',
    minHeight: 50,
    paddingHorizontal: 22,
  },
  saveLabel: { fontFamily: AppFonts.semibold, fontSize: 15 },
  footnote: { paddingTop: 8 },
});
