import { authenticatedFetch } from '@/features/auth/session';
import type { MetricsWindow } from '@/features/metrics/window';
import { isJsonNumber, isJsonObject, isJsonString, type JsonValue } from '@/lib/json';
import { PhoenixGraphQLError, phoenixGraphQL } from '@/lib/phoenix-graphql';
import type { PhoenixInstance } from '@/types/instance';

import {
  type EvaluatorDetail,
  type EvaluatorPatch,
  type EvaluatorScores,
  parseEvaluatorDetail,
  parseEvaluatorScores,
  parseProjectEvaluators,
  type ProjectEvaluators,
} from './model';

export { patchedEvaluator } from './model';

export type {
  EvaluationBin,
  EvaluationQueue,
  EvaluationTarget,
  EvaluatorDetail,
  EvaluatorKind,
  EvaluatorPatch,
  EvaluatorRun,
  EvaluatorRunStatus,
  EvaluatorScore,
  EvaluatorScores,
  ProjectEvaluator,
  ProjectEvaluators,
} from './model';

/** A page of evaluators; a project rarely binds more than a handful. */
const EvaluatorPageSize = 100;

const SUPPORT_QUERY = `query EvaluatorsSupportQuery { evaluationQueue { status } }`;

/**
 * Settings, run state, and the window's completions. Scores are a separate
 * request: Phoenix's own page defers them because the aggregate can be slow,
 * and the list should not wait for it.
 */
const PROJECT_EVALUATORS_QUERY = `
  query ProjectEvaluatorsQuery($id: ID!, $range: TimeRange!, $bins: TimeBinConfig!, $first: Int!) {
    node(id: $id) {
      ... on Project {
        evaluationQueue {
          queuedCount
          runningCount
          oldestWaitingAt
          addedPerMinute
          completedPerMinute
        }
        evaluationActivity(timeRange: $range, timeBinConfig: $bins) {
          evaluatedCount
          failedCount
          cost
          excludesUntracedEvaluators
          groups { projectEvaluator { id } cost }
          series {
            timestamp
            groups { projectEvaluator { id } evaluatedCount failedCount cost }
          }
        }
      }
    }
    projectEvaluators(first: $first, projectId: $id) {
      edges {
        node {
          id
          name
          enabled
          tracingEnabled
          samplingRate
          filterCondition
          evaluationTarget
          evaluationDelaySeconds
          traceProject { id }
          evaluator {
            kind
            description
            ... on CodeEvaluator { sandboxConfig { enabled provider { enabled } } }
          }
          runSummary {
            status
            lastRunAt
            queuedCount
            runningCount
            oldestWaitingOrRetryingAt
            allArrivalsDeclined
            evaluatedCount
            failedCount
            clearedCount
            lastError
          }
          failureSummary(timeRange: $range) {
            evaluatedCount
            failedCount
            failureRate
            lastFailedAt
            lastError
          }
        }
      }
    }
  }
`;

const EVALUATOR_SCORES_QUERY = `
  query ProjectEvaluatorScoresQuery($id: ID!, $range: TimeRange!, $bins: TimeBinConfig!, $first: Int!) {
    projectEvaluators(first: $first, projectId: $id) {
      edges {
        node {
          id
          annotationScoreMetrics(timeRange: $range, timeBinConfig: $bins) {
            annotationName
            summary { count meanScore labelFractions { label fraction } }
            previousSummary { meanScore labelFractions { label fraction } }
            series { timestamp meanScore }
          }
        }
      }
    }
  }
`;

const EVALUATOR_DETAIL_QUERY = `
  query ProjectEvaluatorDetailQuery($id: ID!, $range: TimeRange!) {
    node(id: $id) {
      ... on ProjectEvaluator {
        lag(timeRange: $range) { p50Seconds p95Seconds }
        evaluationLoad { evaluationCount meanEvaluationSeconds shareOfEvaluationTime }
        costSummary(timeRange: $range) { total { cost } }
        tracedEvaluationCount(timeRange: $range)
        distribution(timeRange: $range) {
          evaluatedCount
          refusedCount
          meanScore
          threshold
          scoreBinCounts
          scoreBinEdges
          scoreValueCounts { score count }
          labelCounts { label score count }
        }
      }
    }
  }
`;

const CLEAR_EVALUATOR_QUEUE_MUTATION = `
  mutation ClearEvaluatorQueueMutation($id: ID!) {
    clearProjectEvaluatorQueuedEvaluations(input: { projectEvaluatorId: $id }) { clearedCount }
  }
`;

const CLEAR_PROJECT_QUEUE_MUTATION = `
  mutation ClearProjectQueueMutation($id: ID!) {
    clearProjectQueuedEvaluations(input: { projectId: $id }) { clearedCount }
  }
`;

/**
 * Whether the server has project evaluators. Asked of the schema rather than
 * read from the version: the feature shipped from a long-lived branch whose
 * builds reported the version before it. A server without the field answers
 * with a validation error, which is a "no"; anything else is a failed request.
 */
export async function fetchEvaluatorsSupported(
  instance: PhoenixInstance,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    await phoenixGraphQL(instance, SUPPORT_QUERY, { signal });

    return true;
  } catch (error) {
    if (error instanceof PhoenixGraphQLError && /Cannot query field/i.test(error.message)) {
      return false;
    }

    throw error;
  }
}

export async function fetchProjectEvaluators(
  instance: PhoenixInstance,
  projectId: string,
  window: MetricsWindow,
  signal?: AbortSignal,
): Promise<ProjectEvaluators> {
  const data = await phoenixGraphQL(instance, PROJECT_EVALUATORS_QUERY, {
    signal,
    timeoutMs: 20_000,
    variables: { id: projectId, first: EvaluatorPageSize, ...windowVariables(window) },
  });

  return parseProjectEvaluators(data, window);
}

