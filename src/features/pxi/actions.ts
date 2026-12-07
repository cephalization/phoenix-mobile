import type { BuiltInProvider, ModelSelection, PxiContext } from './types';

/**
 * Contextual PXI actions run a predetermined prompt in the PXI action sheet.
 * Each action declares the Phoenix context payloads it attaches and the exact
 * prompt it executes, so screens only pass identifiers through route params.
 */
export type PxiActionKey =
  | 'investigate-session'
  | 'diagnose-evaluator'
  | 'summarize-evaluator-results';

/** Parameters the PXI action route and the PXI pane accept; unknown actions resolve to null. */
export type PxiActionRouteParams = {
  action: string;
  id: string;
  /** ProjectEvaluator node id, for the evaluator actions. */
  evaluatorId?: string;
  evaluatorName?: string;
  modelName?: string;
  modelProvider?: BuiltInProvider;
  modelProviderId?: string;
  modelProviderType?: string;
  projectId?: string;
  sessionId?: string;
  sessionNodeId?: string;
};

/** A fully specified session investigation request. */
export type PxiActionParams = PxiActionRouteParams & {
  action: PxiActionKey;
  modelProviderType?: ModelSelection['providerType'];
  projectId: string;
  sessionId: string;
  sessionNodeId: string;
};

export type ResolvedPxiAction = {
  key: PxiActionKey;
  /** Sheet heading shown above the run. */
  title: string;
  /** One-sentence description of what PXI has been asked to do. */
  brief: string;
  /** Predetermined user message sent when the sheet opens. */
  prompt: string;
  /** Context payloads appended to the chat request. */
  contexts: PxiContext[];
  /** Minimum Phoenix server version whose PXI supports this action. */
  minimumVersion: readonly [number, number, number];
  /** Capability name used in unsupported-version copy. */
  capability: string;
  /** Whether the run saves anything to Phoenix; a Viewer cannot run one that does. */
  writes: boolean;
  /** Said under a finished run, or null when the reply is the whole result. */
  outcome: string | null;
  /** The footnote while the run streams, and once it has settled. */
  footnote: { running: string; settled: string };
};

// Phoenix 20.11.0 removed PXI's built-in `write_span_note` tool. Headless turns
// now write span notes through the in-process Phoenix MCP toolset, whose
// `createSpanNote` operation (`POST /v1/span_notes`) accepts a caller identifier
// and upserts per span. The run therefore requires 20.11.0 or newer.
const INVESTIGATE_SESSION_MINIMUM = [20, 11, 0] as const;

// Project evaluators and PXI's reference for them (the `phoenix-graphql` skill's
// project-evaluators page) ship together; builds of that branch report 22.0.1.
const EVALUATOR_ACTIONS_MINIMUM = [22, 0, 0] as const;

/** Identifier stamped on every note PXI writes; the session screen filters on it. */
export const PXI_NOTE_IDENTIFIER = 'pxi';

function buildInvestigateSessionPrompt(sessionId: string, projectNodeId: string): string {
  return [
    `Perform open coding on the Phoenix session with session ID \`${sessionId}\` to prepare a human reviewer who will annotate it next.`,
    '',
    `1. Read the session with the Phoenix REST tools through \`execute\` and \`call_tool\`, not with SQL: \`getSession\` with \`session_identifier\` \`${sessionId}\` lists the session’s traces in order; \`getSpans\` with \`project_identifier\` \`${projectNodeId}\`, \`trace_id\` set to those trace IDs, and \`parent_id\` \`null\` returns each turn’s root span, whose \`context.span_id\` is the span ID to annotate and whose \`attributes\` hold the turn’s \`input.value\` and \`output.value\`. \`call_tool\` returns decoded JSON objects; never pass its result to \`json.loads\`. Read every turn’s input and output in full.`,
    '2. Open-code the transcript: record specific, evidence-grounded observations such as unmet user goals, unexpected model behavior, tool misuse, factual errors, tone problems, or latency and error signals. Let codes emerge from the data instead of forcing a fixed rubric.',
    `3. For every turn with at least one notable observation, write exactly one note on that turn’s root span with the Phoenix \`createSpanNote\` tool (POST /v1/span_notes), passing \`{"data": {"span_id": "<root span OpenTelemetry span id>", "note": "<note text>", "identifier": "${PXI_NOTE_IDENTIFIER}"}}\`. The identifier must be exactly \`${PXI_NOTE_IDENTIFIER}\`: it is how reviewers find your notes, and it makes the note replace any previous PXI note on the same span, so write the complete note in a single call. Begin each note with a single-sentence code summary of the turn’s key finding, then the supporting evidence with short transcript quotes. Keep the note self-contained. Skip turns that need no note.`,
    '4. After the notes are written, reply with a short summary for the reviewer: the main codes you observed and anything they should weigh before annotating.',
  ].join('\n');
}

const EVALUATOR_READ_ONLY =
  'This is a read-only task. Do not run any mutation, do not enable, disable, edit, or delete the evaluator, and do not clear its queue; if a change would help, recommend it.';

function evaluatorPreamble(name: string, evaluatorId: string, projectNodeId: string): string {
  return `The subject is the Phoenix project evaluator \`${name}\` (ProjectEvaluator node ID \`${evaluatorId}\`) on the project with node ID \`${projectNodeId}\`. Read it over GraphQL with \`node(id: "${evaluatorId}") { ... on ProjectEvaluator { ... } }\`; the phoenix-graphql skill's project evaluators reference lists its fields.`;
}

