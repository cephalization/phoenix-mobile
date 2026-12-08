import { router, Stack } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import {
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { barMenu } from '@/components/duo/column-header';
import { ContentColumn } from '@/components/duo/content-column';
import { CachedDataNotice } from '@/components/offline/cached-data-notice';
import { isDeviceOffline, isUnavailableOffline } from '@/components/offline/offline-state';
import { OfflineUnavailable } from '@/components/offline/offline-unavailable';
import { type HeaderMenuAction, headerRightWithMenu } from '@/components/header-menu-button';
import { openPxiAction, usePxiHeaderOptions } from '@/components/pxi-header-button';
import { InlineChoice } from '@/components/traces/project-list-header';
import { Bars, type BarValue } from '@/components/ui/charts/bars';
import { ChartSection } from '@/components/ui/charts/chart-section';
import { Lines } from '@/components/ui/charts/lines';
import { niceMaximum } from '@/components/ui/charts/scale';
import { ScrubSurface } from '@/components/ui/charts/scrub-surface';
import { EmptyState } from '@/components/ui/empty-state';
import { ListRow, RowInset, RowSeparator } from '@/components/ui/list-row';
import { SectionHeader } from '@/components/ui/section-header';
import { type Stat, StatStrip } from '@/components/ui/stat-strip';
import { StatusLabel } from '@/components/ui/status-label';
import { Type, useAppColors } from '@/constants/theme';
import { nativeHeaderTitle, useDuoLayout } from '@/features/duo/layout';
import type {
  EvaluationBin,
  EvaluatorDetail as Detail,
  EvaluatorPatch,
  EvaluatorScore,
  ProjectEvaluator,
} from '@/features/evaluators/api';
import {
  describeEvaluatorStatus,
  formatQueueCount,
  formatSamplingRate,
  formatScoreChange,
  formatSeconds,
  formatWait,
  kindLabel,
  labelTraceFilter,
  primaryScore,
  scoreChange,
  ScoreDropThreshold,
  targetLabel,
  targetNoun,
} from '@/features/evaluators/status';
import { costAlertKey, describeCostAlert } from '@/features/evaluators/cost-alerts';
import { formatCost, formatPercent } from '@/features/metrics/health';
import { overviewKey, useOverviewStore } from '@/features/metrics/overview-store';
import { createMetricsWindow, formatBinRange, type MetricsWindow } from '@/features/metrics/window';
import { useInstanceReachability } from '@/features/offline/reachability';
import { traceRangePreset } from '@/features/traces/range';
import {
  useClearEvaluationQueue,
  useEvaluatorDetail,
  useEvaluatorScores,
  usePatchProjectEvaluator,
  useProjectEvaluators,
} from '@/hooks/use-phoenix-evaluators';
import { confirmAction } from '@/lib/confirm';
import { formatCompactNumber, formatRelativeTime } from '@/lib/format';
import { haptics } from '@/lib/haptics';
import { useCostAlertStore } from '@/store/evaluator-cost-alerts';
import { useInstanceStore } from '@/store/instances';
import { useSettingsStore } from '@/store/settings';

const ChartHeight = 96;

/** The rates offered on a phone; the evaluator's own rate joins them when it is another. */
const SamplingPresets = [0.01, 0.05, 0.1, 0.25, 0.5, 1];

/**
 * One project evaluator: whether it is running, what it scored across the
 * range, what it is costing, and the settings that are safe to change away
 * from a desk: on or off, how much it samples, and whether it traces itself.
 * Its filter, mapping, and definition stay in Phoenix.
 */
export function EvaluatorDetailView({
  evaluatorId,
  instanceId,
  projectId,
}: {
  evaluatorId: string;
  instanceId: string;
  projectId: string;
}) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const { systemBarEdge } = useDuoLayout();
  const nativeBar = Platform.OS === 'ios';
  const key = overviewKey(instanceId, projectId);

  const [initialWindow] = useState<MetricsWindow>(() =>
    createMetricsWindow(useSettingsStore.getState().traceRangePreset),
  );

  const stored = useOverviewStore((state) => state.entries[key]);
  const ensureWindow = useOverviewStore((state) => state.ensure);
  const storeWindow = useOverviewStore((state) => state.setWindow);
  const window = stored?.window ?? initialWindow;
  const [selection, setSelection] = useState<{ cacheKey: string; index: number } | null>(null);
  const selected = selection?.cacheKey === window.cacheKey ? selection.index : null;

  useEffect(() => ensureWindow(key, initialWindow), [ensureWindow, initialWindow, key]);

  const instance = useInstanceStore((state) =>
    state.instances.find((candidate) => candidate.id === instanceId),
  );

  const offline = useInstanceReachability(instanceId).state === 'offline';
  const evaluators = useProjectEvaluators(instance, projectId, window);
  const scores = useEvaluatorScores(instance, projectId, window);
  const detail = useEvaluatorDetail(instance, projectId, evaluatorId, window);
  const patch = usePatchProjectEvaluator(instance, projectId);
  const clearQueue = useClearEvaluationQueue(instance, projectId);
  const pxiHeader = usePxiHeaderOptions(instance);

  if (!instance) return null;

  const evaluator = evaluators.data?.evaluators.find((candidate) => candidate.id === evaluatorId);
  const title = nativeHeaderTitle(systemBarEdge, 'Evaluator');

  const refresh = () => {
    if (isDeviceOffline()) {
      haptics.warning();

      return;
    }

    haptics.selection();
    storeWindow(key, createMetricsWindow(window.preset));
  };

  const change = (next: EvaluatorPatch) => {
    if (!evaluator) return;

    patch.mutate(
      { evaluator: { id: evaluator.id, name: evaluator.name }, patch: next },
      { onError: haptics.error, onSuccess: haptics.success },
    );
  };

  const confirmClear = () => {
    if (!evaluator) return;
    const queued = evaluator.run.queued;

    confirmAction({
      confirmLabel: 'Clear queue',
      message: `${formatQueueCount(queued)} queued ${queued === 1 ? 'evaluation' : 'evaluations'} of ${evaluator.name} will not run. Evaluations already running finish.`,
      onConfirm: async () => {
        try {
          await clearQueue.mutateAsync(evaluator.id);
          haptics.success();
        } catch {
          haptics.error();
        }
      },
      title: 'Clear queued evaluations?',
    });
  };

  const openEvaluatorTraces = () => {
    if (!evaluator?.traceProjectId) return;

    router.push({
      pathname: '/instances/[id]/projects/[projectId]',
      params: { id: instanceId, projectId: evaluator.traceProjectId, view: 'traces' },
    });
  };

  const openLabel = (annotationName: string, label: string) =>
    router.push({
      pathname: '/instances/[id]/projects/[projectId]',
      params: {
        id: instanceId,
        projectId,
        query: labelTraceFilter(annotationName, label),
        view: 'traces',
      },
    });

  const askPxi = (action: 'diagnose-evaluator' | 'summarize-evaluator-results') => {
    if (!evaluator) return;

    openPxiAction({
      action,
      evaluatorId: evaluator.id,
      evaluatorName: evaluator.name,
      id: instanceId,
      projectId,
    });
  };

  // PXI runs on the server, so its actions need a connection.
  const canAsk = evaluator !== undefined && !offline;

  // Worth diagnosing when it is failing, waiting, or has never produced anything.
  const troubled =
    evaluator !== undefined &&
    (evaluator.run.status !== 'HEALTHY' || evaluator.window.failed > 0) &&
    evaluator.run.status !== 'DISABLED';

  const canClear = Boolean(evaluator && evaluator.run.queued > 0) && !offline;
  const hasTraces = Boolean(evaluator?.traceProjectId) && evaluator?.tracingEnabled === true;

  const moreMenu = barMenu({
    type: 'menu',
    identifier: 'evaluator-more',
    visibilityPriority: 'low',
    label: 'More',
    accessibilityLabel: 'More evaluator actions',
    icon: { type: 'sfSymbol', name: 'ellipsis.circle' },
    menu: {
      items: [
        {
          type: 'action',
          label: 'Ask PXI why it’s failing',
          icon: { type: 'sfSymbol', name: 'stethoscope' },
          disabled: !canAsk || !troubled,
          onPress: () => askPxi('diagnose-evaluator'),
        },
        {
          type: 'action',
          label: 'Ask PXI to summarize results',
          icon: { type: 'sfSymbol', name: 'text.magnifyingglass' },
          disabled: !canAsk || evaluator?.window.evaluated === 0,
          onPress: () => askPxi('summarize-evaluator-results'),
        },
        {
          type: 'action',
          label: 'Evaluator traces',
          icon: { type: 'sfSymbol', name: 'list.bullet.indent' },
          disabled: !hasTraces,
          onPress: openEvaluatorTraces,
        },
        {
          type: 'action',
          label: 'Clear queued evaluations',
          icon: { type: 'sfSymbol', name: 'xmark.bin' },
          destructive: true,
          disabled: !canClear || clearQueue.isPending,
          onPress: confirmClear,
        },
      ],
    },
  });

  // Android's top app bar overflow: only what applies, as Material menus
  // leave out actions that cannot be taken.
  const overflowActions: HeaderMenuAction[] = [];

  if (canAsk && troubled) {
    overflowActions.push({
      id: 'diagnose',
      onPress: () => askPxi('diagnose-evaluator'),
      title: 'Ask PXI why it’s failing',
    });
  }

  if (canAsk && evaluator.window.evaluated > 0) {
    overflowActions.push({
      id: 'summarize',
      onPress: () => askPxi('summarize-evaluator-results'),
      title: 'Ask PXI to summarize results',
    });
  }

  if (hasTraces) {
    overflowActions.push({ id: 'traces', onPress: openEvaluatorTraces, title: 'Evaluator traces' });
  }

  if (canClear) {
    overflowActions.push({
      destructive: true,
      disabled: clearQueue.isPending,
      id: 'clear',
      onPress: confirmClear,
      title: 'Clear queued evaluations',
    });
  }

  const body = isUnavailableOffline(evaluators, offline) ? (
    <OfflineUnavailable instanceName={instance.name} onRetry={() => void evaluators.refetch()} />
  ) : evaluators.data === undefined && evaluators.isError ? (
    <EmptyState
      action={{ label: 'Try again', onPress: () => void evaluators.refetch() }}
      message={evaluators.error.message}
      symbol={{ android: 'error', ios: 'exclamationmark.triangle' }}
      title="Couldn’t load the evaluator"
    />
  ) : evaluators.data === undefined ? (
    <EmptyState loading title="Loading evaluator" />
  ) : evaluator === undefined ? (
    <EmptyState
      message="It may have been deleted in Phoenix."
      symbol={{ android: 'rule', ios: 'checklist' }}
      title="Evaluator not found"
    />
  ) : (
    <>
      <Heading evaluator={evaluator} />
      <StatStrip
        stats={summaryStats(
          evaluator,
          primaryScore(evaluator, scores.data?.[evaluator.id]),
          detail.data,
        )}
      />
      <ScoreChart
        onSelect={(index) =>
          setSelection(index === null ? null : { cacheKey: window.cacheKey, index })
        }
        score={primaryScore(evaluator, scores.data?.[evaluator.id])}
        selected={selected}
        window={window}
      />
      <ActivityChart
        bins={evaluators.data.activityByEvaluator[evaluator.id]}
        onSelect={(index) =>
          setSelection(index === null ? null : { cacheKey: window.cacheKey, index })
        }
        selected={selected}
        window={window}
      />
      {detail.data ? (
        <Results
          annotationName={
            primaryScore(evaluator, scores.data?.[evaluator.id])?.annotationName ?? evaluator.name
          }
          detail={detail.data}
          // The Traces view filters trace annotations, which only a trace evaluator writes.
          onOpenLabel={evaluator.target === 'TRACE' ? openLabel : undefined}
        />
      ) : null}
      <Queue detail={detail.data} evaluator={evaluator} />
      <Settings busy={patch.isPending} evaluator={evaluator} onChange={change} />
      <CostAlertRow
        evaluator={evaluator}
        instanceId={instanceId}
        onPress={() =>
          router.push({
            pathname: '/instances/[id]/projects/[projectId]/evaluators/cost-alert',
            params: {
              evaluatorId: evaluator.id,
              evaluatorName: evaluator.name,
              id: instanceId,
              projectId,
            },
          })
        }
      />
    </>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Stack.Screen
        options={{
          headerBackTitle: 'Evals',
          title,
          headerRight: nativeBar
            ? undefined
            : headerRightWithMenu(
                {
                  accessibilityLabel: 'More evaluator actions',
                  actions: overflowActions,
                  symbol: 'more',
                },
                pxiHeader.headerRight,
              ),
          // PXI comes last, which puts it at the top of a vertical bar.
          unstable_headerRightItems: nativeBar
            ? (props) => [moreMenu, ...(pxiHeader.unstable_headerRightItems?.(props) ?? [])]
            : undefined,
        }}
      />
      <ContentColumn padding={0}>
        {(column) => (
          <ScrollView
            contentContainerStyle={[styles.content, column, { paddingBottom: 32 + insets.bottom }]}
            contentInsetAdjustmentBehavior="automatic"
            refreshControl={
              <RefreshControl
                colors={[colors.textSecondary]}
                onRefresh={refresh}
                progressBackgroundColor={colors.backgroundElement}
                refreshing={evaluators.isFetching && evaluators.isPlaceholderData}
                tintColor={colors.textSecondary}
              />
            }
          >
            <CachedDataNotice dataUpdatedAt={evaluators.dataUpdatedAt} instance={instance} />
            {body}
          </ScrollView>
        )}
      </ContentColumn>
    </View>
  );
}

