import type { StatusTone } from '@/components/ui/status-label';
import { formatCompactNumber } from '@/lib/format';
import { unreachable } from '@/lib/unreachable';

import type { EvaluationTarget, EvaluatorKind, EvaluatorScore, ProjectEvaluator } from './model';

/** Phoenix counts a queue exactly up to this, then reports the cap. */
const QueueCountCap = 1_000_000;

/** Phoenix marks a queue degraded once its oldest waiting evaluation is this old. */
export const DegradedWaitMs = 10 * 60_000;

/** A mean that moved this far against the previous window earns `danger`. */
export const ScoreDropThreshold = 0.05;

export type EvaluatorStatus = {
  label: string;
  tone: StatusTone;
  /** Why it is in this state, for states whose label does not say. */
  explanation: string | null;
  /** Error, blocked, or degraded: the states someone should look at. */
  needsAttention: boolean;
};

/**
 * The one status a row reports, as the server derives it. Phoenix reports a
 * code evaluator without a usable sandbox as ERROR; "Blocked" tells that
 * apart from an evaluation that failed.
 */
export function describeEvaluatorStatus(
  evaluator: Pick<
    ProjectEvaluator,
    'filterCondition' | 'run' | 'samplingRate' | 'sandboxUnavailable' | 'target'
  >,
  now: number = Date.now(),
): EvaluatorStatus {
  const { run } = evaluator;

  switch (run.status) {
    case 'DISABLED':
      return { label: 'Off', tone: 'neutral', explanation: null, needsAttention: false };

    case 'ERROR':
      return evaluator.sandboxUnavailable
        ? {
            label: 'Blocked',
            tone: 'error',
            explanation: 'Its sandbox is turned off or was removed.',
            needsAttention: true,
          }
        : {
            label: 'Error',
            tone: 'error',
            explanation: run.lastError ?? 'Its last evaluation failed.',
            needsAttention: true,
          };

    case 'DEGRADED':
      return {
        label: 'Degraded',
        tone: 'error',
        explanation: `Its next evaluation has waited ${formatWait(run.oldestWaitingAt, now) ?? 'over 10m'}.`,
        needsAttention: true,
      };

    case 'HEALTHY':
      return { label: 'Healthy', tone: 'ok', explanation: null, needsAttention: false };

    case 'STARTING': {
      const waited = formatWait(run.oldestWaitingAt, now);

      return {
        label: 'Starting',
        tone: 'pending',
        explanation: `${formatQueueCount(run.queued)} queued, none finished yet${waited ? `. Oldest waited ${waited}` : ''}.`,
        needsAttention: false,
      };
    }

    case 'NEVER_RUN':
      return run.allArrivalsDeclined
        ? {
            label: 'No matches',
            tone: 'neutral',
            explanation: explainNoMatches(evaluator),
            needsAttention: false,
          }
        : {
            label: 'Never ran',
            tone: 'neutral',
            explanation: `No ${targetNoun(evaluator.target, 2)} have arrived since it was turned on.`,
            needsAttention: false,
          };

    default:
      return unreachable(run.status);
  }
}

function explainNoMatches(
  evaluator: Pick<ProjectEvaluator, 'filterCondition' | 'samplingRate' | 'target'>,
): string {
  const targets = targetNoun(evaluator.target, 2);

  if (evaluator.samplingRate === 0) return `Sampling is 0%, so no ${targets} are evaluated.`;

  return evaluator.filterCondition.trim()
    ? `Every ${targetNoun(evaluator.target, 1)} that arrived was outside its filter or not sampled.`
    : `Every ${targetNoun(evaluator.target, 1)} that arrived was not sampled.`;
}

/** Problems first, then by name, so the list opens on what needs a look. */
export function sortEvaluators<T extends Pick<ProjectEvaluator, 'name' | 'run'>>(
  evaluators: readonly T[],
): T[] {
  return [...evaluators].sort(
    (a, b) => statusRank(a) - statusRank(b) || a.name.localeCompare(b.name),
  );
}

