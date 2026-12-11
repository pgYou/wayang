/**
 * Issue #122 §2.6: the built-in default prompt carries the simple-verification
 * guidance for the controller read tools — when to verify a worker's report
 * (and when not), how to keep a check small and fast, and the rule that a
 * refusal (policy or per-turn read limit) is final.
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

describe('buildControllerSystemPrompt: verifying worker output (issue #122 §2.6)', () => {
  it('contains the section header naming both tools', () => {
    const p = prompt();
    expect(p).toContain('## Verifying worker output (read_file, search_content)');
    // The section sits after the search_files exploration section (same
    // Planning tools block, §2.6: "在 ## Exploring the codebase 之后加一小节").
    expect(p.indexOf('## Exploring the codebase (search_files)')).toBeGreaterThan(-1);
    expect(p.indexOf('## Verifying worker output')).toBeGreaterThan(
      p.indexOf('## Exploring the codebase (search_files)'),
    );
  });

  it('carries the when-to-verify and when-not-to-verify points', () => {
    const p = prompt();
    expect(p).toContain('When to verify:');
    expect(p).toContain('A worker reports a file change as done, and the change matters to what the user asked for');
    expect(p).toContain('The report is vague or contradicts an earlier result');
    expect(p).toContain('When not to verify:');
    expect(p).toContain('Routine or low-risk steps, and results the user can see directly');
  });

  it('keeps the check small and names the read tools and line narrowing', () => {
    const p = prompt();
    expect(p).toContain('one search to locate, one short read to confirm');
    expect(p).toContain('search_content with a narrow path, or search_files');
    expect(p).toContain('read only the lines you need (offset / limit)');
    expect(p).toContain('A few reads per deliverable');
    expect(p).toContain('a build or a test run is a worker task — dispatch it');
  });

  it('states that policy and per-turn-limit refusals are final', () => {
    const p = prompt();
    expect(p).toContain(
      'Refusals are final: a read refused by policy or by the per-turn read limit is not retried with another path',
    );
  });
});
