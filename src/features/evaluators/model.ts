import { binIndex, type MetricsWindow } from '@/features/metrics/window';
import {
  isJsonArray,
  isJsonBoolean,
  isJsonNumber,
  isJsonObject,
  isJsonString,
  type JsonObject,
  type JsonValue,
} from '@/lib/json';

/**
 * Project evaluators ("online evals") run an evaluator over a project's live
 * spans, traces, or sessions and write the results as annotations. Phoenix
 * exposes their run state, queue, and scores over GraphQL only; the binding's
 * settings can also be patched over REST. The vocabulary here follows
 * Phoenix's own: an evaluation is one evaluator applied to one target.
 */
export const EvaluationTargets = ['SPAN', 'TRACE', 'SESSION'] as const;

export type EvaluationTarget = (typeof EvaluationTargets)[number];

export const EvaluatorKinds = ['LLM', 'CODE', 'BUILTIN', 'DECISION'] as const;

export type EvaluatorKind = (typeof EvaluatorKinds)[number];

export const EvaluatorRunStatuses = [
  'NEVER_RUN',
  'STARTING',
  'HEALTHY',
  'ERROR',
  'DEGRADED',
  'DISABLED',
] as const;

export type EvaluatorRunStatus = (typeof EvaluatorRunStatuses)[number];

/** Whether an evaluator's scheduled work is completing, from its own evaluations only. */
export type EvaluatorRun = {
  status: EvaluatorRunStatus;
  lastRunAt: string | null;
  /** Queued or running, including ones awaiting a retry. Stops at 1,000,000. */
  queued: number;
  running: number;
  oldestWaitingAt: string | null;
  /** Never ran because everything since its settings changed was filtered or sampled out. */
  allArrivalsDeclined: boolean;
  evaluated: number;
  failed: number;
  cleared: number;
  lastError: string | null;
};

/** Completions inside the window the screen shows. */
export type EvaluatorWindow = {
  evaluated: number;
  failed: number;
  /** Share of completed evaluations that failed; null when none completed. */
  failureRate: number | null;
  lastFailedAt: string | null;
  lastError: string | null;
};

export type ProjectEvaluator = {
  id: string;
  name: string;
  kind: EvaluatorKind;
  description: string | null;
  target: EvaluationTarget;
  enabled: boolean;
  tracingEnabled: boolean;
  /** 0 to 1: the share of matching targets evaluated. */
  samplingRate: number;
  filterCondition: string;
  /** Quiet period before a trace or session is evaluated; 0 for spans. */
  evaluationDelaySeconds: number;
  /** The project holding this evaluator's own traces. */
  traceProjectId: string | null;
  /** A code evaluator whose sandbox was removed or turned off cannot run. */
  sandboxUnavailable: boolean;
  run: EvaluatorRun;
  window: EvaluatorWindow;
};

/** One project's share of the server's evaluation queue. Rates cover the last hour. */
export type EvaluationQueue = {
  queued: number;
  running: number;
  oldestWaitingAt: string | null;
  addedPerMinute: number;
  completedPerMinute: number;
};

/** A time bin's completions and the model cost of the evaluations traced in it. */
export type EvaluationBin = { evaluated: number; failed: number; cost: number };

export type ProjectEvaluators = {
  queue: EvaluationQueue;
  evaluated: number;
  failed: number;
  /** Model cost of traced evaluations in the window; null when none was measured. */
  cost: number | null;
  /** An enabled evaluator has tracing off, so its evaluations are missing from the cost. */
  costExcludesUntraced: boolean;
  /** The window's cost for each evaluator, by evaluator id; absent where none was measured. */
  costByEvaluator: Record<string, number>;
  /** Completions per bin, across every evaluator. */
  activity: EvaluationBin[];
  /** Completions per bin for each evaluator, by evaluator id. */
  activityByEvaluator: Record<string, EvaluationBin[]>;
  evaluators: ProjectEvaluator[];
};

export type LabelShare = { label: string; fraction: number };

/** One annotation an evaluator writes: its mean, the window before, and its trend. */
export type EvaluatorScore = {
  annotationName: string;
  mean: number | null;
  previousMean: number | null;
  /** Annotated targets in the window. */
  count: number;
  /** Mean score per bin; null where nothing was scored. */
  scores: (number | null)[];
  labels: LabelShare[];
  previousLabels: LabelShare[];
};