/** The evaluator's name, what it is, and its status with the reason for it. */
function Heading({ evaluator }: { evaluator: ProjectEvaluator }) {
  const colors = useAppColors();
  const status = describeEvaluatorStatus(evaluator);

  return (
    <View style={styles.heading}>
      <Text accessibilityRole="header" style={[Type.title, { color: colors.text }]}>
        {evaluator.name}
      </Text>
      {evaluator.description ? (
        <Text style={[Type.subhead, { color: colors.textSecondary }]}>{evaluator.description}</Text>
      ) : null}
      <View style={styles.statusLine}>
        <StatusLabel label={status.label} tone={status.tone} />
        <Text style={[Type.label, { color: colors.textSecondary }]}>
          {kindLabel(evaluator.kind)} · {targetLabel(evaluator.target)}
        </Text>
      </View>
      {status.explanation ? (
        <Text
          selectable
          style={[
            status.needsAttention ? Type.mono : Type.subhead,
            { color: status.needsAttention ? colors.danger : colors.textSecondary },
          ]}
        >
          {status.explanation}
        </Text>
      ) : null}
    </View>
  );
}

function summaryStats(
  evaluator: ProjectEvaluator,
  score: EvaluatorScore | null,
  detail: Detail | undefined,
): Stat[] {
  const change = score ? scoreChange(score) : null;
  const { evaluated, failed, failureRate } = evaluator.window;

  const cost = detail?.cost ?? null;

  return [
    {
      label: 'Cost',
      value: cost === null ? '—' : formatCost(cost),
      detail:
        cost !== null && cost > 0 && detail?.tracedCount
          ? `${formatCost(cost / detail.tracedCount)} each`
          : undefined,
    },
    {
      label: 'Mean score',
      value: score?.mean === null || score === null ? '—' : score.mean.toFixed(2),
      detail: change === null ? undefined : formatScoreChange(change),
      detailTone: change !== null && change <= -ScoreDropThreshold ? 'danger' : 'default',
    },
    { label: 'Evaluated', value: formatCompactNumber(evaluated) },
    {
      label: 'Failed',
      value: formatCompactNumber(failed),
      tone: failed > 0 ? 'danger' : 'default',
      detail: failed > 0 && failureRate !== null ? formatPercent(failureRate) : undefined,
    },
  ];
}