function statusRank(evaluator: Pick<ProjectEvaluator, 'run'>): number {
  switch (evaluator.run.status) {
    case 'ERROR':
      return 0;

    case 'DEGRADED':
      return 1;

    case 'STARTING':
    case 'HEALTHY':
      return 2;

    case 'NEVER_RUN':
      return 3;

    case 'DISABLED':
      return 4;

    default:
      return unreachable(evaluator.run.status);
  }
}

/**
 * The score a row leads with: the annotation named after the evaluator, or
 * its first output. An evaluator with several outputs writes
 * `<name>.<output>` annotations.
 */
export function primaryScore(
  evaluator: Pick<ProjectEvaluator, 'name'>,
  scores: readonly EvaluatorScore[] | undefined,
): EvaluatorScore | null {
  if (!scores || scores.length === 0) return null;

  return scores.find((score) => score.annotationName === evaluator.name) ?? scores[0] ?? null;
}

/** The mean's move against the previous window, or null when either is missing. */
export function scoreChange(score: Pick<EvaluatorScore, 'mean' | 'previousMean'>): number | null {
  return score.mean === null || score.previousMean === null
    ? null
    : score.mean - score.previousMean;
}

/** `▲ 0.04` or `▼ 0.12`; a flat mean reads `flat`. */
export function formatScoreChange(change: number): string {
  if (Math.abs(change) < 0.005) return 'flat';

  return `${change > 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(2)}`;
}

export function targetNoun(target: EvaluationTarget, count: number): string {
  const noun = target === 'SPAN' ? 'span' : target === 'TRACE' ? 'trace' : 'session';

  return count === 1 ? noun : `${noun}s`;
}

export function targetLabel(target: EvaluationTarget): string {
  return target === 'SPAN' ? 'Spans' : target === 'TRACE' ? 'Traces' : 'Sessions';
}

export function kindLabel(kind: EvaluatorKind): string {
  switch (kind) {
    case 'LLM':
      return 'LLM';

    case 'CODE':
      return 'Code';

    case 'BUILTIN':
      return 'Built-in';

    case 'DECISION':
      return 'Decision';

    default:
      return unreachable(kind);
  }
}

/** `25%`, `100%`, or `0.5%`: the share of matching targets evaluated. */
export function formatSamplingRate(rate: number): string {
  return `${Number((rate * 100).toFixed(2))}%`;
}

/** `1.2k`, or `1m+` once Phoenix stops counting. */
export function formatQueueCount(count: number): string {
  return count >= QueueCountCap ? '1m+' : formatCompactNumber(count);
}

/** `45s`, `5m`, `2h`: a delay or lag in seconds. */
export function formatSeconds(seconds: number): string {
  if (seconds < 1) return '<1s';

  if (seconds < 90) return `${Math.round(seconds)}s`;

  if (seconds < 5400) return `${Math.round(seconds / 60)}m`;

  return `${Math.round(seconds / 3600)}h`;
}

/** How long the oldest waiting evaluation has waited, or null when none is. */
export function formatWait(
  oldestWaitingAt: string | null,
  now: number = Date.now(),
): string | null {
  if (oldestWaitingAt === null) return null;
  const since = Date.parse(oldestWaitingAt);

  return Number.isNaN(since) ? null : formatSeconds(Math.max(0, now - since) / 1000);
}

/** True once the oldest waiting evaluation has waited past Phoenix's degraded line. */
export function isWaitDegraded(oldestWaitingAt: string | null, now: number = Date.now()): boolean {
  if (oldestWaitingAt === null) return false;
  const since = Date.parse(oldestWaitingAt);

  return !Number.isNaN(since) && now - since > DegradedWaitMs;
}

/**
 * A trace filter that finds what an evaluator labelled. Only trace
 * evaluators write trace annotations, which is what the Traces view filters.
 */
export function labelTraceFilter(annotationName: string, label: string): string {
  return `trace_annotations[${quote(annotationName)}].label == ${quote(label)}`;
}

function quote(text: string): string {
  return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}
