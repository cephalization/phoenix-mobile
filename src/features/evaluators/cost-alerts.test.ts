import { describe, expect, it } from 'vite-plus/test';

import {
  type CostAlert,
  costAlertNotification,
  costAlertUrl,
  describeCostAlert,
  isCostAlertDue,
  isCostAlertUrl,
  parseCostLimit,
  periodStart,
} from './cost-alerts';

// Wednesday 9 December 2026, 15:30 local time.
const now = new Date(2026, 11, 9, 15, 30).getTime();

const alert: CostAlert = {
  instanceId: 'local',
  projectId: 'UHJvamVjdDoy',
  evaluatorId: 'UHJvamVjdEV2YWx1YXRvcjoz',
  evaluatorName: 'answer_quality',
  limit: 5,
  period: 'week',
  notifiedPeriodStart: null,
};

describe('cost alert periods', () => {
  it('start at local midnight of the day, the Monday, and the first of the month', () => {
    expect(periodStart('day', now)).toBe(new Date(2026, 11, 9).getTime());
    expect(periodStart('week', now)).toBe(new Date(2026, 11, 7).getTime());
    expect(periodStart('month', now)).toBe(new Date(2026, 11, 1).getTime());
  });

  it('keeps a Sunday in the week that began the Monday before', () => {
    const sunday = new Date(2026, 11, 13, 23, 59).getTime();

    expect(periodStart('week', sunday)).toBe(new Date(2026, 11, 7).getTime());
  });
});

describe('isCostAlertDue', () => {
  it('fires only above the limit', () => {
    expect(isCostAlertDue(alert, 5.01, now)).toBe(true);
    expect(isCostAlertDue(alert, 5, now)).toBe(false);
    expect(isCostAlertDue(alert, 0, now)).toBe(false);
  });

  it('never fires on an unmeasured cost', () => {
    expect(isCostAlertDue(alert, null, now)).toBe(false);
  });

  it('notifies once per period and again in the next one', () => {
    const notified = { ...alert, notifiedPeriodStart: periodStart('week', now) };
    const nextWeek = new Date(2026, 11, 14, 9).getTime();

    expect(isCostAlertDue(notified, 9, now)).toBe(false);
    expect(isCostAlertDue(notified, 9, nextWeek)).toBe(true);
  });
});

describe('cost alert text', () => {
  it('describes the rule and the notification', () => {
    expect(describeCostAlert(alert)).toBe('Over $5.00 a week');

    const notification = costAlertNotification(alert, 6.4, 'Production');

    expect(notification.title).toBe('answer_quality passed $5.00 this week');
    expect(notification.body).toContain('$6.40 this week on Production');
    expect(notification.url).toBe(costAlertUrl(alert));
  });

  it('opens only its own evaluator route from a notification', () => {
    expect(isCostAlertUrl(costAlertUrl(alert))).toBe(true);
    expect(isCostAlertUrl('/settings')).toBe(false);
    expect(isCostAlertUrl('https://example.com/instances/a/projects/b/evaluators/c')).toBe(false);
    expect(isCostAlertUrl('/instances/a/projects/b/evaluators/c/../../x')).toBe(false);
  });

  it('parses a typed dollar amount', () => {
    expect(parseCostLimit(' $12.50 ')).toBe(12.5);
    expect(parseCostLimit('.5')).toBe(0.5);
    expect(parseCostLimit('1,000')).toBe(1000);
    expect(parseCostLimit('0')).toBeNull();
    expect(parseCostLimit('-3')).toBeNull();
    expect(parseCostLimit('five')).toBeNull();
    expect(parseCostLimit('')).toBeNull();
  });
});