/** The mean score per bin. Hidden for an evaluator that writes labels without scores. */
function ScoreChart({
  onSelect,
  score,
  selected,
  window,
}: {
  score: EvaluatorScore | null;
  selected: number | null;
  window: MetricsWindow;
  onSelect: (index: number | null) => void;
}) {
  if (!score || score.scores.every((value) => value === null)) return null;

  const maximum = niceMaximum(Math.max(1, ...score.scores.map((value) => value ?? 0)));
  const binLabel = selected === null ? null : formatBinRange(window, window.bins[selected] ?? 0);
  const binScore = selected === null ? null : (score.scores[selected] ?? null);

  const value =
    selected === null
      ? score.mean === null
        ? '—'
        : `mean ${score.mean.toFixed(2)}`
      : `${binLabel} · ${binScore === null ? 'no score' : binScore.toFixed(2)}`;

  return (
    <ChartSection
      endLabel="now"
      maximumLabel={String(maximum)}
      startLabel={`${traceRangePreset(window.preset).shortLabel} ago`}
      title={`Score · ${score.annotationName}`}
      value={value}
    >
      <ScrubSurface
        accessibilityLabel={`Mean score of ${score.annotationName}`}
        accessibilityValue={selected === null ? undefined : value}
        count={window.bins.length}
        height={ChartHeight}
        onSelect={onSelect}
        selected={selected}
      >
        {(width) => (
          <Lines
            height={ChartHeight}
            maximum={maximum}
            selected={selected}
            series={[{ key: 'score', values: score.scores, emphasis: 'primary' }]}
            width={width}
          />
        )}
      </ScrubSurface>
    </ChartSection>
  );
}

