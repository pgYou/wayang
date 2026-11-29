import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INQUIRE_SKIPPED_ANSWER, type InquireQuestion } from '@wayang-ai/protocol';
import { createMockCtx } from '@/__tests__/helpers';
import { ControllerAgentState } from '@/services/agents/controller-state';
import type { SystemContext } from '@/infra/system-context';

/**
 * ask_user_question on the state side: the whole question list is parked under
 * `runtimeState.pendingInquiry` with the index of the one on screen; every
 * answer (typed, picked, or `[SKIPPED]`) moves to the next question and the
 * parked promise settles with one answer per question.
 */

const q = (message: string, type: InquireQuestion['type'] = 'text'): InquireQuestion => ({ message, type });

let tempDir: string;
let ctx: SystemContext;
let state: ControllerAgentState;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'wayang-inquiry-'));
  ctx = createMockCtx({ sessionDir: tempDir } as never);
  state = new ControllerAgentState(ctx);
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe('ControllerAgentState — ask_user_question', () => {
  it('shows the questions one at a time and settles with one answer per question', async () => {
    const questions = [q('Proceed?', 'confirm'), q('Which framework?', 'select'), q('Anything else?')];
    const answers = state.askInquiry(questions);
    expect(state.get('runtimeState.pendingInquiry')).toEqual({ questions, index: 0 });

    state.resolveInquiry('Yes');
    expect(state.get('runtimeState.pendingInquiry')).toEqual({ questions, index: 1 });
    state.resolveInquiry('[Other] svelte');
    expect(state.get('runtimeState.pendingInquiry')).toEqual({ questions, index: 2 });

    // The last answer clears the prompt and releases the tool call.
    state.resolveInquiry('no');
    expect(state.get('runtimeState.pendingInquiry')).toBeNull();
    await expect(answers).resolves.toEqual(['Yes', '[Other] svelte', 'no']);
  });

  it('skipping is just another answer — skipping every question settles the call', async () => {
    const answers = state.askInquiry([q('A'), q('B')]);
    state.resolveInquiry(INQUIRE_SKIPPED_ANSWER);
    state.resolveInquiry(INQUIRE_SKIPPED_ANSWER);
    await expect(answers).resolves.toEqual([INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER]);
    expect(state.get('runtimeState.pendingInquiry')).toBeNull();
  });

  it('ignores answers that arrive with nothing pending (late double-click, closed prompt)', () => {
    state.resolveInquiry('Yes');
    expect(state.get('runtimeState.pendingInquiry')).toBeNull();

    const answers = state.askInquiry([q('Only one')]);
    state.resolveInquiry('Yes');
    // One answer too many: dropped, the settled result is unchanged.
    expect(() => state.resolveInquiry('Yes again')).not.toThrow();
    return expect(answers).resolves.toEqual(['Yes']);
  });

  it('starts each call with a clean answer list', async () => {
    const first = state.askInquiry([q('First')]);
    state.resolveInquiry('a1');
    await first;

    const second = state.askInquiry([q('Second'), q('Third')]);
    state.resolveInquiry('a2');
    state.resolveInquiry('a3');
    await expect(second).resolves.toEqual(['a2', 'a3']);
  });

  it('a pending inquiry never survives restore — the resolver was in memory only', async () => {
    // What an earlier run left behind (old single-question shape, then the list shape).
    for (const stale of [{ message: 'Proceed?', type: 'confirm' }, { questions: [q('A')], index: 0 }]) {
      writeFileSync(
        join(tempDir, 'runtime-state.json'),
        JSON.stringify({ session: { id: 's1', startedAt: 1 }, notebook: 'keep me', pendingInquiry: stale }),
      );
      const restored = new ControllerAgentState(ctx);
      await restored.restore();
      expect(restored.get('runtimeState.pendingInquiry')).toBeNull();
      expect(restored.get('runtimeState.notebook')).toBe('keep me');
    }
  });
});