/** Scores by evaluator id. An object, not a Map: the offline cache stores JSON. */
export type EvaluatorScores = Record<string, EvaluatorScore[]>;

export type DistributionLabel = { label: string; count: number; score: number | null };

export type DistributionBin = { from: number; to: number; count: number };

export type EvaluatorDetail = {
  /** Seconds from queued to result, for evaluations completed in the window. */
  lag: { p50: number; p95: number } | null;
  /** The last hour's rate, mean time, and share of the server's evaluation time. */
  load: { count: number; meanSeconds: number | null; share: number | null };
  cost: number | null;
  tracedCount: number | null;
  distribution: {
    evaluated: number;
    refused: number;
    mean: number | null;
    threshold: number | null;
    labels: DistributionLabel[];
    bins: DistributionBin[];
  };
};

/**
 * The settings of a project evaluator that can change without touching its
 * definition. Keys are Phoenix's REST field names, so a queued patch replays
 * as it was built.
 */
export type EvaluatorPatch = {
  enabled?: boolean;
  sampling_rate?: number;
  tracing_enabled?: boolean;
};

/** The evaluator as the patch leaves it, until the server's copy arrives. */
export function patchedEvaluator(
  evaluator: ProjectEvaluator,
  patch: EvaluatorPatch,
): ProjectEvaluator {
  const enabled = patch.enabled ?? evaluator.enabled;

  const status = !enabled
    ? 'DISABLED'
    : evaluator.run.status === 'DISABLED'
      ? // Enabling starts it over at now, with nothing queued.
        'NEVER_RUN'
      : evaluator.run.status;

  return {
    ...evaluator,
    enabled,
    samplingRate: patch.sampling_rate ?? evaluator.samplingRate,
    tracingEnabled: patch.tracing_enabled ?? evaluator.tracingEnabled,
    run: {
      ...evaluator.run,
      status,
      allArrivalsDeclined: status === evaluator.run.status && evaluator.run.allArrivalsDeclined,
    },
  };
}

export function parseProjectEvaluators(data: JsonObject, window: MetricsWindow): ProjectEvaluators {
  const project = data.node;

  if (!isJsonObject(project)) throw new Error('Phoenix returned no evaluators for this project.');

  const queue = isJsonObject(project.evaluationQueue) ? project.evaluationQueue : {};
  const totals = isJsonObject(project.evaluationActivity) ? project.evaluationActivity : {};
  const activity: EvaluationBin[] = emptyBins(window);
  const activityByEvaluator: Record<string, EvaluationBin[]> = {};

  for (const bin of objects(totals.series)) {
    const index = timestampIndex(window, bin.timestamp);

    if (index < 0) continue;

    for (const group of objects(bin.groups)) {
      const evaluated = numberOrZero(group.evaluatedCount);
      const failed = numberOrZero(group.failedCount);
      const cost = numberOrZero(group.cost);
      const total = activity[index];

      if (total) activity[index] = sumBins(total, { evaluated, failed, cost });

      const evaluatorId = isJsonObject(group.projectEvaluator) ? group.projectEvaluator.id : null;

      if (!isJsonString(evaluatorId)) continue;
      const bins = (activityByEvaluator[evaluatorId] ??= emptyBins(window));
      const own = bins[index];

      if (own) bins[index] = sumBins(own, { evaluated, failed, cost });
    }
  }

  const connection = isJsonObject(data.projectEvaluators) ? data.projectEvaluators : {};

  return {
    queue: {
      queued: numberOrZero(queue.queuedCount),
      running: numberOrZero(queue.runningCount),
      oldestWaitingAt: stringOrNull(queue.oldestWaitingAt),
      addedPerMinute: numberOrZero(queue.addedPerMinute),
      completedPerMinute: numberOrZero(queue.completedPerMinute),
    },
    evaluated: numberOrZero(totals.evaluatedCount),
    failed: numberOrZero(totals.failedCount),
    cost: numberOrNull(totals.cost),
    costExcludesUntraced: totals.excludesUntracedEvaluators === true,
    costByEvaluator: Object.fromEntries(
      objects(totals.groups).flatMap((group) => {
        const evaluatorId = isJsonObject(group.projectEvaluator) ? group.projectEvaluator.id : null;

        return isJsonString(evaluatorId) && isJsonNumber(group.cost)
          ? [[evaluatorId, group.cost]]
          : [];
      }),
    ),
    activity,
    activityByEvaluator,
    evaluators: objects(connection.edges).flatMap((edge) => {
      const evaluator = parseProjectEvaluator(edge.node);

      return evaluator ? [evaluator] : [];
    }),
  };
}

