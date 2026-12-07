import { formatCompactNumber, formatDuration, formatRelativeTime } from '@/lib/format';

import { errorRate, formatCost, formatPercent, statusTotals } from './health';
import type { ProjectHealth } from './model';

/**
 * How the projects list is ordered. `attention` is the grouped list (what
 * needs a look, recents, then everything by name); every other order is one
 * flat list ranked by a figure from the last 24 hours.
 */
export const ProjectSorts = [
  'attention',
  'name',
  'active',
  'traces',
  'errors',
  'latency',
  'cost',
  'evalCost',
] as const;

export type ProjectSort = (typeof ProjectSorts)[number];

const Labels: Record<ProjectSort, { label: string; short: string }> = {
  attention: { label: 'Needs attention first', short: 'Default' },
  name: { label: 'Name', short: 'Name' },
  active: { label: 'Latest activity', short: 'Latest' },
  traces: { label: 'Traces', short: 'Traces' },
  errors: { label: 'Error rate', short: 'Errors' },
  latency: { label: 'Latency p95', short: 'p95' },
  cost: { label: 'Trace cost', short: 'Cost' },
  evalCost: { label: 'Eval cost', short: 'Eval cost' },
};

export function projectSortLabel(sort: ProjectSort): string {
  return Labels[sort].label;
}

export function projectSortShortLabel(sort: ProjectSort): string {
  return Labels[sort].short;
}

/** The orders a server can offer: eval cost needs project evaluators. */
export function availableProjectSorts(hasEvaluators: boolean): ProjectSort[] {
  return ProjectSorts.filter((sort) => sort !== 'evalCost' || hasEvaluators);
}

/** The figure a project is ranked by, or null when it has none. */
export function projectSortValue(
  sort: ProjectSort,
  health: ProjectHealth | undefined,
): number | null {
  if (!health) return null;

  switch (sort) {
    case 'active': {
      const time = health.lastActiveAt === null ? Number.NaN : Date.parse(health.lastActiveAt);

      return Number.isNaN(time) ? null : time;
    }

    case 'traces':
      return statusTotals(health.status).traces;

    case 'errors':
      return errorRate(statusTotals(health.status));

    case 'latency':
      return health.p95;

    case 'cost':
      return health.cost;

    case 'evalCost':
      return health.evaluationCost;

    case 'attention':
    case 'name':
      return null;

    default:
      return null;
  }
}

/**
 * Projects ranked by the chosen figure, highest first, with those that have
 * no figure last and name breaking ties. `name` and `attention` are by name.
 */
export function sortProjects<T extends { id: string; name: string }>(
  projects: readonly T[],
  sort: ProjectSort,
  healthById: ReadonlyMap<string, ProjectHealth>,
): T[] {
  const byName = [...projects].sort((a, b) => a.name.localeCompare(b.name));

  if (sort === 'attention' || sort === 'name') return byName;

  const ranked = byName.map((project) => ({
    project,
    value: projectSortValue(sort, healthById.get(project.id)),
  }));

  // Stable, so equal figures keep their name order.
  ranked.sort((a, b) => {
    if (a.value === null || b.value === null) {
      return a.value === b.value ? 0 : a.value === null ? 1 : -1;
    }

    return b.value - a.value;
  });

  return ranked.map((entry) => entry.project);
}

/** The ranked figure as the row leads with it: `$4.23 eval cost`, `active 5m ago`. */
export function projectSortFigure(
  sort: ProjectSort,
  health: ProjectHealth | undefined,
  now: number = Date.now(),
): string | null {
  const value = projectSortValue(sort, health);

  if (value === null) return null;

  switch (sort) {
    case 'active': {
      const ago = formatRelativeTime(value, now);

      return ago === 'now' ? 'Active now' : `Active ${ago} ago`;
    }

    case 'traces':
      return `${formatCompactNumber(value)} traces`;

    case 'errors':
      return `${formatPercent(value)} errors`;

    case 'latency':
      return `p95 ${formatDuration(value)}`;

    case 'cost':
      return `${formatCost(value)} trace cost`;

    case 'evalCost':
      return `${formatCost(value)} eval cost`;

    case 'attention':
    case 'name':
      return null;

    default:
      return null;
  }
}

/** What a row says when the project has no figure for the chosen order. */
export function projectSortMissing(sort: ProjectSort): string {
  switch (sort) {
    case 'active':
      return 'No activity yet';

    case 'latency':
    case 'errors':
    case 'traces':
      return 'No traces in the last 24 hours';

    case 'cost':
      return 'No trace cost in the last 24 hours';

    case 'evalCost':
      return 'No eval cost in the last 24 hours';

    case 'attention':
    case 'name':
      return '';

    default:
      return '';
  }
}
