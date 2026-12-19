/**
 * Baselines of the three built-in prompts (issue #120). A change to a prompt
 * shows up here as a snapshot diff, so it gets reviewed instead of slipping
 * in. The inputs are pinned: a frozen clock in UTC, a fixed shell, no
 * workers, no skills, no rules file. The Environment section's two
 * machine-dependent facts (platform, home) are masked before snapshotting.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as os from 'node:os';
import { SkillRegistry } from '@/services/skills/registry';
import { buildControllerSystemPrompt } from '@/services/agents/prompts/controller-prompt';
import { buildWorkerSystemPrompt } from '@/services/agents/prompts/worker-prompt';
import { buildThirdPartyPrompt } from '@/services/agents/prompts/third-party-prompt';
import { createMockCtx } from '@/__tests__/helpers';

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  vi.stubEnv('TZ', 'UTC');
  vi.stubEnv('SHELL', '/bin/zsh');
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** The Environment section names the platform and the home directory: mask both. */
function maskMachine(prompt: string): string {
  return prompt
    .replace(`- OS: ${os.platform()} (${os.arch()})`, '- OS: <platform>')
    .replace(`- Home: ${os.homedir()}`, '- Home: <home>');
}

describe('built-in prompts: baselines', () => {
  const skills = new SkillRegistry([]);
  // Fixed, never-created paths: no rules file is found, and the Environment
  // section does not depend on where the suite runs.
  const workspaceDir = '/tmp/wayang-prompt-baseline/ws';
  const ctx = createMockCtx({ sessionDir: '/tmp/wayang-prompt-baseline/sessions/s-1', workspaceDir });

  it('controller system prompt', () => {
    expect(maskMachine(buildControllerSystemPrompt(ctx, skills))).toMatchSnapshot('controller');
  });

  it('worker system prompt', () => {
    expect(maskMachine(buildWorkerSystemPrompt(ctx, skills, workspaceDir))).toMatchSnapshot('worker');
  });

  it('third-party first-message prefix', () => {
    expect(buildThirdPartyPrompt(skills)).toMatchSnapshot('third-party');
  });
});
