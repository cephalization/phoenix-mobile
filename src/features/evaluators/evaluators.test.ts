import { describe, expect, it } from 'vite-plus/test';

import { createMetricsWindow } from '@/features/metrics/window';
import { describeOperation } from '@/features/offline/outbox-describe';
import { isStorableDraft } from '@/features/offline/outbox-model';
import type { JsonObject } from '@/lib/json';

import {
  parseEvaluatorDetail,
  parseEvaluatorScores,
  parseProjectEvaluators,
  patchedEvaluator,
  type ProjectEvaluator,
} from './model';
import {
  describeEvaluatorStatus,
  formatSamplingRate,
  formatSeconds,
  isWaitDegraded,
  labelTraceFilter,
  primaryScore,
  scoreChange,
  sortEvaluators,
} from './status';

// 2026-12-07 18:40 UTC, in a UTC-7 zone.
const now = Date.parse('2026-12-07T18:40:00.000Z');
const window = createMetricsWindow('day', now, -420);
const lastBin = window.bins.length - 1;
const lastBinTime = new Date(window.bins[lastBin] ?? 0).toISOString();

function evaluatorNode(overrides: JsonObject = {}): JsonObject {
  return {
    id: 'UHJvamVjdEV2YWx1YXRvcjox',
    name: 'hallucination',
    enabled: true,
    tracingEnabled: true,
    samplingRate: 0.25,
    filterCondition: "span_kind == 'LLM'",
    evaluationTarget: 'SPAN',
    evaluationDelaySeconds: 0,
    traceProject: { id: 'UHJvamVjdDo5' },
    evaluator: { kind: 'DECISION', description: 'Flags unsupported claims.' },
    runSummary: {
      status: 'HEALTHY',
      lastRunAt: '2026-12-07T18:39:00.000Z',
      queuedCount: 3,
      runningCount: 1,
      oldestWaitingOrRetryingAt: '2026-12-07T18:39:30.000Z',
      allArrivalsDeclined: false,
      evaluatedCount: 120,
      failedCount: 2,
      clearedCount: 0,
      lastError: null,
    },
    failureSummary: {
      evaluatedCount: 90,
      failedCount: 2,
      failureRate: 2 / 92,
      lastFailedAt: '2026-12-07T12:00:00.000Z',
      lastError: 'timeout',
    },
    ...overrides,
  };
}

function listResponse(nodes: JsonObject[]): JsonObject {
  return {
    node: {
      evaluationQueue: {
        queuedCount: 7,
        runningCount: 2,
        oldestWaitingAt: '2026-12-07T18:20:00.000Z',
        addedPerMinute: 4.5,
        completedPerMinute: 4,
      },
      evaluationActivity: {
        evaluatedCount: 90,
        failedCount: 2,
        cost: 0.42,
        excludesUntracedEvaluators: true,
        groups: [
          { projectEvaluator: { id: 'UHJvamVjdEV2YWx1YXRvcjox' }, cost: 0.4 },
          { projectEvaluator: { id: 'other' }, cost: null },
        ],
        series: [
          {
            timestamp: lastBinTime,
            groups: [
              {
                projectEvaluator: { id: 'UHJvamVjdEV2YWx1YXRvcjox' },
                evaluatedCount: 5,
                failedCount: 1,
                cost: 0.25,
              },
              { projectEvaluator: { id: 'other' }, evaluatedCount: 2, failedCount: 0 },
            ],
          },
          {
            timestamp: '2020-01-01T00:00:00.000Z',
            groups: [{ evaluatedCount: 99, failedCount: 9 }],
          },
        ],
      },
    },
    projectEvaluators: { edges: nodes.map((node) => ({ node })) },
  };
}

function parsed(overrides: JsonObject = {}): ProjectEvaluator {
  const [evaluator] = parseProjectEvaluators(
    listResponse([evaluatorNode(overrides)]),
    window,
  ).evaluators;

  if (!evaluator) throw new Error('no evaluator parsed');

  return evaluator;
}