function parseProjectEvaluator(node: JsonValue | undefined): ProjectEvaluator | null {
  if (!isJsonObject(node) || !isJsonString(node.id) || !isJsonString(node.name)) return null;

  const definition = isJsonObject(node.evaluator) ? node.evaluator : {};
  const kind = oneOf(EvaluatorKinds, definition.kind) ?? 'LLM';
  const run = isJsonObject(node.runSummary) ? node.runSummary : {};
  const failures = isJsonObject(node.failureSummary) ? node.failureSummary : {};
  const sandbox = definition.sandboxConfig;

  const sandboxRuns =
    isJsonObject(sandbox) &&
    sandbox.enabled === true &&
    isJsonObject(sandbox.provider) &&
    sandbox.provider.enabled === true;

  return {
    id: node.id,
    name: node.name,
    kind,
    description: stringOrNull(definition.description),
    target: oneOf(EvaluationTargets, node.evaluationTarget) ?? 'SPAN',
    enabled: isJsonBoolean(node.enabled) ? node.enabled : true,
    tracingEnabled: isJsonBoolean(node.tracingEnabled) ? node.tracingEnabled : true,
    samplingRate: isJsonNumber(node.samplingRate) ? node.samplingRate : 1,
    filterCondition: isJsonString(node.filterCondition) ? node.filterCondition : '',
    evaluationDelaySeconds: numberOrZero(node.evaluationDelaySeconds),
    traceProjectId:
      isJsonObject(node.traceProject) && isJsonString(node.traceProject.id)
        ? node.traceProject.id
        : null,
    sandboxUnavailable: kind === 'CODE' && !sandboxRuns,
    run: {
      status: oneOf(EvaluatorRunStatuses, run.status) ?? 'NEVER_RUN',
      lastRunAt: stringOrNull(run.lastRunAt),
      queued: numberOrZero(run.queuedCount),
      running: numberOrZero(run.runningCount),
      oldestWaitingAt: stringOrNull(run.oldestWaitingOrRetryingAt),
      allArrivalsDeclined: run.allArrivalsDeclined === true,
      evaluated: numberOrZero(run.evaluatedCount),
      failed: numberOrZero(run.failedCount),
      cleared: numberOrZero(run.clearedCount),
      lastError: stringOrNull(run.lastError),
    },
    window: {
      evaluated: numberOrZero(failures.evaluatedCount),
      failed: numberOrZero(failures.failedCount),
      failureRate: numberOrNull(failures.failureRate),
      lastFailedAt: stringOrNull(failures.lastFailedAt),
      lastError: stringOrNull(failures.lastError),
    },
  };
}

export function parseEvaluatorScores(data: JsonObject, window: MetricsWindow): EvaluatorScores {
  const connection = isJsonObject(data.projectEvaluators) ? data.projectEvaluators : {};

  return Object.fromEntries(
    objects(connection.edges).flatMap((edge) => {
      const node = edge.node;

      return isJsonObject(node) && isJsonString(node.id)
        ? [[node.id, annotationScores(node.annotationScoreMetrics, window)] as const]
        : [];
    }),
  );
}

function annotationScores(
  metricsList: JsonValue | undefined,
  window: MetricsWindow,
): EvaluatorScore[] {
  return objects(metricsList).flatMap((metrics) => {
    if (!isJsonString(metrics.annotationName)) return [];

    const summary = isJsonObject(metrics.summary) ? metrics.summary : {};
    const previous = isJsonObject(metrics.previousSummary) ? metrics.previousSummary : {};
    const binned: (number | null)[] = window.bins.map(() => null);

    for (const bin of objects(metrics.series)) {
      const index = timestampIndex(window, bin.timestamp);

      if (index >= 0) binned[index] = numberOrNull(bin.meanScore);
    }

    return [
      {
        annotationName: metrics.annotationName,
        mean: numberOrNull(summary.meanScore),
        previousMean: numberOrNull(previous.meanScore),
        count: numberOrZero(summary.count),
        scores: binned,
        labels: labelShares(summary.labelFractions),
        previousLabels: labelShares(previous.labelFractions),
      },
    ];
  });
}

