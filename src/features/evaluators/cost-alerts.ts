import { formatCost } from '@/features/metrics/health';

/**
 * Cost alerts live on this device only. Phoenix has no alerting for project
 * evaluators, so the app reads an evaluator's cost for the current calendar
 * day, week, or month and raises a local notification once it passes the
 * limit. Nothing is sent to the server or to a push service.
 */
export const CostAlertPeriods = ['day', 'week', 'month'] as const;

export type CostAlertPeriod = (typeof CostAlertPeriods)[number];

export type CostAlert = {
  instanceId: string;
  projectId: string;
  evaluatorId: string;
  /** Kept so a notification can name the evaluator without a request. */
  evaluatorName: string;
  /** US dollars. The alert fires once cost in the period is above this. */
  limit: number;
  period: CostAlertPeriod;
  /** Start of the period the user was last notified for; one notification per period. */
  notifiedPeriodStart: number | null;
};

export function costAlertKey(instanceId: string, evaluatorId: string): string {
  return JSON.stringify([instanceId, evaluatorId]);
}

/**
 * Local midnight at the start of the calendar day, week (Monday), or month
 * holding `now`. "This week" means since Monday, not the last seven days, so
 * a limit resets when people expect it to.
 */
export function periodStart(period: CostAlertPeriod, now: number): number {
  const date = new Date(now);

  date.setHours(0, 0, 0, 0);

  if (period === 'week') date.setDate(date.getDate() - ((date.getDay() + 6) % 7));

  if (period === 'month') date.setDate(1);

  return date.getTime();
}

/** `today`, `this week`, `this month`. */
export function periodPhrase(period: CostAlertPeriod): string {
  return period === 'day' ? 'today' : `this ${period}`;
}

/** `day`, `week`, `month` as a segmented control reads them. */
export function periodLabel(period: CostAlertPeriod): string {
  return period === 'day' ? 'Day' : period === 'week' ? 'Week' : 'Month';
}

/** `Over $5.00 a week`. */
export function describeCostAlert(alert: Pick<CostAlert, 'limit' | 'period'>): string {
  return `Over ${formatCost(alert.limit)} a ${alert.period}`;
}

/**
 * Whether to notify now: the period's cost is above the limit and this period
 * has not been notified yet. An unmeasured cost (tracing off, or an evaluator
 * that makes no model calls) never fires.
 */
export function isCostAlertDue(alert: CostAlert, cost: number | null, now: number): boolean {
  return (
    cost !== null &&
    cost > alert.limit &&
    alert.notifiedPeriodStart !== periodStart(alert.period, now)
  );
}

export function costAlertNotification(alert: CostAlert, cost: number, instanceName: string) {
  return {
    title: `${alert.evaluatorName} passed ${formatCost(alert.limit)} ${periodPhrase(alert.period)}`,
    body: `It has spent ${formatCost(cost)} ${periodPhrase(alert.period)} on ${instanceName}. Open it to lower sampling or turn it off.`,
    url: costAlertUrl(alert),
  };
}

/** The evaluator's page, as a route the app opens from a notification. */
export function costAlertUrl(
  alert: Pick<CostAlert, 'evaluatorId' | 'instanceId' | 'projectId'>,
): string {
  return `/instances/${encodeURIComponent(alert.instanceId)}/projects/${encodeURIComponent(alert.projectId)}/evaluators/${encodeURIComponent(alert.evaluatorId)}`;
}

/** Only routes this feature builds are opened from a notification's payload. */
export function isCostAlertUrl(url: string): boolean {
  return /^\/instances\/[^/?#]+\/projects\/[^/?#]+\/evaluators\/[^/?#]+$/.test(url);
}

/** A typed dollar amount: `5`, `0.50`, `$12.5`. Null unless it is a positive number. */
export function parseCostLimit(text: string): number | null {
  const cleaned = text.trim().replace(/^\$/, '').replaceAll(',', '');

  if (!/^\d*\.?\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);

  return Number.isFinite(value) && value > 0 ? value : null;
}
