import { Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { NativeStackHeaderItemMenu } from 'expo-router/native-stack';

import { barMenu } from '@/components/duo/column-header';
import { ContentColumn } from '@/components/duo/content-column';
import { CachedDataNotice } from '@/components/offline/cached-data-notice';
import { isDeviceOffline, isUnavailableOffline } from '@/components/offline/offline-state';
import { OfflineUnavailable } from '@/components/offline/offline-unavailable';
import { headerRightWithMenu } from '@/components/header-menu-button';
import { usePxiHeaderOptions } from '@/components/pxi-header-button';
import { InlineChoice, ProjectViewPicker } from '@/components/traces/project-list-header';
import { Bars, type BarValue } from '@/components/ui/charts/bars';
import { ChartSection } from '@/components/ui/charts/chart-section';
import { MiniLine } from '@/components/ui/charts/lines';
import { niceMaximum } from '@/components/ui/charts/scale';
import { ScrubSurface } from '@/components/ui/charts/scrub-surface';
import { EmptyState } from '@/components/ui/empty-state';
import { ListRow, RowSeparator } from '@/components/ui/list-row';
import { SectionHeader } from '@/components/ui/section-header';
import { type Stat, StatStrip } from '@/components/ui/stat-strip';
import { StatusLabel } from '@/components/ui/status-label';
import { Type, useAppColors } from '@/constants/theme';
import { nativeHeaderTitle, useDuoLayout } from '@/features/duo/layout';
import { isSplitDetail, useSplitDetail } from '@/features/duo/split-detail';
import { selectDetail } from '@/features/duo/split-routes';
import type {
  EvaluatorScores,
  ProjectEvaluator,
  ProjectEvaluators as Evaluators,
} from '@/features/evaluators/api';
import {
  describeEvaluatorStatus,
  formatQueueCount,
  formatSamplingRate,
  formatScoreChange,
  formatWait,
  isWaitDegraded,
  primaryScore,
  scoreChange,
  ScoreDropThreshold,
  sortEvaluators,
  targetLabel,
} from '@/features/evaluators/status';
import { formatCost, formatPercent } from '@/features/metrics/health';
import { overviewKey, useOverviewStore } from '@/features/metrics/overview-store';
import { createMetricsWindow, formatBinRange, type MetricsWindow } from '@/features/metrics/window';
import { useInstanceReachability } from '@/features/offline/reachability';
import { traceRangePreset, TraceRangePresets } from '@/features/traces/range';
import { usePhoenixProjects } from '@/hooks/use-phoenix-data';
import {
  useClearEvaluationQueue,
  useEvaluatorScores,
  useProjectEvaluators,
} from '@/hooks/use-phoenix-evaluators';
import { confirmAction } from '@/lib/confirm';
import { formatCompactNumber } from '@/lib/format';
import { haptics } from '@/lib/haptics';
import { useInstanceStore } from '@/store/instances';
import { type TraceRangePreset, useSettingsStore } from '@/store/settings';

const EvaluatorRoute = 'instances/[id]/projects/[projectId]/evaluators/[evaluatorId]';

const ActivityHeight = 96;

/**
 * A project's evaluators at a glance: how much they evaluated and failed, how
 * deep their queue is, and each evaluator's status and score trend. Problems
 * lead the list. The range is the one the project's other views share, so an
 * hour chosen on the Overview is the hour scored here.
 */
export function ProjectEvaluators({
  active,
  id,
  projectId,
}: {
  /** False while the project shows another view; this one stays mounted but idle. */
  active: boolean;
  id: string;
  projectId: string;
}) {
  const colors = useAppColors();
  const insets = useSafeAreaInsets();
  const { systemBarEdge } = useDuoLayout();
  const splitDetail = useSplitDetail();
  const nativeBar = Platform.OS === 'ios';
  const setTraceRangePreset = useSettingsStore((state) => state.setTraceRangePreset);
  const key = overviewKey(id, projectId);

  const [initialWindow] = useState<MetricsWindow>(() =>
    createMetricsWindow(useSettingsStore.getState().traceRangePreset),
  );

  const stored = useOverviewStore((state) => state.entries[key]);
  const ensureWindow = useOverviewStore((state) => state.ensure);
  const storeWindow = useOverviewStore((state) => state.setWindow);
  const window = stored?.window ?? initialWindow;
  const [selected, setSelected] = useState<{ cacheKey: string; index: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => ensureWindow(key, initialWindow), [ensureWindow, initialWindow, key]);

  const instance = useInstanceStore((state) =>
    state.instances.find((candidate) => candidate.id === id),
  );

  const offline = useInstanceReachability(id).state === 'offline';
  const projects = usePhoenixProjects(instance);
  const project = projects.data?.find((candidate) => candidate.id === projectId);
  const evaluators = useProjectEvaluators(instance, projectId, window);
  const scores = useEvaluatorScores(instance, projectId, window);
  const clearQueue = useClearEvaluationQueue(instance, projectId);
  const pxiHeader = usePxiHeaderOptions(instance);

  if (!instance) return null;

  const changeRange = (preset: TraceRangePreset) => {
    if (preset === window.preset) return;
    haptics.selection();
    setTraceRangePreset(preset);
    storeWindow(key, createMetricsWindow(preset));
  };

  const refresh = () => {
    if (isDeviceOffline()) {
      haptics.warning();

      return;
    }

    haptics.selection();
    setRefreshing(true);
    // A new window ends now, which is a new query for every evaluator figure.
    storeWindow(key, createMetricsWindow(window.preset));
    setRefreshing(false);
  };

  const data = evaluators.data;
  const queued = data?.queue.queued ?? 0;

  const confirmClear = () =>
    confirmAction({
      confirmLabel: 'Clear queue',
      message: `${formatQueueCount(queued)} queued ${queued === 1 ? 'evaluation' : 'evaluations'} in this project will not run. Evaluations already running finish.`,
      onConfirm: async () => {
        try {
          await clearQueue.mutateAsync(null);
          haptics.success();
        } catch {
          haptics.error();
        }
      },
      title: 'Clear queued evaluations?',
    });

  const rangeLabel = traceRangePreset(window.preset).label;

  const rangeMenu: NativeStackHeaderItemMenu = {
    type: 'menu',
    identifier: 'evaluators-range',
    label: 'Time range',
    accessibilityLabel: `Time range, ${rangeLabel}`,
    icon: { type: 'sfSymbol', name: 'calendar' },
    menu: {
      items: TraceRangePresets.map((option) => ({
        type: 'action',
        label: option.label,
        state: option.value === window.preset ? 'on' : 'off',
        onPress: () => changeRange(option.value),
      })),
    },
  };

  const moreMenu = barMenu({
    type: 'menu',
    identifier: 'evaluators-more',
    visibilityPriority: 'low',
    label: 'More',
    accessibilityLabel: 'More evaluator actions',
    icon: { type: 'sfSymbol', name: 'ellipsis.circle' },
    menu: {
      items: [
        {
          type: 'action',
          label: 'Clear queued evaluations',
          icon: { type: 'sfSymbol', name: 'xmark.bin' },
          destructive: true,
          disabled: queued === 0 || offline || clearQueue.isPending,
          onPress: confirmClear,
        },
      ],
    },
  });

  const openEvaluator = (evaluatorId: string) =>
    selectDetail({
      pathname: '/instances/[id]/projects/[projectId]/evaluators/[evaluatorId]',
      params: { id, projectId, evaluatorId },
    });

  const body = isUnavailableOffline(evaluators, offline) ? (
    <OfflineUnavailable instanceName={instance.name} onRetry={() => void evaluators.refetch()} />
  ) : data === undefined && evaluators.isError ? (
    <EmptyState
      action={{ label: 'Try again', onPress: () => void evaluators.refetch() }}
      message={evaluators.error.message}
      symbol={{ android: 'error', ios: 'exclamationmark.triangle' }}
      title="Couldn’t load evaluators"
    />
  ) : data === undefined ? (
    <EmptyState loading title="Loading evaluators" />
  ) : data.evaluators.length === 0 ? (
    <EmptyState
      message="Project evaluators score live spans, traces, and sessions as they arrive. Add one in Phoenix and it shows up here."
      symbol={{ android: 'rule', ios: 'checklist' }}
      title="No evaluators yet"
    />
  ) : (
    <>
      <StatStrip stats={summaryStats(data)} />
      <CostChart
        data={data}
        onSelect={(index) =>
          setSelected(index === null ? null : { cacheKey: window.cacheKey, index })
        }
        rangeLabel={rangeLabel}
        selected={selected?.cacheKey === window.cacheKey ? selected.index : null}
        window={window}
      />
      <Activity
        data={data}
        onSelect={(index) =>
          setSelected(index === null ? null : { cacheKey: window.cacheKey, index })
        }
        rangeLabel={rangeLabel}
        // A selection belongs to the window whose bins it indexed.
        selected={selected?.cacheKey === window.cacheKey ? selected.index : null}
        window={window}
      />
      <SectionHeader label="Evaluators" />
      {sortEvaluators(data.evaluators).map((evaluator, index) => (
        <View key={evaluator.id}>
          {index > 0 ? <RowSeparator /> : null}
          <EvaluatorRow
            cost={data.costByEvaluator[evaluator.id] ?? null}
            evaluator={evaluator}
            onPress={() => openEvaluator(evaluator.id)}
            scores={scores.data}
            selected={isSplitDetail(splitDetail, EvaluatorRoute, 'evaluatorId', evaluator.id)}
          />
        </View>
      ))}
      {scores.isError && scores.data === undefined ? (
        <Text style={[Type.subhead, styles.note, { color: colors.textSecondary }]}>
          Scores couldn’t be loaded. Pull to try again.
        </Text>
      ) : null}
    </>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      {active ? (
        <Stack.Screen
          options={{
            headerBackTitle: instance.name,
            title: nativeHeaderTitle(systemBarEdge, project?.name ?? 'Project'),
            headerRight: nativeBar
              ? undefined
              : headerRightWithMenu(
                  {
                    accessibilityLabel: 'More evaluator actions',
                    actions:
                      queued > 0
                        ? [
                            {
                              destructive: true,
                              id: 'clear',
                              onPress: confirmClear,
                              title: 'Clear queued evaluations',
                            },
                          ]
                        : [],
                    symbol: 'more',
                  },
                  pxiHeader.headerRight,
                ),
            // PXI comes last, which puts it at the top of a vertical bar.
            unstable_headerRightItems: nativeBar
              ? (props) => [
                  moreMenu,
                  rangeMenu,
                  ...(pxiHeader.unstable_headerRightItems?.(props) ?? []),
                ]
              : undefined,
          }}
        />
      ) : null}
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
                refreshing={refreshing || (evaluators.isFetching && evaluators.isPlaceholderData)}
                tintColor={colors.textSecondary}
              />
            }
          >
            <CachedDataNotice dataUpdatedAt={evaluators.dataUpdatedAt} instance={instance} />
            <ProjectViewPicker title={project?.name} value="evals" />
            {nativeBar ? null : (
              <InlineChoice
                label="Range"
                onChange={changeRange}
                options={TraceRangePresets.map((option) => ({
                  label: option.shortLabel,
                  value: option.value,
                }))}
                value={window.preset}
              />
            )}
            {body}
          </ScrollView>
        )}
      </ContentColumn>
    </View>
  );
}