export function parseEvaluatorDetail(node: JsonValue | undefined): EvaluatorDetail {
  if (!isJsonObject(node)) throw new Error('Phoenix no longer has this evaluator.');

  const lag = isJsonObject(node.lag) ? node.lag : null;
  const load = isJsonObject(node.evaluationLoad) ? node.evaluationLoad : {};
  const distribution = isJsonObject(node.distribution) ? node.distribution : {};

  const total =
    isJsonObject(node.costSummary) && isJsonObject(node.costSummary.total)
      ? node.costSummary.total
      : {};

  return {
    lag:
      lag && isJsonNumber(lag.p50Seconds) && isJsonNumber(lag.p95Seconds)
        ? { p50: lag.p50Seconds, p95: lag.p95Seconds }
        : null,
    load: {
      count: numberOrZero(load.evaluationCount),
      meanSeconds: numberOrNull(load.meanEvaluationSeconds),
      share: numberOrNull(load.shareOfEvaluationTime),
    },
    cost: numberOrNull(total.cost),
    tracedCount: numberOrNull(node.tracedEvaluationCount),
    distribution: {
      evaluated: numberOrZero(distribution.evaluatedCount),
      refused: numberOrZero(distribution.refusedCount),
      mean: numberOrNull(distribution.meanScore),
      threshold: numberOrNull(distribution.threshold),
      labels: objects(distribution.labelCounts).flatMap((entry) =>
        isJsonString(entry.label)
          ? [
              {
                label: entry.label,
                count: numberOrZero(entry.count),
                score: numberOrNull(entry.score),
              },
            ]
          : [],
      ),
      bins: distributionBins(distribution),
    },
  };
}

/**
 * Phoenix sends either exact score counts (few distinct scores) or a
 * histogram with one more edge than counts. Both become bins; an exact score
 * is a bin of no width.
 */
function distributionBins(distribution: JsonObject): DistributionBin[] {
  const exact = objects(distribution.scoreValueCounts).flatMap((entry) =>
    isJsonNumber(entry.score)
      ? [{ from: entry.score, to: entry.score, count: numberOrZero(entry.count) }]
      : [],
  );

  if (exact.length > 0) return exact;

  const counts = isJsonArray(distribution.scoreBinCounts) ? distribution.scoreBinCounts : [];
  const edges = isJsonArray(distribution.scoreBinEdges) ? distribution.scoreBinEdges : [];

  return counts.flatMap((count, index) => {
    const from = edges[index];
    const to = edges[index + 1];

    return isJsonNumber(count) && isJsonNumber(from) && isJsonNumber(to)
      ? [{ from, to, count }]
      : [];
  });
}

function labelShares(fractions: JsonValue | undefined): LabelShare[] {
  return objects(fractions).flatMap((entry) =>
    isJsonString(entry.label) && isJsonNumber(entry.fraction)
      ? [{ label: entry.label, fraction: entry.fraction }]
      : [],
  );
}

function emptyBins(window: MetricsWindow): EvaluationBin[] {
  return window.bins.map(() => ({ evaluated: 0, failed: 0, cost: 0 }));
}

function sumBins(a: EvaluationBin, b: EvaluationBin): EvaluationBin {
  return {
    evaluated: a.evaluated + b.evaluated,
    failed: a.failed + b.failed,
    cost: a.cost + b.cost,
  };
}

function timestampIndex(window: MetricsWindow, timestamp: JsonValue | undefined) {
  if (!isJsonString(timestamp)) return -1;
  const time = Date.parse(timestamp);

  return Number.isNaN(time) ? -1 : binIndex(window, time);
}

function objects(value: JsonValue | undefined): JsonObject[] {
  return isJsonArray(value) ? value.filter(isJsonObject) : [];
}

function oneOf<T extends string>(values: readonly T[], value: JsonValue | undefined): T | null {
  return values.find((candidate) => candidate === value) ?? null;
}

function stringOrNull(value: JsonValue | undefined): string | null {
  return isJsonString(value) ? value : null;
}

function numberOrNull(value: JsonValue | undefined): number | null {
  return isJsonNumber(value) ? value : null;
}

function numberOrZero(value: JsonValue | undefined): number {
  return isJsonNumber(value) ? value : 0;
}
