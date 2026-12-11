// Per-turn read budget (issue #122 §2.5): the three read tools share one
// counter per controller turn; past the limit a call returns an [ERROR]
// string WITHOUT executing; the counter resets at each turn boundary;
// `null` disables the layer entirely; malformed limits fail validation.

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_READ_LIMIT_PER_TURN,
  TurnReadBudget,
  assertValidControllerReadLimit,
  resolveTurnReadBudget,
  wrapReadBudget,
} from '@/services/agents/utils/turn-read-budget';

/** A spy tool: counts executions, returns the args it saw. */
function spyTool(name: string, log: string[]) {
  return {
    description: name,
    execute: async (args: unknown, options?: { toolCallId?: string }) => {
      log.push(name);
      return `ran:${name}:${JSON.stringify(args)}:${options?.toolCallId ?? 'none'}`;
    },
  };
}

describe('assertValidControllerReadLimit', () => {
  it('accepts a positive integer and null', () => {
    expect(() => assertValidControllerReadLimit({ perTurn: 5 })).not.toThrow();
    expect(() => assertValidControllerReadLimit({ perTurn: 1 })).not.toThrow();
    expect(() => assertValidControllerReadLimit({ perTurn: null })).not.toThrow();
  });

  it('rejects values that are not positive integers', () => {
    for (const perTurn of [0, -1, 2.5, Number.NaN, '3' as unknown as number]) {
      expect(() => assertValidControllerReadLimit({ perTurn })).toThrow(/positive integer or null/);
    }
  });
});

describe('resolveTurnReadBudget', () => {
  it('defaults to 5 per turn when nothing is injected', () => {
    expect(resolveTurnReadBudget(undefined)?.perTurn).toBe(DEFAULT_READ_LIMIT_PER_TURN);
    expect(DEFAULT_READ_LIMIT_PER_TURN).toBe(5);
  });

  it('returns undefined (no budget layer) for perTurn: null', () => {
    expect(resolveTurnReadBudget({ perTurn: null })).toBeUndefined();
  });

  it('uses the injected number verbatim', () => {
    expect(resolveTurnReadBudget({ perTurn: 9 })?.perTurn).toBe(9);
  });
});

describe('wrapReadBudget', () => {
  it('allows the first 5 calls, blocks the 6th on — the tool never runs', async () => {
    const log: string[] = [];
    const tools = wrapReadBudget(
      { search_files: spyTool('search_files', log) },
      new TurnReadBudget(5),
    );
    for (let i = 0; i < 5; i += 1) {
      const result = await tools.search_files.execute({ pattern: '*' }, { toolCallId: `t${i}` });
      expect(result).toBe(`ran:search_files:{"pattern":"*"}:t${i}`);
    }
    const blocked = await tools.search_files.execute({ pattern: '*' }, { toolCallId: 't5' });
    expect(blocked).toMatch(/^\[ERROR\] search_files: /);
    expect(blocked).toContain('file-read limit for this turn reached (5)');
    expect(blocked).toContain('per turn');
    expect(blocked).toContain('add_task');
    expect(log).toHaveLength(5);
  });

  it('one shared counter across the three read tools', async () => {
    const log: string[] = [];
    const tools = wrapReadBudget(
      {
        search_files: spyTool('search_files', log),
        read_file: spyTool('read_file', log),
        search_content: spyTool('search_content', log),
      },
      new TurnReadBudget(3),
    );
    await tools.search_files.execute({});
    await tools.read_file.execute({});
    await tools.search_content.execute({});
    const blocked = await tools.read_file.execute({});
    expect(blocked).toMatch(/^\[ERROR\] read_file: /);
    expect(log).toHaveLength(3);
  });

  it('tools outside the budget list are not counted and never blocked', async () => {
    const log: string[] = [];
    const tools = wrapReadBudget(
      {
        add_task: spyTool('add_task', log),
        list_tasks: spyTool('list_tasks', log),
        passthrough: { description: 'no execute' },
      },
      new TurnReadBudget(1),
    );
    await tools.add_task.execute({});
    await tools.list_tasks.execute({});
    await tools.add_task.execute({});
    expect(log).toHaveLength(3);
    expect(tools.passthrough).toEqual({ description: 'no execute' });
  });

  it('beginTurn resets the counter', async () => {
    const log: string[] = [];
    const budget = new TurnReadBudget(1);
    const tools = wrapReadBudget({ search_files: spyTool('search_files', log) }, budget);
    await tools.search_files.execute({});
    const blocked = await tools.search_files.execute({});
    expect(blocked).toMatch(/^\[ERROR\]/);
    // New wake-up: the count starts over.
    budget.beginTurn();
    const again = await tools.search_files.execute({});
    expect(again).toBe('ran:search_files:{}:none');
    expect(log).toHaveLength(2);
  });

  it('counted at call time — refused and retried calls burn budget too', async () => {
    const log: string[] = [];
    const tools = wrapReadBudget(
      { search_files: spyTool('search_files', log) },
      new TurnReadBudget(2),
    );
    await tools.search_files.execute({});
    // A refusal-shaped result (gate refusal, error) still consumed a slot.
    await tools.search_files.execute({});
    const third = await tools.search_files.execute({});
    expect(third).toMatch(/^\[ERROR\]/);
    expect(log).toHaveLength(2);
  });

  it('passes args and options through to the original execute', async () => {
    const seen: unknown[][] = [];
    const tools = wrapReadBudget(
      {
        read_file: {
          description: 'd',
          execute: async (args: unknown, options?: { toolCallId?: string }) => {
            seen.push([args, options]);
            return 'ok';
          },
        },
      },
      new TurnReadBudget(5),
    );
    await tools.read_file.execute({ path: 'a.txt' }, { toolCallId: 'tc7' });
    expect(seen[0]).toEqual([{ path: 'a.txt' }, { toolCallId: 'tc7' }]);
  });
});

describe('wrapReadBudget inside recordToolCalls (agent-base layering)', () => {
  it('a blocked call still gets an execution record — failed, not silent', async () => {
    // Mirrors agent-base: recordToolCalls wraps the budget layer from the
    // outside, so over-limit calls land in the transcript as failed calls.
    const { ToolCallRecorder, recordToolCalls } = await import(
      '@/services/agents/utils/tool-call-recorder'
    );
    const log: string[] = [];
    const recorder = new ToolCallRecorder();
    const tools = recordToolCalls(
      wrapReadBudget({ search_files: spyTool('search_files', log) }, new TurnReadBudget(1)),
      recorder,
    );
    await tools.search_files.execute({}, { toolCallId: 'tc1' });
    const blocked = await tools.search_files.execute({}, { toolCallId: 'tc2' });
    expect(blocked).toMatch(/^\[ERROR\]/);
    expect(log).toHaveLength(1);
    expect(recorder.lookup('tc1')).toMatchObject({ status: 'succeeded' });
    expect(recorder.lookup('tc2')).toMatchObject({ status: 'failed', errorType: 'ToolError' });
  });
});