function ActivityChart({
  bins,
  onSelect,
  selected,
  window,
}: {
  bins: readonly EvaluationBin[] | undefined;
  selected: number | null;
  window: MetricsWindow;
  onSelect: (index: number | null) => void;
}) {
  if (!bins || bins.every((bin) => bin.evaluated + bin.failed === 0)) return null;

  const bars: BarValue[] = bins.map((bin) => ({ base: bin.evaluated, alert: bin.failed }));
  const maximum = niceMaximum(Math.max(0, ...bars.map((bar) => bar.base + (bar.alert ?? 0))));
  const bin = selected === null ? null : bins[selected];
  const binLabel = selected === null ? null : formatBinRange(window, window.bins[selected] ?? 0);

  const total = bins.reduce(
    (sum, entry) => ({
      evaluated: sum.evaluated + entry.evaluated,
      failed: sum.failed + entry.failed,
    }),
    { evaluated: 0, failed: 0 },
  );

  const shown = bin ?? total;

  const figures = `${formatCompactNumber(shown.evaluated)} evaluated${shown.failed > 0 ? ` · ${formatCompactNumber(shown.failed)} failed` : ''}`;

  const value = bin ? `${binLabel} · ${figures}` : figures;

  return (
    <ChartSection
      endLabel="now"
      maximumLabel={formatCompactNumber(maximum)}
      startLabel={`${traceRangePreset(window.preset).shortLabel} ago`}
      title="Evaluations"
      value={value}
    >
      <ScrubSurface
        accessibilityLabel="Evaluations completed"
        accessibilityValue={bin ? value : undefined}
        count={window.bins.length}
        height={ChartHeight}
        onSelect={onSelect}
        selected={selected}
      >
        {(width) => (
          <Bars
            height={ChartHeight}
            maximum={maximum}
            selected={selected}
            values={bars}
            width={width}
          />
        )}
      </ScrubSurface>
    </ChartSection>
  );
}

