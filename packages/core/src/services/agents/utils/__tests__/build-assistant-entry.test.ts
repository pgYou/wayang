/**
 * Issue #133 layer 3 — persisted tool input-validation errors are slimmed
 * (no full argument payload). The string error form reproduces the REAL
 * sample from the 1.0.1 dogfooding session: the streamText path delivers
 * getErrorMessage(InvalidToolInputError), i.e. the SDK's default message with
 * the entire args JSON and the raw zod issue dump embedded.
 */

import { describe, expect, it } from 'vitest';
import { InvalidToolInputError } from 'ai';
import { buildAssistantEntry } from '@/services/agents/utils/build-assistant-entry';
import { formatToolInputValidation } from '@/services/agents/utils/format-tool-input-error';

const realAddTaskError = (argsJson: string, issuesJson: string): string =>
  `Invalid input for tool add_task: Type validation failed: Value: ${argsJson}.\nError message: ${issuesJson}`;

const MISSING_TITLE_ISSUES =
  '[{"expected":"string","code":"invalid_type","path":["title"],"message":"Invalid input"}]';

const LONG_DESC = 'Fix the login redirect loop when the session expires mid-checkout. Repro: log in, wait 20 minutes, then open /account. '
  + 'Steps: capture the redirect chain, identify where the session refresh races the navigation guard, '
  + 'and fix the ordering. Add a regression test that simulates the expired-session navigation. '
  + 'Keep the change minimal: no drive-by refactors, no dependency bumps, no unrelated files. '
  + 'Context: the guard was added in the checkout split; the refresh lands after navigation starts. '
  + 'Check the telemetry for the redirect burst we saw on Friday; correlate with the session cookie rotation. '
  + 'The fix should land behind the same feature flag as the split so we can bail out quickly if it regresses. '
  + 'Report the before/after numbers from the regression test in the completion summary.';
const addTaskArgs = {
  description: LONG_DESC,
  priority: 'normal',
  workerType: 'puppet',
  multiStage: false,
};

/** One tool-error part in the step's content array. */
const stepWithToolError = (part: Record<string, unknown>) =>
  ({ content: [part] }) as Parameters<typeof buildAssistantEntry>[0];

