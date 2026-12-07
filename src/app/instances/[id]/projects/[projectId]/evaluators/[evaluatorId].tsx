import { useLocalSearchParams } from 'expo-router';

import { EvaluatorDetailView } from '@/components/evaluators/evaluator-detail';

/** One project evaluator, opened from the project's Evals list. */
export default function EvaluatorDetailScreen() {
  const { evaluatorId, id, projectId } = useLocalSearchParams<{
    evaluatorId: string;
    id: string;
    projectId: string;
  }>();

  return <EvaluatorDetailView evaluatorId={evaluatorId} instanceId={id} projectId={projectId} />;
}
