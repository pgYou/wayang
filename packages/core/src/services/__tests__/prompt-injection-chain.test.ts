/**
 * The prompt injection end to end (issue #120): what a host puts into the
 * three config fields (`controller.prompt`, `worker.prompt`,
 * `workers.<id>.prompt`) — the user's text, then the host's own line, as
 * protocol `withHostPrompts` writes it — reaches each agent's prompt once,
 * ahead of the runtime context. Core adds nothing of its own: the text is
 * read from the agent's own config field and nowhere else.
 * Observed through the private seams (context manager, worker config).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { withHostPrompts, type HostPromptText, type WayangConfig, type WorkerConfig } from '@wayang-ai/protocol';
import { Supervisor } from '@/services/supervisor';
import { buildThirdPartyRowPrefix } from '@/services/agents/prompts/third-party-prompt';
import type { Logger } from '@/infra/logger';
import type { SkillRegistry } from '@/services/skills/registry';
import { makeTask } from '@/__tests__/helpers';

/** The config as the user wrote it — no prompt on any agent. */
const plainConfig: WayangConfig = {
  providers: { default: { baseURL: 'http://localhost:1234/v1', apiKey: 'test-key' } },
  models: { default: { provider: 'default', name: 'test-model' } },
  controller: { model: 'default' },
  worker: { model: 'default', maxConcurrency: 3 },
  workers: {
    cc: { type: 'claude-code', description: 'coding' },
    other: { type: 'claude-code', description: 'another row' },
  },
};

/** The user's prompts, as the settings page and a worker form would write them. */
const userConfig: WayangConfig = {
  ...plainConfig,
  controller: { model: 'default', prompt: 'USER-C' },
  worker: { model: 'default', maxConcurrency: 3, prompt: 'USER-P' },
  workers: { ...plainConfig.workers, cc: { type: 'claude-code', description: 'coding', prompt: 'ROW-P' } },
};

/** What the host itself has to say. */
const hostLines: HostPromptText = { controller: 'HOST-C', puppet: 'HOST-P', thirdParty: 'HOST-T' };

type WithSystemPrompt = { contextManager: { getSystemPrompt(): string } };
type ThirdPartyWorker = { config: WorkerConfig; skills: SkillRegistry; logger: Logger };
type EngineInternals = {
  ctx: { persistence: { addWorker(id: string): unknown } };
  createWorker(type: string, task: ReturnType<typeof makeTask>, own: unknown): unknown;
};

const systemPromptOf = (agent: unknown): string => (agent as WithSystemPrompt).contextManager.getSystemPrompt();
const createWorker = (sup: Supervisor, type: string, id: string): unknown =>
  (sup.engine as unknown as EngineInternals).createWorker(
    type,
    makeTask(id),
    // The engine builds the worker's persistence group before the worker itself.
    (sup.engine as unknown as EngineInternals).ctx.persistence.addWorker(`w-${type}-${id}`),
  );
const prefixOf = (sup: Supervisor, type: string): string => {
  const worker = createWorker(sup, type, `t-${type}`) as ThirdPartyWorker;
  return buildThirdPartyRowPrefix(worker.config, worker.skills, worker.logger);
};

let dataDir: string;
let workspaceDir: string;
const created: Supervisor[] = [];

const makeSupervisor = (config: WayangConfig): Supervisor => {
  const sup = new Supervisor({ config, dataDir, workspaceDir, logLevel: 'silent' });
  created.push(sup);
  return sup;
};

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'wayang-prompt-chain-'));
  workspaceDir = mkdtempSync(join(tmpdir(), 'wayang-prompt-chain-ws-'));
});

afterEach(async () => {
  for (const sup of created.splice(0)) await sup.shutdown().catch(() => undefined);
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(workspaceDir, { recursive: true, force: true });
});

describe('prompt injection', () => {
  it("the controller gets its config field once — the user's text, then the host's line — ahead of the runtime context", () => {
    const sup = makeSupervisor(withHostPrompts(userConfig, hostLines));
    expect(systemPromptOf(sup.controllerAgent)).toMatch(/# Judging and acting[\s\S]*\n\nUSER-C\n\nHOST-C\n\n# Available workers/);
  });

  it('a puppet worker reads `worker.prompt` the same way', () => {
    const sup = makeSupervisor(withHostPrompts(userConfig, hostLines));
    expect(systemPromptOf(createWorker(sup, 'puppet', 't-puppet'))).toMatch(
      /# When things go wrong[\s\S]*\n\nUSER-P\n\nHOST-P\n\n# Environment/,
    );
  });

  it('a third-party worker reads its own row, and only its own row', () => {
    const sup = makeSupervisor(withHostPrompts(userConfig, hostLines));
    expect(prefixOf(sup, 'cc').endsWith('</Rules>\n\nROW-P\n\nHOST-T\n\n---\n\n')).toBe(true);
    expect(prefixOf(sup, 'other').endsWith('</Rules>\n\nHOST-T\n\n---\n\n')).toBe(true);
  });

  it("the user's text alone is enough when the host says nothing", () => {
    const sup = makeSupervisor(withHostPrompts(userConfig, {}));
    expect(systemPromptOf(sup.controllerAgent)).toMatch(/# Judging and acting[\s\S]*\n\nUSER-C\n\n# Available workers/);
    expect(prefixOf(sup, 'cc').endsWith('</Rules>\n\nROW-P\n\n---\n\n')).toBe(true);
    // The row without a prompt of its own stays the built-in rules.
    expect(prefixOf(sup, 'other').endsWith('</Rules>\n\n---\n\n')).toBe(true);
  });

  it('with no prompt on any agent, every prompt is the built-in one', () => {
    const sup = makeSupervisor(withHostPrompts(plainConfig, {}));
    const controller = systemPromptOf(sup.controllerAgent);
    const puppet = systemPromptOf(createWorker(sup, 'puppet', 't-plain'));
    for (const prompt of [controller, puppet, prefixOf(sup, 'cc')]) expect(prompt).not.toContain('HOST-');
    expect(prefixOf(sup, 'cc')).toMatch(/^<Rules>\n[\s\S]*<\/Rules>\n\n---\n\n$/);
  });
});