/**
 * What the evaluator said across the range: each label's count, or the
 * spread of its scores when it writes no labels. A trace evaluator's label
 * opens the traces that carry it.
 */
function Results({
  annotationName,
  detail,
  onOpenLabel,
}: {
  annotationName: string;
  detail: Detail;
  onOpenLabel: ((annotationName: string, label: string) => void) | undefined;
}) {
  const colors = useAppColors();
  const { bins, evaluated, labels, refused } = detail.distribution;

  const rows =
    labels.length > 0
      ? labels.map((entry) => ({ key: entry.label, name: entry.label, count: entry.count }))
      : bins.map((bin) => ({
          key: `${bin.from}:${bin.to}`,
          name:
            bin.from === bin.to
              ? formatScore(bin.from)
              : `${formatScore(bin.from)} – ${formatScore(bin.to)}`,
          count: bin.count,
        }));

  if (rows.length === 0) return null;

  const largest = Math.max(1, ...rows.map((row) => row.count));
  const total = Math.max(1, evaluated);

  return (
    <View>
      <SectionHeader label={labels.length > 0 ? 'Results' : 'Scores'} />
      {rows.map((row) => {
        const content = (
          <View style={styles.rankRow}>
            <View style={styles.rankLine}>
              <Text
                numberOfLines={1}
                style={[
                  labels.length > 0 ? Type.subhead : Type.mono,
                  styles.rankName,
                  { color: colors.text },
                ]}
              >
                {row.name}
              </Text>
              <Text style={[Type.mono, { color: colors.textSecondary }]}>
                {formatPercent(row.count / total)}
              </Text>
              <Text style={[Type.mono, styles.rankValue, { color: colors.text }]}>
                {formatCompactNumber(row.count)}
              </Text>
            </View>
            <View style={[styles.rankTrack, { backgroundColor: colors.separator }]}>
              <View
                style={[
                  styles.rankFill,
                  {
                    backgroundColor: colors.textTertiary,
                    width: `${(row.count / largest) * 100}%`,
                  },
                ]}
              />
            </View>
          </View>
        );

        const label = `${row.name}, ${formatCompactNumber(row.count)}, ${formatPercent(row.count / total)}`;

        return labels.length > 0 && onOpenLabel ? (
          <ResultPressable
            accessibilityLabel={label}
            key={row.key}
            onPress={() => onOpenLabel(annotationName, row.name)}
          >
            {content}
          </ResultPressable>
        ) : (
          <View accessibilityLabel={label} accessible key={row.key}>
            {content}
          </View>
        );
      })}
      {refused > 0 ? (
        <Text style={[Type.subhead, styles.note, { color: colors.textSecondary }]}>
          {formatCompactNumber(refused)} refused to answer.
        </Text>
      ) : null}
    </View>
  );
}

