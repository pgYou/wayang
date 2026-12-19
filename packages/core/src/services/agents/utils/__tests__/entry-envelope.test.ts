import { describe, it, expect } from 'vitest';
import { syncStepTimestamps, type TurnEnvelope } from '@/services/agents/utils/entry-envelope';
import type { AssistantEntry, ConversationEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType } from '@wayang-ai/protocol';
import { ControllerAgentState } from '@/services/agents/controller-state';
import { createMockCtx } from '@/__tests__/helpers';
import { MemoryPersistenceManager } from '@/__tests__/helpers/memory-persistence';

const makeUser = (uuid: string): UserEntry => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 's1',
  timestamp: new Date().toISOString(),
  message: { role: 'user', content: 'hi' },
});

/**
 * Turn lineage is stamped by the agent state's append methods (issue #124):
 * begin a turn, append, read back what the list stored.
 */
function stamped<T extends ConversationEntry>(entry: T, env: TurnEnvelope | undefined): T {
  const state = new ControllerAgentState(createMockCtx({ persistence: new MemoryPersistenceManager() } as any));
  if (env) state.beginTurn(env);
  state.appendEntry(entry);
  return state.readConversation()[0] as T;
}

describe('turn envelope (stamped by the agent state)', () => {
  const env = {
    turnId: 'T1',
    rootTurnId: 'R1',
    causationId: 'sig-1',
    actor: { kind: 'controller' as const, id: 'ctrl' },
  };

  it('fills turn lineage on a bare entry', () => {
    const entry = stamped(makeUser('u1'), env);
    expect(entry.turnId).toBe('T1');
    expect(entry.rootTurnId).toBe('R1');
    expect(entry.causationId).toBe('sig-1');
    expect(entry.actor).toEqual({ kind: 'controller', id: 'ctrl' });
  });

  it('never overwrites fields the producer already set', () => {
    const base = makeUser('u1');
    base.turnId = 'OWN';
    base.rootTurnId = 'OWN-ROOT';
    base.causationId = 'OWN-CAUSE';
    base.actor = { kind: 'worker', id: 'w1', taskId: 't1' };
    const entry = stamped(base, env);
    expect(entry.turnId).toBe('OWN');
    expect(entry.rootTurnId).toBe('OWN-ROOT');
    expect(entry.causationId).toBe('OWN-CAUSE');
    expect(entry.actor).toEqual({ kind: 'worker', id: 'w1', taskId: 't1' });
  });

  it('is a no-op without an envelope', () => {
    const entry = stamped(makeUser('u1'), undefined);
    expect(entry.turnId).toBeUndefined();
  });

  it('stamps workspaceSlug from the envelope', () => {
    const entry = stamped(makeUser('u1'), { turnId: 'T1', workspaceSlug: 'my-repo' });
    expect(entry.workspaceSlug).toBe('my-repo');
  });

  it('never overwrites a workspaceSlug the producer already set', () => {
    const base = makeUser('u1');
    base.workspaceSlug = 'own-repo';
    const entry = stamped(base, { turnId: 'T1', workspaceSlug: 'other-repo' });
    expect(entry.workspaceSlug).toBe('own-repo');
  });

  it('leaves workspaceSlug absent when the envelope carries none', () => {
    const entry = stamped(makeUser('u1'), { turnId: 'T1' });
    expect(entry.workspaceSlug).toBeUndefined();
    expect('workspaceSlug' in entry).toBe(false);
  });

  it('round-trips workspaceSlug through JSON', () => {
    const entry = stamped(makeUser('u1'), { turnId: 'T1', workspaceSlug: 'my-repo' });
    const parsed = JSON.parse(JSON.stringify(entry)) as UserEntry;
    expect(parsed.workspaceSlug).toBe('my-repo');
    expect(parsed.turnId).toBe('T1');
  });
});

describe('syncStepTimestamps', () => {
  it('mirrors timing into envelope timestamps', () => {
    const entry: AssistantEntry = {
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: 'x' },
      timing: { startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:01.000Z', durationMs: 1000 },
    };
    syncStepTimestamps(entry);
    expect(entry.startedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(entry.endedAt).toBe('2026-01-01T00:00:01.000Z');
  });

  it('leaves entries without timing untouched', () => {
    const entry: AssistantEntry = {
      type: EEntryType.Assistant,
      uuid: 'a1',
      parentUuid: null,
      sessionId: 's1',
      timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: 'x' },
    };
    syncStepTimestamps(entry);
    expect(entry.startedAt).toBeUndefined();
    expect(entry.endedAt).toBeUndefined();
  });
});