describe('buildAssistantEntry tool-error slimming (issue #133)', () => {
  it('replaces the add_task missing-title error with the structured text (no full args)', () => {
    const raw = realAddTaskError(JSON.stringify(addTaskArgs), MISSING_TITLE_ISSUES);
    const entry = buildAssistantEntry(
      stepWithToolError({
        type: 'tool-error',
        toolCallId: 'call-1',
        toolName: 'add_task',
        input: addTaskArgs,
        error: raw,
      }),
      'session-1',
    );
    const value = entry.toolResults?.[0]?.output?.type === 'text' ? entry.toolResults[0].output.value : '';
    expect(value).toContain('Invalid input for tool add_task.');
    expect(value).toContain('Missing required: title (string, max 50 chars)');
    expect(value).toContain('Fix: resend with title as the FIRST key; the description can be reused from your previous call.');
    // Received summary: keys/types/lengths, not content.
    expect(value).toContain(`Received: description (string, ${LONG_DESC.length} chars), priority ("normal"), workerType ("puppet"), multiStage (false)`);
    // The full argument payload is gone.
    expect(value).not.toContain('Fix the login redirect loop');
    expect(value.length).toBeLessThan(raw.length / 3);
    expect(entry.toolResults?.[0]).toMatchObject({ isError: true, status: 'failed', errorType: 'ToolInputValidationError' });
  });

  it('keeps other tools on the generic fix (edit_file missing path)', () => {
    const entry = buildAssistantEntry(
      stepWithToolError({
        type: 'tool-error',
        toolCallId: 'call-2',
        toolName: 'edit_file',
        input: { content: 'new text' },
        error: 'Invalid input for tool edit_file: Type validation failed: Value: {"content":"new text"}.\nError message: [{"expected":"string","code":"invalid_type","path":["path"],"message":"Invalid input"}]',
      }),
      'session-1',
    );
    const value = entry.toolResults?.[0]?.output?.type === 'text' ? entry.toolResults[0].output.value : '';
    expect(value).toContain('Missing required: path (string)');
    expect(value).toContain('Fix: resend the call with the fields listed above filled in; the other arguments can be reused.');
    expect(value).toContain('content ("new text")');
    expect(value).not.toContain('Type validation failed');
  });

  it('reports unparseable argument text without echoing it', () => {
    const raw = realAddTaskError('not json at all {', MISSING_TITLE_ISSUES);
    const value = formatToolInputValidation({ toolName: 'add_task', error: raw, input: 'not json at all {' });
    expect(value).toContain('Invalid input for tool add_task.');
    expect(value).toContain('Received: unparseable argument text (17 chars)');
    expect(value).not.toContain('not json at all');
  });

  it('falls back to two generic lines when the issue JSON is unrecognizable', () => {
    const raw = 'Invalid input for tool add_task: Type validation failed: Value: {"description":"d"}.\nError message: boom';
    const value = formatToolInputValidation({ toolName: 'add_task', error: raw, input: { description: 'd' } });
    expect(value).toBe(
      'Invalid input for tool add_task.\nFix: check the arguments against the tool schema and resend.',
    );
  });

  it('keeps execute-thrown errors on the raw message path (instance, not validation)', () => {
    const entry = buildAssistantEntry(
      stepWithToolError({
        type: 'tool-error',
        toolCallId: 'call-3',
        toolName: 'bash',
        input: { command: 'ls' },
        error: new Error('spawn ENOENT'),
      }),
      'session-1',
    );
    const record = entry.toolResults?.[0];
    expect(record?.output?.type === 'text' && record.output.value).toBe('spawn ENOENT');
    expect(record).toMatchObject({ isError: true, status: 'failed', errorType: 'ToolInputValidationError' });
  });

  it('accepts the InvalidToolInputError instance form (cause chain) as well', () => {
    const zodLike = { issues: [{ code: 'invalid_type', expected: 'string', path: ['title'], message: 'Invalid input' }] };
    const error = new InvalidToolInputError({
      toolName: 'add_task',
      toolInput: JSON.stringify({ description: 'd' }),
      cause: { issues: zodLike.issues } as never,
    });
    const value = formatToolInputValidation({ toolName: 'add_task', error, input: { description: 'd' } });
    expect(value).toContain('Missing required: title (string, max 50 chars)');
    expect(value).toContain('Fix: resend with title as the FIRST key');
  });

  it('still clamps oversized slimmed output', () => {
    const manyKeys: Record<string, string> = {};
    for (let i = 0; i < 1500; i++) manyKeys[`key_with_a_long_name_${i}`] = 'x'.repeat(30);
    const raw = realAddTaskError(JSON.stringify(manyKeys), MISSING_TITLE_ISSUES);
    const entry = buildAssistantEntry(
      stepWithToolError({
        type: 'tool-error',
        toolCallId: 'call-4',
        toolName: 'add_task',
        input: manyKeys,
        error: raw,
      }),
      'session-1',
    );
    const value = entry.toolResults?.[0]?.output?.type === 'text' ? entry.toolResults[0].output.value : '';
    expect(value.length).toBeLessThanOrEqual(20_000);
    expect(value).toContain('… [omitted ');
  });
});

// issue #153 (D4): the step's reasoning effort is recorded next to
// temperature / maxOutputTokens — and, like them, never fabricated.
describe('buildAssistantEntry model metadata: reasoningEffort (issue #153)', () => {
  const step = (part: Record<string, unknown>) =>
    ({ content: [part], model: { provider: 'wayang', modelId: 'glm-5.4' } }) as unknown as Parameters<typeof buildAssistantEntry>[0];
  const textPart = { type: 'text', text: 'hi' };

  it('records extras.reasoningEffort on entry.model', () => {
    const entry = buildAssistantEntry(step(textPart), 's', undefined, { reasoningEffort: 'high' });
    expect(entry.model).toEqual({ provider: 'wayang', model: 'glm-5.4', reasoningEffort: 'high' });
  });

  it('omits the key when no effort was sent', () => {
    const entry = buildAssistantEntry(step(textPart), 's', undefined, {});
    expect(entry.model).toEqual({ provider: 'wayang', model: 'glm-5.4' });
  });

  it('records the effort even when the SDK event carries no model info', () => {
    const bare = { content: [textPart] } as unknown as Parameters<typeof buildAssistantEntry>[0];
    const entry = buildAssistantEntry(bare, 's', undefined, { reasoningEffort: 'low' });
    expect(entry.model).toEqual({ reasoningEffort: 'low' });
  });
});