function ResultPressable({
  accessibilityLabel,
  children,
  onPress,
}: {
  accessibilityLabel: string;
  children: ReactNode;
  onPress: () => void;
}) {
  const colors = useAppColors();

  return (
    <Pressable
      accessibilityHint="Shows the traces with this result"
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      android_ripple={{ color: colors.ripple }}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      style={({ pressed }) => [styles.result, pressed && { backgroundColor: colors.rowSelected }]}
    >
      {children}
    </Pressable>
  );
}

/** Where the evaluator's work stands now, and what it is costing. */
function Queue({ detail, evaluator }: { detail: Detail | undefined; evaluator: ProjectEvaluator }) {
  const { run } = evaluator;
  const wait = formatWait(run.oldestWaitingAt);

  const rows: { label: string; value: string }[] = [
    {
      label: 'In queue',
      value: `${formatQueueCount(run.queued)}${run.running > 0 ? ` · ${formatCompactNumber(run.running)} running` : ''}`,
    },
  ];

  if (wait) rows.push({ label: 'Oldest waiting', value: wait });

  rows.push({
    label: 'Last ran',
    value: run.lastRunAt === null ? 'never' : formatAgo(run.lastRunAt),
  });

  if (detail?.load.meanSeconds != null) {
    rows.push({ label: 'Mean evaluation time', value: formatSeconds(detail.load.meanSeconds) });
  }

  if (detail?.load.share != null) {
    rows.push({
      label: 'Share of server evaluation time',
      value: formatPercent(detail.load.share),
    });
  }

  if (detail?.lag) {
    rows.push({
      label: 'Lag',
      value: `p95 ${formatSeconds(detail.lag.p95)} · p50 ${formatSeconds(detail.lag.p50)}`,
    });
  }

  if (run.cleared > 0) rows.push({ label: 'Cleared', value: formatCompactNumber(run.cleared) });

  return (
    <View>
      <SectionHeader label="Queue and load" />
      {rows.map((row) => (
        <ValueRow key={row.label} label={row.label} value={row.value} />
      ))}
    </View>
  );
}

