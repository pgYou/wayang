/**
 * Issue #122 §2.6: the built-in default prompt carries the simple-verification
 * guidance for the controller read tools — when to verify a worker's report
 * (and when not), how to keep a check small and fast, and the rule that a
 * refusal (policy or per-turn read limit) is final. It lives in the
 * "Checking and troubleshooting" section.
 */
import { describe, it, expect } from 'vitest';
import { buildControllerSystemPrompt } from '@/services/agents/prompts/controller-prompt';
import { createMockCtx } from '@/__tests__/helpers';
import { SkillRegistry } from '@/services/skills/registry';
import type { WayangConfig } from '@wayang-ai/protocol/types/config';

const skills = new SkillRegistry([]);

function prompt(): string {
  const ctx = createMockCtx({
    config: { providers: {}, controller: {}, worker: {} } as WayangConfig,
  });
  return buildControllerSystemPrompt(ctx, skills);
}

describe('buildControllerSystemPrompt: checking worker output (issue #122 §2.6)', () => {
  it('keeps the guidance in the checking section, which follows the signals it is used on', () => {
    const p = prompt();
    expect(p).toContain('# Checking and troubleshooting');
    expect(p.indexOf('# Checking and troubleshooting')).toBeGreaterThan(p.indexOf('# When a worker signals'));
  });

  it('carries when to check and when not to check', () => {
    const p = prompt();
    expect(p).toContain(
      'Check the key change yourself when a worker reports a file change as done and it matters to what the user asked for, or when the report is vague or contradicts an earlier result',
    );
    expect(p).toContain('Routine, low-risk steps and results the user can see directly need no check');
  });

  it('keeps the check small and names the read tools and line narrowing', () => {
    const p = prompt();
    expect(p).toContain(
      'one search to locate (search_content with a narrow path, or search_files), one short read_file to confirm, reading only the lines you need (offset / limit)',
    );
    expect(p).toContain('Everything you read stays in your context for the rest of the session');
    expect(p).toContain('A few reads per deliverable; a check that needs more, a build or a test run, is a worker task — dispatch it');
  });

  it('states that policy and per-turn-limit refusals are final', () => {
    const p = prompt();
    expect(p).toContain(
      "A read refused by policy or by the per-turn read limit is final. Don't retry it through another path",
    );
  });
});