export async function fetchEvaluatorScores(
  instance: PhoenixInstance,
  projectId: string,
  window: MetricsWindow,
  signal?: AbortSignal,
): Promise<EvaluatorScores> {
  const data = await phoenixGraphQL(instance, EVALUATOR_SCORES_QUERY, {
    signal,
    timeoutMs: 45_000,
    variables: { id: projectId, first: EvaluatorPageSize, ...windowVariables(window) },
  });

  return parseEvaluatorScores(data, window);
}

export async function fetchEvaluatorDetail(
  instance: PhoenixInstance,
  evaluatorId: string,
  window: MetricsWindow,
  signal?: AbortSignal,
): Promise<EvaluatorDetail> {
  const data = await phoenixGraphQL(instance, EVALUATOR_DETAIL_QUERY, {
    signal,
    timeoutMs: 30_000,
    variables: { id: evaluatorId, range: windowVariables(window).range },
  });

  return parseEvaluatorDetail(data.node);
}

/**
 * Each evaluator's model cost from the start of its own period until now, in
 * one request. Null where the cost is not measured (tracing off, or no model
 * calls) or the evaluator is gone.
 */
export async function fetchEvaluatorCosts(
  instance: PhoenixInstance,
  requests: readonly { evaluatorId: string; since: number }[],
  now: number,
  signal?: AbortSignal,
): Promise<(number | null)[]> {
  if (requests.length === 0) return [];

  const declarations = requests.map((_, index) => `$e${index}: ID!, $r${index}: TimeRange!`);

  const selections = requests.map(
    (_, index) =>
      `e${index}: node(id: $e${index}) { ... on ProjectEvaluator { costSummary(timeRange: $r${index}) { total { cost } } } }`,
  );

  const end = new Date(now).toISOString();

  const variables = Object.fromEntries(
    requests.flatMap((request, index) => [
      [`e${index}`, request.evaluatorId],
      [`r${index}`, { start: new Date(request.since).toISOString(), end }],
    ]),
  );

  const data = await phoenixGraphQL(
    instance,
    `query EvaluatorCostsQuery(${declarations.join(', ')}) { ${selections.join('\n')} }`,
    { signal, timeoutMs: 30_000, variables },
  );

  return requests.map((_, index) => {
    const node = data[`e${index}`];

    const total =
      isJsonObject(node) && isJsonObject(node.costSummary) && isJsonObject(node.costSummary.total)
        ? node.costSummary.total
        : null;

    return total && isJsonNumber(total.cost) ? total.cost : null;
  });
}

/** Removes an evaluator's queued evaluations that are not running; returns how many. */
export async function clearEvaluatorQueue(
  instance: PhoenixInstance,
  evaluatorId: string,
): Promise<number> {
  const data = await phoenixGraphQL(instance, CLEAR_EVALUATOR_QUEUE_MUTATION, {
    timeoutMs: 30_000,
    variables: { id: evaluatorId },
  });

  return clearedCount(data.clearProjectEvaluatorQueuedEvaluations);
}

/** Removes every queued evaluation of a project's evaluators; returns how many. */
export async function clearProjectQueue(
  instance: PhoenixInstance,
  projectId: string,
): Promise<number> {
  const data = await phoenixGraphQL(instance, CLEAR_PROJECT_QUEUE_MUTATION, {
    timeoutMs: 30_000,
    variables: { id: projectId },
  });

  return clearedCount(data.clearProjectQueuedEvaluations);
}

export class EvaluatorApiError extends Error {
  override name = 'EvaluatorApiError';
}

/**
 * Patches a project evaluator's settings through the REST API, the write path
 * Phoenix's UI and CLI share: enabling restarts the evaluator at now, and a
 * span evaluator's new sampling rate applies to spans that arrive afterwards.
 */
export async function patchProjectEvaluator(
  instance: PhoenixInstance,
  evaluatorId: string,
  patch: EvaluatorPatch,
): Promise<void> {
  const body: EvaluatorPatch = {};

  if (patch.enabled !== undefined) body.enabled = patch.enabled;

  if (patch.sampling_rate !== undefined) body.sampling_rate = patch.sampling_rate;

  if (patch.tracing_enabled !== undefined) body.tracing_enabled = patch.tracing_enabled;

  const response = await authenticatedFetch(
    instance,
    `${instance.baseUrl.replace(/\/+$/, '')}/v1/project_evaluators/${encodeURIComponent(evaluatorId)}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    true,
  );

  if (response.ok) return;

  // "<what>: <status> <detail>" is the shape the outbox reads a status from.
  throw new EvaluatorApiError(
    `Update evaluator: ${response.status} ${await problemDetail(response)}`,
  );
}

/** The `detail` of Phoenix's problem-details error body, or the status text. */
async function problemDetail(response: Response): Promise<string> {
  try {
    const body: JsonValue = await response.json();

    if (isJsonObject(body) && isJsonString(body.detail)) return body.detail;
  } catch {
    // Not JSON: fall through to the status text.
  }

  return response.statusText || 'Phoenix rejected the change.';
}

function clearedCount(payload: JsonValue | undefined): number {
  return isJsonObject(payload) && isJsonNumber(payload.clearedCount) ? payload.clearedCount : 0;
}

function windowVariables(window: MetricsWindow) {
  return {
    range: {
      start: new Date(window.start).toISOString(),
      end: new Date(window.end).toISOString(),
    },
    bins: { scale: window.scale, utcOffsetMinutes: window.utcOffsetMinutes },
  };
}
