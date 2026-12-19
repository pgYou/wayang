import { describe, it, expect, vi } from 'vitest';
import {
  ContextManager,
  recentTokenBudget,
  retainedMinTokens,
  retainedMaxTokens,
  COMPACT_MARKER_TEXT,
} from '@/services/agents/context-manager';
import { EEntryType, ESystemSubtype } from '@wayang-ai/protocol';
import { estimateTokens, estimateEntryTokens, extractContentText } from '@/services/agents/utils/estimate-tokens';
import { MemoryAppendOnlyList } from '@/__tests__/helpers/memory-persistence';

/**
 * Minimal conversation source (issue #124): an in-memory list plus a record
 * of every appendEntries call, so tests can pick the compaction marker and
 * the summary entry out of what the manager wrote.
 */
function createMockState(conversation: any[] = []) {
  const list = new MemoryAppendOnlyList<any>('conversation', (e) => e.uuid);
  list.appendAll(conversation);
  const state = {
    conversation: list,
    sessionId: 's-cm',
    /** One item per appendEntries call: the entries that call appended. */
    appended: [] as any[][],
    appendEntries: vi.fn((entries: any[]) => {
      state.appended.push(entries);
      return list.appendAll(entries);
    }),
  };
  return state as any;
}

const makeUser = (uuid: string, content: string) => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 's-cm',
  timestamp: new Date().toISOString(),
  message: { role: 'user' as const, content },
});

/**
 * A user entry of roughly `tokens` estimated tokens (the estimator uses ~4
 * chars per ASCII token). Used to drive the retained-zone budget
 * deterministically.
 */
const makeBigUser = (uuid: string, tokens: number) => {
  const size = Math.max(4, tokens * 4);
  return makeUser(uuid, `${uuid} ${'x'.repeat(size)}`);
};