function buildDiagnoseEvaluatorPrompt(
  name: string,
  evaluatorId: string,
  projectNodeId: string,
): string {
  return [
    `Find out why the project evaluator \`${name}\` is failing or not completing its evaluations, for someone reading on a phone.`,
    '',
    evaluatorPreamble(name, evaluatorId, projectNodeId),
    '',
    '1. Read its settings and state: `enabled`, `evaluationTarget`, `filterCondition`, `samplingRate`, `evaluationDelaySeconds`, `tracingEnabled`, `evaluator { kind }` with the model or sandbox it runs on, `runSummary { status lastRunAt queuedCount runningCount oldestWaitingOrRetryingAt allArrivalsDeclined evaluatedCount failedCount clearedCount lastError }`, `failureSummary` and `lag` over the last 24 hours, and `traceProject { id name }`.',
    '2. If it has failures or retries, read its most recent failed runs in its trace project: the error spans, their status messages and exception events, and the inputs the evaluator received. If tracing is off, say that its runs left no traces and work from `lastError`.',
    '3. If it never ran or matches nothing, compare its filter and sampling rate with the spans, traces, or sessions that recently arrived in the evaluated project and say what excluded them.',
    '4. Decide which kind of problem this is: credentials or provider, the evaluator’s own code or prompt, its input mapping, its filter or sampling, the sandbox, or load on the shared queue.',
    '',
    'Reply briefly: the cause in one sentence first, then the evidence (quote the error and name one or two trace IDs), then the smallest change that would fix it and where to make it. If the evidence does not settle the cause, say what is known and what you could not check.',
    '',
    EVALUATOR_READ_ONLY,
  ].join('\n');
}

function buildSummarizeEvaluatorPrompt(
  name: string,
  evaluatorId: string,
  projectNodeId: string,
): string {
  return [
    `Summarize what the project evaluator \`${name}\` found in the last 24 hours, for someone reading on a phone.`,
    '',
    evaluatorPreamble(name, evaluatorId, projectNodeId),
    '',
    '1. Read `evaluationTarget`, `evaluator { kind description outputConfigs }`, and over the last 24 hours `distribution`, `annotationScoreMetrics` (with the previous 24 hours for comparison), and `failureSummary`. Its annotations on the evaluated project are named after the evaluator, or `<name>.<output>` when it has several outputs.',
    '2. Find the results that matter: the labels or scores on the bad side of its optimization direction. Read a sample of the spans, traces, or sessions that carry them (up to about 20), with the annotation’s explanation and the target’s input and output.',
    '3. Group those into a few themes by what went wrong in the application, not by wording.',
    '',
    'Reply briefly: one sentence on how the last 24 hours compare with the 24 before; then each theme with an estimated share, one short quoted example, and one or two trace or session IDs; then anything that suggests the evaluator itself is wrong (mislabelled examples, failures, almost nothing evaluated). Say how many results you read out of how many there were.',
    '',
    EVALUATOR_READ_ONLY,
  ].join('\n');
}

export function resolvePxiAction(
  params: Record<string, string | undefined>,
): ResolvedPxiAction | null {
  if (params.action === 'investigate-session') {
    const projectNodeId = params.projectId?.trim();
    const sessionNodeId = params.sessionNodeId?.trim();
    const sessionId = params.sessionId?.trim();

    if (!projectNodeId || !sessionNodeId || !sessionId) return null;

    return {
      key: 'investigate-session',
      title: 'Investigate session',
      brief:
        'PXI is open coding this session and saving its findings as PXI notes on the conversation turns.',
      prompt: buildInvestigateSessionPrompt(sessionId, projectNodeId),
      contexts: [{ type: 'session', projectNodeId, sessionNodeId }],
      minimumVersion: INVESTIGATE_SESSION_MINIMUM,
      capability: 'PXI session investigation',
      writes: true,
      outcome: 'PXI’s notes now appear on the session, below the conversation.',
      footnote: {
        running:
          'You can close this. PXI keeps investigating, and its notes appear when it finishes.',
        settled: 'PXI can make mistakes. Check its notes against the conversation.',
      },
    };
  }

  if (params.action === 'diagnose-evaluator' || params.action === 'summarize-evaluator-results') {
    const projectNodeId = params.projectId?.trim();
    const evaluatorId = params.evaluatorId?.trim();
    const name = params.evaluatorName?.trim();

    if (!projectNodeId || !evaluatorId || !name) return null;

    const diagnose = params.action === 'diagnose-evaluator';

    return {
      key: params.action,
      title: diagnose ? 'Diagnose evaluator' : 'Summarize results',
      brief: diagnose
        ? `PXI is reading ${name}’s recent runs to find why it is not completing. It changes nothing.`
        : `PXI is reading what ${name} scored in the last 24 hours and grouping it into themes. It changes nothing.`,
      prompt: diagnose
        ? buildDiagnoseEvaluatorPrompt(name, evaluatorId, projectNodeId)
        : buildSummarizeEvaluatorPrompt(name, evaluatorId, projectNodeId),
      contexts: [{ type: 'project', projectNodeId }],
      minimumVersion: EVALUATOR_ACTIONS_MINIMUM,
      capability: 'PXI evaluator analysis',
      writes: false,
      outcome: null,
      footnote: {
        running: 'You can close this. PXI keeps working and the answer is here when you return.',
        settled: 'PXI can make mistakes. Check its reading against the evaluator’s traces.',
      },
    };
  }

  return null;
}

export function parseServerVersion(version: string | undefined): number[] | null {
  if (!version) return null;
  const parts = version.trim().split('.').map(Number);

  return parts.length > 0 && parts.every(Number.isFinite) ? parts : null;
}
