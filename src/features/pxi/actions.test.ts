import { describe, expect, it, vi } from 'vite-plus/test';

import { parseServerVersion, resolvePxiAction } from './actions';
import { buildPxiRequest } from './client';

vi.mock('expo/fetch', () => ({ fetch: vi.fn<typeof globalThis.fetch>() }));

vi.mock('expo-crypto', () => ({}));

vi.mock('expo-secure-store', () => ({}));

describe('contextual PXI actions', () => {
  const params = {
    action: 'investigate-session',
    id: 'instance-1',
    projectId: 'UHJvamVjdDox',
    sessionId: 'chat-42',
    sessionNodeId: 'U2Vzc2lvbjox',
  };

  it('resolves the session investigation with a session context and open-coding prompt', () => {
    const action = resolvePxiAction(params);
    expect(action).not.toBeNull();
    expect(action!.key).toBe('investigate-session');
    expect(action!.minimumVersion).toEqual([20, 11, 0]);
    expect(action!.contexts).toEqual([
      { type: 'session', projectNodeId: 'UHJvamVjdDox', sessionNodeId: 'U2Vzc2lvbjox' },
    ]);
    expect(action!.prompt).toContain('open coding');
    expect(action!.prompt).toContain('`chat-42`');
    expect(action!.prompt).toContain('createSpanNote');
    expect(action!.prompt).toContain('getSession');
    expect(action!.prompt).toContain('`UHJvamVjdDox`');
    expect(action!.prompt).toContain('json.loads');
    expect(action!.prompt).toContain('"identifier": "pxi"');
    expect(action!.prompt).not.toContain('write_span_note');
    expect(action!.prompt).toContain('single-sentence code summary');
  });

  it('resolves the read-only evaluator actions with a project context', () => {
    const evaluator = {
      id: 'instance-1',
      projectId: 'UHJvamVjdDox',
      evaluatorId: 'UHJvamVjdEV2YWx1YXRvcjox',
      evaluatorName: 'toxicity',
    };

    const diagnose = resolvePxiAction({ ...evaluator, action: 'diagnose-evaluator' });
    const summarize = resolvePxiAction({ ...evaluator, action: 'summarize-evaluator-results' });

    for (const action of [diagnose, summarize]) {
      expect(action?.writes).toBe(false);
      expect(action?.outcome).toBeNull();
      expect(action?.contexts).toEqual([{ type: 'project', projectNodeId: 'UHJvamVjdDox' }]);
      expect(action?.prompt).toContain('`UHJvamVjdEV2YWx1YXRvcjox`');
      expect(action?.prompt).toContain('Do not run any mutation');
    }

    expect(diagnose?.prompt).toContain('lastError');
    expect(summarize?.prompt).toContain('distribution');
    expect(
      resolvePxiAction({ ...evaluator, action: 'diagnose-evaluator', evaluatorId: ' ' }),
    ).toBeNull();
  });

  it('rejects unknown actions and incomplete parameters', () => {
    expect(resolvePxiAction({ action: 'summarize-project' })).toBeNull();
    expect(resolvePxiAction({ ...params, sessionNodeId: undefined })).toBeNull();
    expect(resolvePxiAction({ ...params, projectId: '  ' })).toBeNull();
    expect(resolvePxiAction({ ...params, sessionId: '' })).toBeNull();
  });

  it('appends action contexts to the standard chat request contexts', () => {
    const action = resolvePxiAction(params)!;

    const request = buildPxiRequest({
      chatId: 'action-run-1',
      contexts: action.contexts,
      messages: [{ id: 'message-1', parts: [{ type: 'text', text: action.prompt }], role: 'user' }],
      model: { modelName: 'gpt-5.2', provider: 'OPENAI', providerType: 'builtin' },
    });

    expect(request.contexts.at(-1)).toEqual({
      type: 'session',
      projectNodeId: 'UHJvamVjdDox',
      sessionNodeId: 'U2Vzc2lvbjox',
    });
    // Phoenix 20.4+ deprecates the `graphql` context; headless manual turns never
    // receive mutation tools regardless, so the client must not send it.
    expect(request.contexts.map((context) => context.type)).toEqual([
      'app',
      'web_access',
      'subagents',
      'session',
    ]);
    expect(request.editPermission).toBe('manual');
  });

  it('parses dotted server versions and rejects malformed input', () => {
    expect(parseServerVersion('19.19.0')).toEqual([19, 19, 0]);
    expect(parseServerVersion(' 17.25 ')).toEqual([17, 25]);
    expect(parseServerVersion('unknown')).toBeNull();
    expect(parseServerVersion(undefined)).toBeNull();
  });
});
