import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import {
  clearEvaluatorQueue,
  clearProjectQueue,
  type EvaluatorPatch,
  fetchEvaluatorDetail,
  fetchEvaluatorScores,
  fetchEvaluatorsSupported,
  fetchProjectEvaluators,
  patchedEvaluator,
  patchProjectEvaluator,
  type ProjectEvaluator,
  type ProjectEvaluators,
} from '@/features/evaluators/api';
import type { MetricsWindow } from '@/features/metrics/window';
import { phoenixQueryKeys } from '@/hooks/use-phoenix-data';
import { sendOrQueue, type WriteOutcome } from '@/hooks/use-phoenix-sessions';
import type { PhoenixInstance } from '@/types/instance';

export const evaluatorQueryKeys = {
  supported: (instanceId: string) =>
    [...phoenixQueryKeys.instance(instanceId), 'evaluators-supported'] as const,
  /** Everything about one project's evaluators; what a write invalidates. */
  project: (instanceId: string, projectId: string) =>
    [...phoenixQueryKeys.instance(instanceId), 'project', projectId, 'evaluators'] as const,
  /** Every window's copy of the evaluator list, for optimistic writes. */
  lists: (instanceId: string, projectId: string) =>
    [...evaluatorQueryKeys.project(instanceId, projectId), 'list'] as const,
  list: (instanceId: string, projectId: string, window: MetricsWindow) =>
    [...evaluatorQueryKeys.lists(instanceId, projectId), window.cacheKey] as const,
  scores: (instanceId: string, projectId: string, window: MetricsWindow) =>
    [...evaluatorQueryKeys.project(instanceId, projectId), 'scores', window.cacheKey] as const,
  detail: (instanceId: string, projectId: string, evaluatorId: string, window: MetricsWindow) =>
    [
      ...evaluatorQueryKeys.project(instanceId, projectId),
      'detail',
      evaluatorId,
      window.cacheKey,
    ] as const,
};

/** Whether the server has project evaluators; undefined until it has answered. */
export function useEvaluatorsSupported(instance: PhoenixInstance | undefined) {
  const query = useQuery({
    queryKey: evaluatorQueryKeys.supported(instance?.id ?? 'missing'),
    queryFn: async ({ signal }) => {
      if (!instance) throw new Error('Phoenix instance not found.');

      return fetchEvaluatorsSupported(instance, signal);
    },
    enabled: Boolean(instance),
    // A server gains the feature by upgrading, not between two screens.
    staleTime: 60 * 60_000,
  });

  return query.data;
}

export function useProjectEvaluators(
  instance: PhoenixInstance | undefined,
  projectId: string,
  window: MetricsWindow,
  enabled = true,
) {
  const supported = useEvaluatorsSupported(instance);

  return useQuery({
    queryKey: evaluatorQueryKeys.list(instance?.id ?? 'missing', projectId, window),
    queryFn: async ({ signal }) => {
      if (!instance) throw new Error('Phoenix instance not found.');

      return fetchProjectEvaluators(instance, projectId, window, signal);
    },
    enabled: Boolean(instance) && supported === true && enabled,
    placeholderData: keepPreviousData,
  });
}

/** Each evaluator's mean, previous mean, and trend. Slower than the list, so it loads beside it. */
export function useEvaluatorScores(
  instance: PhoenixInstance | undefined,
  projectId: string,
  window: MetricsWindow,
  enabled = true,
) {
  const supported = useEvaluatorsSupported(instance);

  return useQuery({
    queryKey: evaluatorQueryKeys.scores(instance?.id ?? 'missing', projectId, window),
    queryFn: async ({ signal }) => {
      if (!instance) throw new Error('Phoenix instance not found.');

      return fetchEvaluatorScores(instance, projectId, window, signal);
    },
    enabled: Boolean(instance) && supported === true && enabled,
    placeholderData: keepPreviousData,
  });
}

export function useEvaluatorDetail(
  instance: PhoenixInstance | undefined,
  projectId: string,
  evaluatorId: string,
  window: MetricsWindow,
) {
  const supported = useEvaluatorsSupported(instance);

  return useQuery({
    queryKey: evaluatorQueryKeys.detail(instance?.id ?? 'missing', projectId, evaluatorId, window),
    queryFn: async ({ signal }) => {
      if (!instance) throw new Error('Phoenix instance not found.');

      return fetchEvaluatorDetail(instance, evaluatorId, window, signal);
    },
    enabled: Boolean(instance) && supported === true,
    placeholderData: keepPreviousData,
  });
}

export type EvaluatorPatchInput = {
  evaluator: Pick<ProjectEvaluator, 'id' | 'name'>;
  patch: EvaluatorPatch;
};

/**
 * Changes an evaluator's settings: on or off, its sampling rate, its tracing.
 * The switch moves at once and the change queues when the server is out of
 * reach. Turning one off also clears its queue when the server is reachable,
 * as Phoenix's own page does; Phoenix drops a disabled evaluator's queued
 * work when its turn comes either way.
 */
export function usePatchProjectEvaluator(instance: PhoenixInstance | undefined, projectId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ evaluator, patch }: EvaluatorPatchInput): Promise<WriteOutcome<null>> => {
      if (!instance) throw new Error('Phoenix instance not found.');

      return sendOrQueue(
        instance.id,
        {
          kind: 'patchProjectEvaluator',
          instanceId: instance.id,
          projectId,
          payload: { evaluatorId: evaluator.id, name: evaluator.name, patch },
        },
        async () => {
          await patchProjectEvaluator(instance, evaluator.id, patch);

          if (patch.enabled === false) {
            // Best effort: the evaluator is already off, which is what was asked.
            await clearEvaluatorQueue(instance, evaluator.id).catch(() => 0);
          }

          return null;
        },
        () => null,
      );
    },
    onMutate: ({ evaluator, patch }) => {
      if (instance) applyEvaluatorPatch(queryClient, instance.id, projectId, evaluator.id, patch);
    },
    onSettled: async (outcome) => {
      // A queued change keeps its optimistic copy until replay refreshes it.
      if (!instance || outcome?.queued) return;
      await queryClient.invalidateQueries({
        queryKey: evaluatorQueryKeys.project(instance.id, projectId),
      });
    },
  });
}

/** Removes queued evaluations that are not running, for one evaluator or the whole project. */
export function useClearEvaluationQueue(instance: PhoenixInstance | undefined, projectId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (evaluatorId: string | null): Promise<number> => {
      if (!instance) throw new Error('Phoenix instance not found.');

      return evaluatorId === null
        ? clearProjectQueue(instance, projectId)
        : clearEvaluatorQueue(instance, evaluatorId);
    },
    onSettled: async () => {
      if (!instance) return;
      await queryClient.invalidateQueries({
        queryKey: evaluatorQueryKeys.project(instance.id, projectId),
      });
    },
  });
}

function applyEvaluatorPatch(
  queryClient: QueryClient,
  instanceId: string,
  projectId: string,
  evaluatorId: string,
  patch: EvaluatorPatch,
) {
  queryClient.setQueriesData<ProjectEvaluators>(
    { queryKey: evaluatorQueryKeys.lists(instanceId, projectId) },
    (current) =>
      current && {
        ...current,
        evaluators: current.evaluators.map((evaluator) =>
          evaluator.id === evaluatorId ? patchedEvaluator(evaluator, patch) : evaluator,
        ),
      },
  );
}