function Settings({
  busy,
  evaluator,
  onChange,
}: {
  busy: boolean;
  evaluator: ProjectEvaluator;
  onChange: (patch: EvaluatorPatch) => void;
}) {
  const colors = useAppColors();
  const targets = targetNoun(evaluator.target, 2);

  const rates = SamplingPresets.includes(evaluator.samplingRate)
    ? SamplingPresets
    : [...SamplingPresets, evaluator.samplingRate].sort((a, b) => a - b);

  const changeSampling = (value: string) => {
    const rate = Number(value);

    confirmAction({
      confirmLabel: `Sample ${formatSamplingRate(rate)}`,
      message:
        evaluator.target === 'SPAN'
          ? `${evaluator.name} will evaluate ${formatSamplingRate(rate)} of matching spans that arrive from now on.`
          : `${evaluator.name} will evaluate ${formatSamplingRate(rate)} of matching ${targets} it has not decided yet.`,
      onConfirm: () => onChange({ sampling_rate: rate }),
      title: 'Change sampling?',
    });
  };

  return (
    <View>
      <SectionHeader label="Settings" />
      <SwitchRow
        disabled={busy}
        label="Enabled"
        note={
          evaluator.enabled
            ? `Evaluates ${targets} as they arrive.`
            : `Off. Turning it on evaluates only ${targets} that arrive afterwards.`
        }
        onChange={(enabled) => onChange({ enabled })}
        value={evaluator.enabled}
      />
      <RowSeparator />
      <SwitchRow
        disabled={busy}
        label="Trace evaluations"
        note={
          evaluator.tracingEnabled
            ? 'Each evaluation writes a trace, which is how cost and time are measured.'
            : 'Off. Cost and evaluation time are not measured.'
        }
        onChange={(enabled) => onChange({ tracing_enabled: enabled })}
        value={evaluator.tracingEnabled}
      />
      <RowSeparator />
      <InlineChoice
        label="Sampling"
        onChange={changeSampling}
        options={rates.map((rate) => ({ label: formatSamplingRate(rate), value: String(rate) }))}
        value={String(evaluator.samplingRate)}
      />
      <RowSeparator />
      {evaluator.target === 'SPAN' ? null : (
        <ValueRow
          label="Evaluation delay"
          value={`${formatSeconds(evaluator.evaluationDelaySeconds)} quiet`}
        />
      )}
      <View style={styles.filter}>
        <Text style={[Type.subhead, { color: colors.text }]}>Filter</Text>
        <Text
          selectable
          style={[
            Type.mono,
            { color: evaluator.filterCondition ? colors.text : colors.textTertiary },
          ]}
        >
          {evaluator.filterCondition || `Every ${targetNoun(evaluator.target, 1)}`}
        </Text>
      </View>
    </View>
  );
}