describe('parseProjectEvaluators', () => {
  it('reads the queue, totals, and settings', () => {
    const data = parseProjectEvaluators(listResponse([evaluatorNode()]), window);

    expect(data.queue).toEqual({
      queued: 7,
      running: 2,
      oldestWaitingAt: '2026-12-07T18:20:00.000Z',
      addedPerMinute: 4.5,
      completedPerMinute: 4,
    });
    expect(data.cost).toBe(0.42);
    expect(data.evaluators[0]).toMatchObject({
      name: 'hallucination',
      kind: 'DECISION',
      target: 'SPAN',
      samplingRate: 0.25,
      traceProjectId: 'UHJvamVjdDo5',
      sandboxUnavailable: false,
      run: { status: 'HEALTHY', queued: 3 },
      window: { evaluated: 90, failed: 2, lastError: 'timeout' },
    });
  });

  it('bins activity for the project and for each evaluator, dropping bins outside the window', () => {
    const data = parseProjectEvaluators(listResponse([evaluatorNode()]), window);

    expect(data.activity[lastBin]).toEqual({ evaluated: 7, failed: 1, cost: 0.25 });
    expect(data.activity.slice(0, lastBin).every((bin) => bin.evaluated === 0)).toBe(true);
    expect(data.activityByEvaluator['UHJvamVjdEV2YWx1YXRvcjox']?.[lastBin]).toEqual({
      evaluated: 5,
      failed: 1,
      cost: 0.25,
    });
  });

  it('reads each evaluator’s cost and whether untraced evaluators are missing from it', () => {
    const data = parseProjectEvaluators(listResponse([evaluatorNode()]), window);

    expect(data.costByEvaluator).toEqual({ UHJvamVjdEV2YWx1YXRvcjox: 0.4 });
    expect(data.costExcludesUntraced).toBe(true);
  });

  it('marks a code evaluator without a running sandbox', () => {
    expect(parsed({ evaluator: { kind: 'CODE', sandboxConfig: null } }).sandboxUnavailable).toBe(
      true,
    );
    expect(
      parsed({
        evaluator: { kind: 'CODE', sandboxConfig: { enabled: true, provider: { enabled: true } } },
      }).sandboxUnavailable,
    ).toBe(false);
  });

  it('refuses a response without the project', () => {
    expect(() => parseProjectEvaluators({ node: null }, window)).toThrow('no evaluators');
  });
});

describe('parseEvaluatorScores', () => {
  it('reads each annotation with its previous window and binned trend', () => {
    const scores = parseEvaluatorScores(
      {
        projectEvaluators: {
          edges: [
            {
              node: {
                id: 'e1',
                annotationScoreMetrics: [
                  {
                    annotationName: 'hallucination',
                    summary: {
                      count: 40,
                      meanScore: 0.8,
                      labelFractions: [{ label: 'factual', fraction: 0.8 }],
                    },
                    previousSummary: { meanScore: 0.9, labelFractions: [] },
                    series: [{ timestamp: lastBinTime, meanScore: 0.5 }],
                  },
                ],
              },
            },
          ],
        },
      },
      window,
    );

    const score = primaryScore({ name: 'hallucination' }, scores.e1);

    expect(score?.mean).toBe(0.8);
    expect(score?.scores[lastBin]).toBe(0.5);
    expect(score?.labels).toEqual([{ label: 'factual', fraction: 0.8 }]);
    expect(score && scoreChange(score)).toBeCloseTo(-0.1);
  });
});

describe('parseEvaluatorDetail', () => {
  it('prefers exact score counts and falls back to the histogram', () => {
    const exact = parseEvaluatorDetail({
      distribution: {
        evaluatedCount: 5,
        scoreValueCounts: [
          { score: 0, count: 2 },
          { score: 1, count: 3 },
        ],
      },
    });

    expect(exact.distribution.bins).toEqual([
      { from: 0, to: 0, count: 2 },
      { from: 1, to: 1, count: 3 },
    ]);

    const histogram = parseEvaluatorDetail({
      lag: { p50Seconds: 4, p95Seconds: 30 },
      distribution: { scoreBinCounts: [1, 2], scoreBinEdges: [0, 0.5, 1] },
    });

    expect(histogram.lag).toEqual({ p50: 4, p95: 30 });
    expect(histogram.distribution.bins).toEqual([
      { from: 0, to: 0.5, count: 1 },
      { from: 0.5, to: 1, count: 2 },
    ]);
  });

  it('refuses a missing evaluator', () => {
    expect(() => parseEvaluatorDetail(null)).toThrow('no longer has this evaluator');
  });
});

