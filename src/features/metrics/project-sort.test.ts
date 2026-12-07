import { describe, expect, it } from 'vite-plus/test';

import type { ProjectHealth } from './model';
import {
  availableProjectSorts,
  projectSortFigure,
  projectSortValue,
  sortProjects,
} from './project-sort';

function health(projectId: string, overrides: Partial<ProjectHealth>): ProjectHealth {
  return {
    projectId,
    status: [{ ok: 0, errors: 0 }],
    p95: null,
    cost: null,
    evaluationCost: null,
    lastActiveAt: null,
    previous: { traces: 0, errors: 0, p95: null },
    ...overrides,
  };
}

const projects = [
  { id: 'a', name: 'alpha' },
  { id: 'b', name: 'beta' },
  { id: 'c', name: 'gamma' },
  { id: 'd', name: 'delta' },
];

const healthById = new Map(
  [
    health('a', {
      cost: 1,
      evaluationCost: 4.2,
      lastActiveAt: '2026-12-07T10:00:00Z',
      status: [{ ok: 90, errors: 10 }],
      p95: 800,
    }),
    health('b', {
      cost: 9,
      evaluationCost: null,
      lastActiveAt: '2026-12-07T12:00:00Z',
      status: [{ ok: 10, errors: 10 }],
      p95: 2500,
    }),
    health('c', { cost: 9, evaluationCost: 0.5, status: [{ ok: 400, errors: 0 }] }),
  ].map((entry) => [entry.projectId, entry]),
);

const names = (sort: Parameters<typeof sortProjects>[1]) =>
  sortProjects(projects, sort, healthById).map((project) => project.name);

describe('sortProjects', () => {
  it('orders by name for the grouped list and for Name', () => {
    expect(names('attention')).toEqual(['alpha', 'beta', 'delta', 'gamma']);
    expect(names('name')).toEqual(['alpha', 'beta', 'delta', 'gamma']);
  });

  it('ranks highest first, breaks ties by name, and puts projects with no figure last', () => {
    expect(names('cost')).toEqual(['beta', 'gamma', 'alpha', 'delta']);
    expect(names('evalCost')).toEqual(['alpha', 'gamma', 'beta', 'delta']);
    expect(names('traces')).toEqual(['gamma', 'alpha', 'beta', 'delta']);
    expect(names('errors')).toEqual(['beta', 'alpha', 'gamma', 'delta']);
    expect(names('latency')).toEqual(['beta', 'alpha', 'delta', 'gamma']);
    expect(names('active')).toEqual(['beta', 'alpha', 'delta', 'gamma']);
  });
});

describe('project sort figures', () => {
  const now = Date.parse('2026-12-07T12:30:00Z');

  it('reads the ranked figure, or null when the project has none', () => {
    expect(projectSortValue('evalCost', healthById.get('a'))).toBe(4.2);
    expect(projectSortValue('evalCost', healthById.get('b'))).toBeNull();
    expect(projectSortValue('cost', undefined)).toBeNull();
  });

  it('words the figure for a row', () => {
    expect(projectSortFigure('evalCost', healthById.get('a'), now)).toBe('$4.20 eval cost');
    expect(projectSortFigure('cost', healthById.get('b'), now)).toBe('$9.00 trace cost');
    expect(projectSortFigure('active', healthById.get('b'), now)).toBe('Active 30m ago');
    expect(projectSortFigure('errors', healthById.get('b'), now)).toBe('50% errors');
    expect(projectSortFigure('latency', healthById.get('c'), now)).toBeNull();
  });

  it('offers eval cost only on a server with project evaluators', () => {
    expect(availableProjectSorts(false)).not.toContain('evalCost');
    expect(availableProjectSorts(true)).toContain('evalCost');
  });
});