function summaryStats(data: Evaluators): Stat[] {
  const completed = data.evaluated + data.failed;
  const wait = formatWait(data.queue.oldestWaitingAt);
  const degraded = isWaitDegraded(data.queue.oldestWaitingAt);

  return [
    {
      label: 'Cost',
      value: data.cost === null ? '—' : formatCost(data.cost),
      // Tracing off hides an evaluator's spend, so the figure is a floor.
      // One short word: the strip's cells are narrow in a split's sidebar.
      detail: data.costExcludesUntraced ? 'partial' : undefined,
    },
    { label: 'Evaluated', value: formatCompactNumber(data.evaluated) },
    {
      label: 'Failed',
      value: formatCompactNumber(data.failed),
      tone: data.failed > 0 ? 'danger' : 'default',
      detail: data.failed > 0 && completed > 0 ? formatPercent(data.failed / completed) : undefined,
    },
    {
      label: 'In queue',
      value: formatQueueCount(data.queue.queued),
      detail: wait ? `oldest ${wait}` : undefined,
      detailTone: degraded ? 'danger' : 'default',
    },
  ];
}

/** Completions per bin across every evaluator, failures stacked on top in `danger`. */
function Activity({
  data,
  onSelect,
  rangeLabel,
  selected,
  window,
}: {
  data: Evaluators;
  rangeLabel: string;
  selected: number | null;
  window: MetricsWindow;
  onSelect: (index: number | null) => void;
}) {
  const bars: BarValue[] = data.activity.map((bin) => ({ base: bin.evaluated, alert: bin.failed }));
  const maximum = niceMaximum(Math.max(0, ...bars.map((bar) => bar.base + (bar.alert ?? 0))));
  const bin = selected === null ? null : data.activity[selected];
  const binLabel = selected === null ? null : formatBinRange(window, window.bins[selected] ?? 0);

  const value = bin
    ? `${binLabel} · ${activityValue(bin.evaluated, bin.failed)}`
    : activityValue(data.evaluated, data.failed);

  return (
    <ChartSection
      endLabel="now"
      maximumLabel={formatCompactNumber(maximum)}
      startLabel={`${traceRangePreset(window.preset).shortLabel} ago`}
      title="Evaluations"
      value={value}
    >
      <ScrubSurface
        accessibilityLabel={`Evaluations completed, ${rangeLabel}`}
        accessibilityValue={bin && binLabel ? value : undefined}
        count={window.bins.length}
        height={ActivityHeight}
        onSelect={onSelect}
        selected={selected}
      >
        {(width) => (
          <Bars
            height={ActivityHeight}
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

/** What the evaluators cost per bin. Hidden when nothing in the window was priced. */
function CostChart({
  data,
  onSelect,
  rangeLabel,
  selected,
  window,
}: {
  data: Evaluators;
  rangeLabel: string;
  selected: number | null;
  window: MetricsWindow;
  onSelect: (index: number | null) => void;
}) {
  if (data.cost === null || data.cost <= 0) return null;

  const bars: BarValue[] = data.activity.map((bin) => ({ base: bin.cost }));
  const maximum = niceMaximum(Math.max(0, ...data.activity.map((bin) => bin.cost)));
  const bin = selected === null ? null : data.activity[selected];
  const binLabel = selected === null ? null : formatBinRange(window, window.bins[selected] ?? 0);
  const value = bin && binLabel ? `${binLabel} · ${formatCost(bin.cost)}` : formatCost(data.cost);

  return (
    <ChartSection
      endLabel="now"
      maximumLabel={formatCost(maximum)}
      startLabel={`${traceRangePreset(window.preset).shortLabel} ago`}
      title="Cost"
      value={value}
    >
      <ScrubSurface
        accessibilityLabel={`Evaluator cost, ${rangeLabel}`}
        accessibilityValue={bin && binLabel ? value : undefined}
        count={window.bins.length}
        height={ActivityHeight}
        onSelect={onSelect}
        selected={selected}
      >
        {(width) => (
          <Bars
            height={ActivityHeight}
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

function activityValue(evaluated: number, failed: number): string {
  const done = `${formatCompactNumber(evaluated)} evaluated`;

  return failed > 0 ? `${done} · ${formatCompactNumber(failed)} failed` : done;
}

/**
 * One evaluator: its name, what it is doing, and its score. A healthy row
 * stays quiet; only a problem earns a symbol and `danger`.
 */
function EvaluatorRow({
  cost,
  evaluator,
  onPress,
  scores,
  selected,
}: {
  /** The window's model cost, or null when none was measured. */
  cost: number | null;
  evaluator: ProjectEvaluator;
  scores: EvaluatorScores | undefined;
  selected: boolean;
  onPress: () => void;
}) {
  const colors = useAppColors();
  const status = describeEvaluatorStatus(evaluator);
  const score = primaryScore(evaluator, scores?.[evaluator.id]);
  const change = score ? scoreChange(score) : null;
  const dropped = change !== null && change <= -ScoreDropThreshold;

  const settings = `${targetLabel(evaluator.target)} · ${formatSamplingRate(evaluator.samplingRate)}`;

  // Cost leads: it is the figure people look for first.
  const spent = cost !== null && cost > 0 ? `${formatCost(cost)} · ` : '';

  const subtitle = status.needsAttention
    ? `${spent}${status.label} · ${status.explanation ?? settings}`
    : status.tone === 'ok'
      ? `${spent}${settings} · ${formatCompactNumber(evaluator.window.evaluated)} evaluated`
      : `${spent}${status.label} · ${settings}`;

  const mean = score?.mean ?? null;

  return (
    <ListRow
      accessibilityLabel={`${evaluator.name}, ${status.label}, ${cost !== null && cost > 0 ? `cost ${formatCost(cost)}, ` : ''}${settings}${mean === null ? '' : `, mean score ${mean.toFixed(2)}`}${change === null ? '' : `, ${change >= 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(2)}`}`}
      dimmed={!evaluator.enabled}
      leading={status.needsAttention ? <StatusLabel size={15} tone="error" /> : undefined}
      onPress={onPress}
      selected={selected}
      subtitle={subtitle}
      subtitleTone={status.needsAttention ? 'danger' : 'default'}
      title={evaluator.name}
      trailing={
        score && mean !== null ? (
          <View style={styles.score}>
            <MiniLine values={score.scores} width={56} />
            <View style={styles.scoreFigures}>
              <Text style={[Type.monoValue, { color: colors.text }]}>{mean.toFixed(2)}</Text>
              {change === null ? null : (
                <Text style={[Type.mono, { color: dropped ? colors.danger : colors.textTertiary }]}>
                  {formatScoreChange(change)}
                </Text>
              )}
            </View>
          </View>
        ) : undefined
      }
      variant="flat"
    />
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { alignSelf: 'center', flexGrow: 1, width: '100%' },
  note: { paddingHorizontal: 20, paddingTop: 12 },
  score: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  scoreFigures: { alignItems: 'flex-end', minWidth: 52 },
});