describe('describeEvaluatorStatus', () => {
  it('shows the last error for a failing evaluator', () => {
    const status = describeEvaluatorStatus(
      parsed({ runSummary: { status: 'ERROR', lastError: '401 invalid api key' } }),
      now,
    );

    expect(status).toMatchObject({
      label: 'Error',
      tone: 'error',
      explanation: '401 invalid api key',
      needsAttention: true,
    });
  });

  it('tells a missing sandbox apart from a failed evaluation', () => {
    const status = describeEvaluatorStatus(
      parsed({ evaluator: { kind: 'CODE', sandboxConfig: null }, runSummary: { status: 'ERROR' } }),
      now,
    );

    expect(status.label).toBe('Blocked');
  });

  it('says how long a degraded evaluator has waited', () => {
    const status = describeEvaluatorStatus(
      parsed({
        runSummary: { status: 'DEGRADED', oldestWaitingOrRetryingAt: '2026-12-07T18:15:00.000Z' },
      }),
      now,
    );

    expect(status.explanation).toBe('Its next evaluation has waited 25m.');
    expect(status.needsAttention).toBe(true);
  });

  it('explains why nothing ran', () => {
    expect(
      describeEvaluatorStatus(
        parsed({ samplingRate: 0, runSummary: { status: 'NEVER_RUN', allArrivalsDeclined: true } }),
        now,
      ),
    ).toMatchObject({
      label: 'No matches',
      explanation: 'Sampling is 0%, so no spans are evaluated.',
    });

    expect(
      describeEvaluatorStatus(parsed({ runSummary: { status: 'NEVER_RUN' } }), now).label,
    ).toBe('Never ran');
  });
});

describe('evaluator formatting', () => {
  it('orders problems first, then by name, with disabled last', () => {
    const order = sortEvaluators([
      parsed({ name: 'b', runSummary: { status: 'HEALTHY' } }),
      parsed({ name: 'off', runSummary: { status: 'DISABLED' } }),
      parsed({ name: 'a', runSummary: { status: 'HEALTHY' } }),
      parsed({ name: 'slow', runSummary: { status: 'DEGRADED' } }),
      parsed({ name: 'broken', runSummary: { status: 'ERROR' } }),
    ]).map((evaluator) => evaluator.name);

    expect(order).toEqual(['broken', 'slow', 'a', 'b', 'off']);
  });

  it('formats rates, durations, and the degraded line', () => {
    expect(formatSamplingRate(0.25)).toBe('25%');
    expect(formatSamplingRate(0.005)).toBe('0.5%');
    expect(formatSeconds(300)).toBe('5m');
    expect(formatSeconds(12)).toBe('12s');
    expect(isWaitDegraded('2026-12-07T18:20:00.000Z', now)).toBe(true);
    expect(isWaitDegraded('2026-12-07T18:35:00.000Z', now)).toBe(false);
    expect(isWaitDegraded(null, now)).toBe(false);
  });

  it('quotes a label into a trace filter', () => {
    expect(labelTraceFilter('tone', "it's rude")).toBe(
      "trace_annotations['tone'].label == 'it\\'s rude'",
    );
  });
});

describe('evaluator patches', () => {
  it('shows a patch at once: off reads as disabled, on starts over', () => {
    const off = patchedEvaluator(parsed(), { enabled: false });

    expect(off.enabled).toBe(false);
    expect(off.run.status).toBe('DISABLED');

    const on = patchedEvaluator(off, { enabled: true, sampling_rate: 0.5 });

    expect(on.run.status).toBe('NEVER_RUN');
    expect(on.samplingRate).toBe(0.5);
  });

  it('queues and describes a patch', () => {
    const draft = {
      instanceId: 'instance',
      kind: 'patchProjectEvaluator',
      projectId: 'project',
      payload: { evaluatorId: 'e1', name: 'hallucination', patch: { enabled: false } },
    } as const;

    expect(isStorableDraft(draft)).toBe(true);
    expect(
      describeOperation({ ...draft, id: 'op', createdAt: 0, attempts: 0, status: 'queued' }),
    ).toBe('Turn off · hallucination');
  });
});