describe('ContextManager', () => {
  it('scales the restore budget with the context window', () => {
    // ≥80k windows keep the historical 20k; smaller windows shrink to 25%,
    // floored at 4k, so the restored window alone cannot exceed the 60%
    // compaction threshold.
    expect(recentTokenBudget(256_000)).toBe(20_000);
    expect(recentTokenBudget(80_000)).toBe(20_000);
    expect(recentTokenBudget(32_000)).toBe(8_000);
    expect(recentTokenBudget(16_000)).toBe(4_000);
    expect(recentTokenBudget(2_000)).toBe(4_000);
  });

  describe('retained budget scales with the context window', () => {
    it('64k window keeps the historical 8k/16k bounds', () => {
      expect(retainedMaxTokens(64_000)).toBe(16_000);
      expect(retainedMinTokens(64_000)).toBe(8_000);
    });

    it('32k window scales to 8k max / 4k min', () => {
      expect(retainedMaxTokens(32_000)).toBe(8_000);
      expect(retainedMinTokens(32_000)).toBe(4_000);
    });

    it('8k window clamps up to 4k max / 2k min', () => {
      expect(retainedMaxTokens(8_000)).toBe(4_000);
      expect(retainedMinTokens(8_000)).toBe(2_000);
    });

    it('huge windows clamp at 16k; the 256k default fallback yields 16k/8k', () => {
      expect(retainedMaxTokens(1_000_000)).toBe(16_000);
      expect(retainedMaxTokens(256_000)).toBe(16_000);
      expect(retainedMinTokens(256_000)).toBe(8_000);
    });
  });

  describe('restoreCompact', () => {
    it('should include the summary in getSystemPrompt under [Conversation Summary]', () => {
      const cm = new ContextManager(createMockState(), 'STATIC PROMPT');
      cm.restoreCompact('the restored summary');

      const prompt = cm.getSystemPrompt();
      expect(prompt).toContain('STATIC PROMPT');
      expect(prompt).toContain('[Conversation Summary]');
      expect(prompt).toContain('the restored summary');
    });

    it('should send the summary only in the system prompt, never in the messages', () => {
      const conversation = [makeUser('u1', 'recent message')];
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT');
      cm.restoreCompact('the restored summary');

      const messages = cm.getMessages();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ role: 'user', content: 'recent message' });
      expect(JSON.stringify(messages)).not.toContain('the restored summary');
      // Exactly one copy overall.
      expect(cm.getSystemPrompt().split('the restored summary')).toHaveLength(2);
    });

    it('should treat the whole in-memory conversation as the verbatim zone', () => {
      // After the state layer slices the window, compactStartIdx must be 0:
      // every entry in memory is sent verbatim alongside the summary.
      const conversation = [makeUser('u1', 'one'), makeUser('u2', 'two'), makeUser('u3', 'three')];
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT');
      cm.restoreCompact('summary');

      const messages = cm.getMessages();
      // All three user entries; the summary lives in the system prompt.
      expect(messages).toHaveLength(3);
      expect(messages[0]).toMatchObject({ role: 'user', content: 'one' });
      expect(messages[1]).toMatchObject({ role: 'user', content: 'two' });
      expect(messages[2]).toMatchObject({ role: 'user', content: 'three' });
    });

    it('should expose the summary via getCompactSummary', () => {
      const cm = new ContextManager(createMockState(), 'STATIC PROMPT');
      expect(cm.getCompactSummary()).toBeNull();
      cm.restoreCompact('restored');
      expect(cm.getCompactSummary()).toBe('restored');
    });
  });

  describe('compact', () => {
    it('should append a compact marker followed by a summary user entry', async () => {
      const state = createMockState([
        makeBigUser('u1', 5_000),
        makeBigUser('u2', 5_000),
        makeBigUser('u3', 5_000),
        makeBigUser('u4', 5_000),
      ]);
      const cm = new ContextManager(state, 'STATIC PROMPT');

      await cm.compact(async () => 'fresh summary');

      // The marker and the summary go into the list in one write.
      expect(state.appended).toHaveLength(1);
      expect(state.appended[0]).toHaveLength(2);
      const marker = state.appended[0][0];
      expect(marker.type).toBe(EEntryType.System);
      expect(marker.subtype).toBe(ESystemSubtype.Compact);
      expect(marker.content).toBe(COMPACT_MARKER_TEXT);
      expect(marker.compactMeta).toBeDefined();
      expect(marker.compactMeta.summarizedTokenCount).toBeGreaterThan(0);
      expect(marker.compactMeta.summaryEntryUuid).toEqual(expect.any(String));

      // The summary is a user entry right after the marker — never in the
      // system prompt (that path is legacy-restore only).
      const summaryEntry = state.appended[0][1];
      expect(summaryEntry.type).toBe(EEntryType.User);
      expect(summaryEntry.uuid).toBe(marker.compactMeta.summaryEntryUuid);
      expect(summaryEntry.message.content).toBe('[Conversation Summary]\nfresh summary');
      expect(cm.getCompactSummary()).toBeNull();
      expect(cm.getSystemPrompt()).not.toContain('fresh summary');
    });

    it('should stamp startedAt/endedAt and pass model into the marker compactMeta', async () => {
      const state = createMockState([
        makeBigUser('u1', 5_000),
        makeBigUser('u2', 5_000),
        makeBigUser('u3', 5_000),
        makeBigUser('u4', 5_000),
      ]);
      const cm = new ContextManager(state, 'STATIC PROMPT');

      await cm.compact(async () => 'summarized', { model: 'test-model' });

      const marker = state.appended[0][0];
      expect(marker.compactMeta.model).toBe('test-model');
      expect(marker.compactMeta.createdAt).toEqual(expect.any(String));
      // Point-in-time event: startedAt/endedAt share the recording moment.
      expect(marker.startedAt).toBe(marker.timestamp);
      expect(marker.endedAt).toBe(marker.timestamp);
      expect(marker.compactMeta.createdAt).toBe(marker.timestamp);
    });

    it('should omit compactMeta.model when no model is provided', async () => {
      const state = createMockState([
        makeBigUser('u1', 5_000),
        makeBigUser('u2', 5_000),
        makeBigUser('u3', 5_000),
        makeBigUser('u4', 5_000),
      ]);
      const cm = new ContextManager(state, 'STATIC PROMPT');

      await cm.compact(async () => 'summarized');

      const marker = state.appended[0][0];
      expect(marker.compactMeta.model).toBeUndefined();
    });

    it('should replay [retained entries][marker][summary user] after a compaction', async () => {
      const conversation = [
        makeBigUser('u1', 5_000),
        makeBigUser('u2', 5_000),
        makeBigUser('u3', 5_000),
        makeBigUser('u4', 5_000),
      ];
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT');

      await cm.compact(async () => 'fresh summary');

      const messages = cm.getMessages();
      const contents = JSON.stringify(messages.map((m: any) => m.content));
      // 4 x 5k: the budget keeps the newest two (10k tokens), drops the rest.
      expect(contents).toContain('u3');
      expect(contents).toContain('u4');
      expect(contents).not.toContain('u1 ');
      expect(contents).not.toContain('u2 ');
      // Marker first, then the summary as a user message.
      expect(messages[messages.length - 2]).toEqual({ role: 'system', content: COMPACT_MARKER_TEXT });
      const summaryMessage = messages[messages.length - 1] as any;
      expect(summaryMessage.role).toBe('user');
      expect(summaryMessage.content).toContain('[Conversation Summary]\nfresh summary');
      // Nothing reaches the system prompt.
      expect(cm.getSystemPrompt()).not.toContain('fresh summary');

      // A new entry appended after compaction is still sent verbatim.
      state.conversation.append(makeUser('u5', 'after compaction'));
      expect(JSON.stringify(cm.getMessages().map((m: any) => m.content))).toContain('after compaction');
    });

    it('should keep the retained zone inside the 8k-16k token budget (64k window)', async () => {
      const state = createMockState([
        makeBigUser('u1', 3_000),
        makeBigUser('u2', 3_000),
        makeBigUser('u3', 3_000),
        makeBigUser('u4', 3_000),
        makeBigUser('u5', 3_000),
      ]);
      const cm = new ContextManager(state, 'STATIC PROMPT', 64_000);

      await cm.compact(async () => 'summary');

      const messages = cm.getMessages();
      const retained = messages.slice(0, messages.length - 2);
      const retainedTokens = retained.reduce((sum, message) => sum + estimateEntryTokens(message), 0);
      expect(retainedTokens).toBeGreaterThanOrEqual(retainedMinTokens(64_000));
      expect(retainedTokens).toBeLessThanOrEqual(retainedMaxTokens(64_000));
      // Three 3k entries = 9k; a fourth would still fit, so the walk stopped
      // on the lower bound and dropped the oldest two.
      expect(JSON.stringify(retained.map((m: any) => m.content))).not.toContain('u1 ');
    });

    it('should stop before the upper bound when one more entry would exceed 16k (64k window)', async () => {
      // 7k + 10k = 17k > 16k, so the 10k entry is dropped even though the
      // retained zone is still under the 8k lower bound.
      const state = createMockState([
        makeBigUser('u1', 10_000),
        makeBigUser('u2', 7_000),
        makeUser('u3', 'small three'),
        makeUser('u4', 'small four'),
      ]);
      const cm = new ContextManager(state, 'STATIC PROMPT', 64_000);

      await cm.compact(async () => 'summary');

      const messages = cm.getMessages();
      const retained = messages.slice(0, messages.length - 2);
      const retainedTokens = retained.reduce((sum, message) => sum + estimateEntryTokens(message), 0);
      expect(retainedTokens).toBeLessThanOrEqual(retainedMaxTokens(64_000));
      expect(JSON.stringify(retained.map((m: any) => m.content))).not.toContain('u1 ');
      expect(JSON.stringify(retained.map((m: any) => m.content))).toContain('u2 ');
    });

    it('should shrink the retained zone on a small window so the compacted context fits', async () => {
      // 8k window: the zone budget clamps to 4k/2k. Twelve 1k entries — the
      // zone keeps the newest two (~2k) and the summary covers the rest, so
      // the compacted context no longer exceeds the window (a fixed 16k zone
      // could never fit).
      const conversation = Array.from({ length: 12 }, (_, i) => makeBigUser(`u${i + 1}`, 1_000));
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT', 8_000);

      await cm.compact(async () => 'compressed');

      const messages = cm.getMessages();
      const retained = messages.slice(0, messages.length - 2);
      const retainedTokens = retained.reduce((sum, message) => sum + estimateEntryTokens(message), 0);
      expect(retainedTokens).toBeLessThanOrEqual(retainedMaxTokens(8_000));
      // The whole post-compaction prompt (static + zone + marker + summary)
      // fits the window.
      expect(cm.getEstimatedTokens()).toBeLessThanOrEqual(8_000);
    });

    it('should keep an assistant step and its tool results together in the retained zone', async () => {
      // An AssistantEntry is atomic (toolCalls + toolResults live on it), so
      // the retained zone can never cut a call away from its result.
      const state = createMockState([
        makeBigUser('u1', 5_000),
        makeBigUser('u2', 5_000),
        makeBigUser('u3', 5_000),
        {
          type: EEntryType.Assistant,
          uuid: 'a-tools',
          parentUuid: null,
          sessionId: 's-cm',
          timestamp: new Date().toISOString(),
          message: { role: 'assistant' as const, content: '' },
          toolCalls: [{ toolCallId: 'c1', toolName: 'bash', arguments: JSON.stringify({ command: 'ls' }) }],
          toolResults: [{ toolCallId: 'c1', toolName: 'bash', output: { type: 'text', value: 'file' } }],
        },
      ]);
      const cm = new ContextManager(state, 'STATIC PROMPT');

      await cm.compact(async () => 'summary');

      const messages = cm.getMessages();
      const callIds = new Set<string>();
      const resultIds = new Set<string>();
      for (const message of messages) {
        if (message.role === 'assistant' && Array.isArray(message.content)) {
          for (const part of message.content) {
            if (part.type === 'tool-call') callIds.add(part.toolCallId);
          }
        }
        if (message.role === 'tool') {
          for (const part of message.content) {
            if (part.type === 'tool-result') resultIds.add(part.toolCallId);
          }
        }
      }
      expect(callIds.has('c1')).toBe(true);
      expect(resultIds.has('c1')).toBe(true);
      expect([...callIds].every((id) => resultIds.has(id))).toBe(true);
    });

    it('should skip the compaction when the retained zone would cover every entry', async () => {
      const state = createMockState([
        makeBigUser('u1', 500),
        makeBigUser('u2', 500),
        makeBigUser('u3', 500),
        makeBigUser('u4', 500),
      ]);
      const summarizer = vi.fn(async () => 'unused summary');
      const cm = new ContextManager(state, 'STATIC PROMPT');

      const result = await cm.compact(summarizer);

      expect(result).toEqual({ skipped: true, keptEntries: 4 });
      expect(summarizer).not.toHaveBeenCalled();
      expect(state.appended).toHaveLength(0);
      expect(cm.getMessages()).toHaveLength(4);
      expect(cm.getSystemPrompt()).not.toContain('unused summary');
    });

    it('should skip the compaction below four entries', async () => {
      const state = createMockState([makeBigUser('u1', 500), makeBigUser('u2', 500)]);
      const summarizer = vi.fn(async () => 'unused summary');
      const cm = new ContextManager(state, 'STATIC PROMPT');

      const result = await cm.compact(summarizer);

      expect(result).toEqual({ skipped: true, keptEntries: 2 });
      expect(summarizer).not.toHaveBeenCalled();
      expect(state.appended).toHaveLength(0);
    });
  });

  describe('context usage accessors', () => {
    it('should return the injected contextWindowTokens', () => {
      const cm = new ContextManager(createMockState(), 'STATIC PROMPT', 42_000);
      expect(cm.getContextWindowTokens()).toBe(42_000);
    });

    it('should default contextWindowTokens to 256k when not injected', () => {
      const cm = new ContextManager(createMockState(), 'STATIC PROMPT');
      expect(cm.getContextWindowTokens()).toBe(256 * 1024);
    });

    it('should count the system prompt even with an empty conversation', () => {
      const cm = new ContextManager(createMockState(), 'STATIC PROMPT');
      expect(cm.getEstimatedTokens()).toBeGreaterThan(0);
    });

    it('should grow the estimate as the conversation grows', () => {
      const conversation: any[] = [];
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT');
      const before = cm.getEstimatedTokens();
      for (let i = 0; i < 5; i++) {
        state.conversation.append(makeUser(`u-grow-${i}`, 'x'.repeat(400)));
      }
      const after = cm.getEstimatedTokens();
      expect(after).toBeGreaterThan(before);
    });

    it('should not mutate the conversation or append entries when estimating', () => {
      const conversation = [makeUser('u-est-1', 'hello')];
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT');
      cm.getEstimatedTokens();
      cm.getEstimatedTokens();
      expect(state.appended).toHaveLength(0);
      expect(conversation).toHaveLength(1);
    });
  });

  describe('getContextBreakdown', () => {
    const makeAssistant = (uuid: string, opts: {
      content?: string;
      reasoning?: string;
      toolArgs?: string;
      toolOutput?: string;
    } = {}) => ({
      type: EEntryType.Assistant,
      uuid,
      parentUuid: null,
      sessionId: 's-cm',
      timestamp: new Date().toISOString(),
      message: {
        role: 'assistant' as const,
        content: opts.content ?? '',
        ...(opts.reasoning !== undefined && { reasoning: opts.reasoning }),
      },
      ...(opts.toolArgs !== undefined && {
        toolCalls: [{ toolCallId: `tc-${uuid}`, toolName: 'read_file', arguments: opts.toolArgs }],
      }),
      ...(opts.toolOutput !== undefined && {
        toolResults: [{
          toolCallId: `tc-${uuid}`,
          toolName: 'read_file',
          output: { type: 'text' as const, value: opts.toolOutput },
        }],
      }),
    });

    it('should group tokens by entry kind without double counting tool payloads', () => {
      // 4 chars ≈ 1 token. Lengths are multiples of 4 so values are exact.
      const conversation = [
        makeUser('u-1', 'u'.repeat(40)), // 10
        makeAssistant('a-1', {
          content: 'a'.repeat(80), // 20
          reasoning: 'r'.repeat(8), // 2
          toolArgs: 'x'.repeat(12), // 3
          toolOutput: 'y'.repeat(24), // 6
        }),
      ];
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT'); // 13 chars → 4

      const bd = cm.getContextBreakdown();

      expect(bd.systemPrompt).toBe(estimateTokens('STATIC PROMPT'));
      expect(bd.user).toBe(10);
      expect(bd.assistant).toBe(22); // content + reasoning, tool payloads excluded
      expect(bd.toolCalls).toBe(3);
      expect(bd.toolResults).toBe(6);
      expect(bd.compactSummary).toBe(0);
      expect(bd.total).toBe(bd.systemPrompt + bd.user + bd.assistant + bd.toolCalls + bd.toolResults + bd.compactSummary);
      expect(bd.total).toBe(4 + 10 + 22 + 3 + 6);
    });

    it('should count the compact summary once, ignoring the compact marker entry', () => {
      const summary = 's'.repeat(40);
      const conversation = [
        {
          type: EEntryType.System,
          uuid: 'compact-1',
          parentUuid: null,
          sessionId: 's-cm',
          timestamp: new Date().toISOString(),
          subtype: ESystemSubtype.Compact,
          content: summary,
        },
        makeUser('u-after', 'q'.repeat(20)), // 5
      ];
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT');
      cm.restoreCompact(summary);

      const bd = cm.getContextBreakdown();

      // Counted from the section the system prompt actually carries (label
      // included), not from the marker entry.
      expect(bd.compactSummary).toBe(estimateTokens(`\n\n[Conversation Summary]\n${summary}`));
      expect(bd.user).toBe(5);
      expect(bd.total).toBe(bd.systemPrompt + bd.user + bd.assistant + bd.toolCalls + bd.toolResults + bd.compactSummary);
    });

    it('should count worker signals using the label actually sent', () => {
      const signalContent = 'progress payload';
      const conversation = [{
        type: EEntryType.Signal,
        uuid: 'sig-1',
        parentUuid: null,
        sessionId: 's-cm',
        timestamp: new Date().toISOString(),
        subtype: 'worker_progress',
        taskId: 'task-42',
        content: signalContent,
      }];
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT');

      const bd = cm.getContextBreakdown();
      const sent = cm.getMessages();
      const sentContent = (sent[0] as { content: string }).content;

      // Real wire label: worker_ prefix stripped, uppercased, task tag appended.
      expect(sentContent).toBe(`[WORKER PROGRESS SIGNAL: PROGRESS task=task-42] ${signalContent}`);
      // Signals are replayed as system messages — inbound context, user group.
      expect(bd.user).toBe(estimateTokens(sentContent));
      expect(bd.total).toBe(bd.systemPrompt + bd.user + bd.assistant + bd.toolCalls + bd.toolResults + bd.compactSummary);
    });

    it('should keep skip_reply content exactly like the sent assistant message', () => {
      const conversation = [{
        type: EEntryType.Assistant,
        uuid: 'a-skip',
        parentUuid: null,
        sessionId: 's-cm',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant' as const, content: 'fabricated reply body' },
        toolCalls: [{
          toolCallId: 'tc-skip',
          toolName: 'skip_reply',
          arguments: '{"reason":"duplicate"}',
        }],
        toolResults: [{
          toolCallId: 'tc-skip',
          toolName: 'skip_reply',
          output: { type: 'text' as const, value: 'skipped' },
        }],
      }];
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT');

      const sent = cm.getMessages();
      const assistantMessage = sent.find((m) => m.role === 'assistant') as { content: unknown };

      // issue #96: a mixed step replays [text, tool-call] — the breakdown
      // classifies exactly what getMessages() sends.
      expect(assistantMessage.content).toEqual([
        expect.objectContaining({ type: 'text', text: 'fabricated reply body' }),
        expect.objectContaining({ type: 'tool-call', toolName: 'skip_reply' }),
      ]);

      const bd = cm.getContextBreakdown();
      expect(bd.assistant).toBe(estimateTokens('fabricated reply body'));
      expect(bd.toolCalls).toBe(estimateTokens('{"reason":"duplicate"}'));
      expect(bd.toolResults).toBe(estimateTokens('skipped'));
    });

    it('should count synthesized orphan tool results as tool result payloads', () => {
      const placeholder = '[No result — step was interrupted]';
      const conversation = [{
        type: EEntryType.Assistant,
        uuid: 'a-orphan',
        parentUuid: null,
        sessionId: 's-cm',
        timestamp: new Date().toISOString(),
        message: { role: 'assistant' as const, content: '' },
        toolCalls: [
          { toolCallId: 'tc-done', toolName: 'read_file', arguments: '{"path":"a"}' },
          { toolCallId: 'tc-orphan', toolName: 'read_file', arguments: '{"path":"b"}' },
        ],
        toolResults: [{
          toolCallId: 'tc-done',
          toolName: 'read_file',
          output: { type: 'text' as const, value: 'file body' },
        }],
      }];
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT');

      const sent = cm.getMessages();
      const toolMessages = sent.filter((m) => m.role === 'tool') as Array<{ content: unknown }>;
      expect(toolMessages).toHaveLength(2);
      expect(toolMessages[1]!.content).toEqual([
        expect.objectContaining({
          type: 'tool-result',
          toolCallId: 'tc-orphan',
          output: { type: 'text', value: placeholder },
        }),
      ]);

      const bd = cm.getContextBreakdown();
      expect(bd.toolResults).toBe(estimateTokens('file body') + estimateTokens(placeholder));
    });

    it('should match the token footprint of the messages actually sent', () => {
      const signalContent = 'worker says hi';
      const conversation = [
        makeUser('u-consistency', 'u'.repeat(40)),
        makeAssistant('a-consistency', {
          content: 'a'.repeat(80),
          reasoning: 'r'.repeat(8),
          toolArgs: '{"path":"x"}',
          toolOutput: 'y'.repeat(24),
        }),
        {
          type: EEntryType.Signal,
          uuid: 'sig-consistency',
          parentUuid: null,
          sessionId: 's-cm',
          timestamp: new Date().toISOString(),
          subtype: 'worker_completed',
          content: signalContent,
        },
      ];
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT');

      const sent = cm.getMessages();
      let sentTokens = 0;
      for (const message of sent) {
        const { texts, toolCalls, toolResults } = extractContentText(message.content);
        for (const text of texts) sentTokens += estimateTokens(text);
        for (const call of toolCalls) sentTokens += estimateTokens(call);
        for (const result of toolResults) sentTokens += estimateTokens(result);
      }

      const bd = cm.getContextBreakdown();
      expect(bd.total).toBe(estimateTokens('STATIC PROMPT') + sentTokens);
    });

    it('should be read-only — no trims, no appends, no state writes', () => {
      const conversation = [makeUser('u-ro', 'u'.repeat(40))];
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT');

      cm.getContextBreakdown();
      cm.getContextBreakdown();

      expect(state.appended).toHaveLength(0);
      expect(conversation).toHaveLength(1);
    });
  });

  describe('estimate vs breakdown consistency', () => {
    it('getEstimatedTokens equals breakdown.total with an active summary', () => {
      const cm = new ContextManager(createMockState([makeUser('u1', 'after')]), 'STATIC PROMPT');
      cm.restoreCompact('s'.repeat(400));
      const bd = cm.getContextBreakdown();
      expect(bd.compactSummary).toBeGreaterThanOrEqual(100);
      expect(cm.getEstimatedTokens()).toBe(bd.total);
    });

    it('getEstimatedTokens equals breakdown.total when no summary is active', () => {
      const conversation = [
        makeUser('u1', 'please list files'),
        {
          type: EEntryType.Assistant,
          uuid: 'a1',
          parentUuid: null,
          sessionId: 's-cm',
          timestamp: new Date().toISOString(),
          message: { role: 'assistant' as const, content: 'running' },
          toolCalls: [{ toolCallId: 'c1', toolName: 'bash', arguments: JSON.stringify({ command: 'ls -la '.repeat(30) }) }],
          toolResults: [{ toolCallId: 'c1', toolName: 'bash', output: { type: 'text', value: 'file\n'.repeat(200) } }],
        },
      ];
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT');
      const bd = cm.getContextBreakdown();
      expect(bd.toolResults).toBeGreaterThan(0);
      expect(cm.getEstimatedTokens()).toBe(bd.total);
    });
  });

  describe('truncateHistory (compaction fallback)', () => {
    it('shifts the verbatim zone so recent entries after the summary are still sent', async () => {
      const conversation = Array.from({ length: 6 }, (_, i) => makeBigUser(`u${i}`, 5_000));
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT');
      // 6 x 5k → the retained zone keeps the newest two, marker appended at 6.
      await cm.compact(async () => 'summary');
      state.conversation.append(makeUser('u-new-1', 'new one'));
      state.conversation.append(makeUser('u-new-2', 'new two'));

      // Zone after the compaction: u4, u5, marker, summary; the two new
      // entries join it → 6. Keeping the newest 4 (marker, summary, new1,
      // new2) moves the start past u4 and u5: two entries leave the zone.
      const removed = cm.truncateHistory(4);
      expect(removed).toBe(2);

      const sent = cm.getMessages().map((m: any) => m.content);
      expect(sent).toContain('new one');
      expect(sent).toContain('new two');
      expect(sent).not.toContain('u4 ');
    });

    it('never removes records — the list keeps every entry, only the start moves', () => {
      const conversation = Array.from({ length: 6 }, (_, i) => makeUser(`u${i}`, 'm'));
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT');
      const before = state.conversation.count();

      expect(cm.truncateHistory(2)).toBe(4);
      expect(state.conversation.count()).toBe(before);
      expect(state.conversation.readAll().map((e: any) => e.uuid)).toEqual(['u0', 'u1', 'u2', 'u3', 'u4', 'u5']);
      expect(cm.getStart()).toBe(5);
      expect(cm.getMessages().map((m: any) => m.content)).toEqual(['m', 'm']);
    });

    it('clears the real-usage mark so isFull does not stay true', () => {
      const conversation = Array.from({ length: 6 }, (_, i) => makeUser(`u${i}`, 'm'));
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT', 42_000);
      cm.reportRealUsage(50_000);
      expect(cm.isFull()).toBe(true);
      cm.truncateHistory(3);
      expect(cm.isFull()).toBe(false);
    });

    it('is a no-op when nothing needs cutting', () => {
      const conversation = [makeUser('u1', 'a')];
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT');
      expect(cm.truncateHistory(5)).toBe(0);
    });
  });

  describe('context window budget validation', () => {
    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('falls back to the default for %s', (bad) => {
      const cm = new ContextManager(createMockState(), 'STATIC PROMPT', bad);
      expect(cm.getContextWindowTokens()).toBe(256 * 1024);
      expect(cm.isFull()).toBe(false);
    });
  });

  describe('real usage (reportRealUsage)', () => {
    it('should trigger isFull on real usage even when the estimate is small', () => {
      // Small conversation → small estimate; huge real usage must still win.
      const conversation = [makeUser('u1', 'small message')];
      const cm = new ContextManager(createMockState(conversation), 'STATIC PROMPT', 42_000);

      expect(cm.isFull()).toBe(false); // estimate-only, well under 60% of 42k

      cm.reportRealUsage(50_000); // real prompt size > 0.6 * 42_000
      expect(cm.isFull()).toBe(true);
    });

    it('triggers at 60% of the window and stays below 59%', () => {
      const cm = new ContextManager(createMockState([makeUser('u1', 'small')]), 'STATIC PROMPT', 100_000);

      cm.reportRealUsage(59_000); // 59% — under the line
      expect(cm.isFull()).toBe(false);

      cm.reportRealUsage(60_001); // just past 60% — the threshold is strict `>`
      expect(cm.isFull()).toBe(true);
    });

    it('should ignore non-positive and non-finite reported values', () => {
      const cm = new ContextManager(createMockState(), 'STATIC PROMPT', 42_000);
      cm.reportRealUsage(0);
      cm.reportRealUsage(-5);
      cm.reportRealUsage(Number.NaN);
      // None of the above may arm the real-usage override; estimate-only path.
      expect(cm.isFull()).toBe(false);
    });

    it('should clear the real usage after a compaction', async () => {
      const conversation = [
        makeBigUser('u1', 5_000), makeBigUser('u2', 5_000),
        makeBigUser('u3', 5_000), makeBigUser('u4', 5_000),
      ];
      const state = createMockState(conversation);
      const cm = new ContextManager(state, 'STATIC PROMPT', 42_000);

      cm.reportRealUsage(50_000);
      expect(cm.isFull()).toBe(true);

      await cm.compact(async () => 'the summary');
      // Stale pre-compaction usage must not keep triggering isFull.
      expect(cm.isFull()).toBe(false);
    });
  });
});