/** The evaluator's cost alert on this device, or the offer to add one. */
function CostAlertRow({
  evaluator,
  instanceId,
  onPress,
}: {
  evaluator: ProjectEvaluator;
  instanceId: string;
  onPress: () => void;
}) {
  const alert = useCostAlertStore((state) => state.alerts[costAlertKey(instanceId, evaluator.id)]);

  return (
    <View>
      <SectionHeader label="Alerts" />
      <ListRow
        accessibilityHint="Sets a cost limit that notifies you on this phone"
        meta={alert ? 'On' : 'Off'}
        onPress={onPress}
        subtitle={
          alert
            ? `${describeCostAlert(alert)}, on this phone`
            : 'Notify me when it spends more than a limit'
        }
        title="Cost alert"
        variant="flat"
      />
    </View>
  );
}

function SwitchRow({
  disabled,
  label,
  note,
  onChange,
  value,
}: {
  disabled: boolean;
  label: string;
  note: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const colors = useAppColors();

  return (
    <View style={styles.switchRow}>
      <View style={styles.switchText}>
        <Text style={[Type.headline, { color: colors.text }]}>{label}</Text>
        <Text style={[Type.subhead, { color: colors.textSecondary }]}>{note}</Text>
      </View>
      <Switch
        accessibilityHint={note}
        accessibilityLabel={label}
        disabled={disabled}
        // Monochrome: green is kept for OK states, and the white thumb needs a grey track in dark mode.
        ios_backgroundColor={colors.backgroundSelected}
        trackColor={{ false: colors.backgroundSelected, true: colors.textSecondary }}
        onValueChange={(next) => {
          haptics.selection();
          onChange(next);
        }}
        value={value}
      />
    </View>
  );
}

function ValueRow({ label, value }: { label: string; value: string }) {
  const colors = useAppColors();

  return (
    <View accessibilityLabel={`${label}, ${value}`} accessible style={styles.valueRow}>
      <Text numberOfLines={2} style={[Type.subhead, styles.valueLabel, { color: colors.text }]}>
        {label}
      </Text>
      <Text style={[Type.mono, { color: colors.textSecondary }]}>{value}</Text>
    </View>
  );
}

function formatScore(score: number): string {
  return String(Number(score.toFixed(2)));
}

function formatAgo(time: string): string {
  const elapsed = formatRelativeTime(time);

  return elapsed === 'now' ? 'just now' : `${elapsed} ago`;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { alignSelf: 'center', flexGrow: 1, width: '100%' },
  heading: { gap: 6, paddingBottom: 12, paddingHorizontal: RowInset, paddingTop: 12 },
  statusLine: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  note: { paddingHorizontal: RowInset, paddingTop: 8 },
  result: { minHeight: 48, justifyContent: 'center' },
  rankRow: { gap: 6, paddingHorizontal: RowInset, paddingVertical: 8 },
  rankLine: { alignItems: 'baseline', flexDirection: 'row', gap: 10 },
  rankName: { flex: 1 },
  rankValue: { minWidth: 48, textAlign: 'right' },
  rankTrack: { borderRadius: 1, height: 3, overflow: 'hidden' },
  rankFill: { height: 3 },
  switchRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 16,
    minHeight: 56,
    paddingHorizontal: RowInset,
    paddingVertical: 10,
  },
  switchText: { flex: 1, gap: 2 },
  valueRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 16,
    justifyContent: 'space-between',
    minHeight: 48,
    paddingHorizontal: RowInset,
  },
  valueLabel: { flex: 1 },
  filter: { gap: 4, paddingHorizontal: RowInset, paddingVertical: 12 },
});
