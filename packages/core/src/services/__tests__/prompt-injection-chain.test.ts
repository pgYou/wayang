/**
 * The prompt-injection chain end to end (issue #120):
 *   Supervisor → controller agent   — the user's layer, then the host's;
 *   Supervisor → engine → workers   — the host layer is handed over, and the
 *   worker reads the user's tuning and (third-party) the row's own `prompt`.
 * Observed through the private seams (context manager, stored injection).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { PromptInjection, PromptInjections, WayangConfig, WorkerConfig } from '@wayang-ai/protocol';
import { Supervisor } from '@/services/supervisor';
import { buildThirdPartyRowPrefix } from '@/services/agents/prompts/third-party-prompt';
import type { Logger } from '@/infra/logger';
import type { SkillRegistry } from '@/services/skills/registry';
import { makeTask } from '@/__tests__/helpers';

const baseConfig: WayangConfig = {
  providers: { default: { baseURL: 'http://localhost:1234/v1', apiKey: 'test-key' } },
  models: { default: { provider: 'default', name: 'test-model' } },
  controller: { model: 'default' },
  worker: { model: 'default', maxConcurrency: 3 },
  workers: { cc: { type: 'claude-code', description: 'coding', prompt: 'ROW-P' } },
};

/** The user's role-level tuning, as the settings page would write it. */
const userTuning: WayangConfig = {
  ...baseConfig,
  prompts: {
    controller: { append: 'USER-C' },
    puppet: { append: 'USER-P' },
    thirdParty: { append: 'USER-T' },
  },
};

/** What the host hands to `serverMain`. */
const hostPrompts: PromptInjections = {
  controller: { append: 'HOST-C' },
  puppet: { append: 'HOST-P' },
  thirdParty: { append: 'HOST-T' },
};

type WithSystemPrompt = { contextManager: { getSystemPrompt(): string } };
type ThirdPartyWorker = {
  promptInjection?: PromptInjection;
  config: WorkerConfig;
  skills: SkillRegistry;
  logger: Logger;
};
type EngineInternals = { createWorker(type: string, task: ReturnType<typeof makeTask>): unknown };

const systemPromptOf = (agent: unknown): string => (agent as WithSystemPrompt).contextManager.getSystemPrompt();
const createWorker = (sup: Supervisor, type: string, id: string): unknown =>
  (sup.engine as unknown as EngineInternals).createWorker(type, makeTask(id));

let dataDir: string;
let workspaceDir: string;
const created: Supervisor[] = [];

const makeSupervisor = (config: WayangConfig, prompts?: PromptInjections): Supervisor => {
  const sup = new Supervisor({ config, dataDir, workspaceDir, logLevel: 'silent', prompts });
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

describe('prompt injection chain', () => {
  it('the controller gets the user layer inside the host layer, both ahead of the runtime context', () => {
    const sup = makeSupervisor(userTuning, hostPrompts);
    expect(systemPromptOf(sup.controllerAgent)).toMatch(/# Hard constraints[\s\S]*\n\nUSER-C\n\nHOST-C\n\n# Available workers/);
  });

  it('a puppet worker gets the host layer from the engine and reads the user tuning itself', () => {
    const sup = makeSupervisor(userTuning, hostPrompts);
    expect(systemPromptOf(createWorker(sup, 'puppet', 't-puppet'))).toMatch(
      /# Progress reporting[\s\S]*\n\nUSER-P\n\nHOST-P\n\n# Environment/,
    );
  });

  it('a third-party worker gets the host layer from the engine and keeps the row for its own prompt', () => {
    const sup = makeSupervisor(userTuning, hostPrompts);
    const worker = createWorker(sup, 'cc', 't-cc') as ThirdPartyWorker;
    expect(worker.promptInjection).toEqual({ append: 'HOST-T' });
    expect(worker.config.prompt).toBe('ROW-P');

    // What the worker builds from those at run time: user → row → host.
    const prefix = buildThirdPartyRowPrefix(sup.ctx.config, worker.config, worker.promptInjection, worker.skills, worker.logger);
    expect(prefix.endsWith('</Rules>\n\nUSER-T\n\nROW-P\n\nHOST-T\n\n---\n\n')).toBe(true);
  });

  it('with nothing injected and nothing configured, every prompt is the built-in one', () => {
    const sup = makeSupervisor(baseConfig);
    const controller = systemPromptOf(sup.controllerAgent);
    const puppet = systemPromptOf(createWorker(sup, 'puppet', 't-plain'));
    const claude = createWorker(sup, 'cc', 't-cc-plain') as ThirdPartyWorker;
    for (const prompt of [controller, puppet]) {
      expect(prompt).not.toContain('USER-');
      expect(prompt).not.toContain('HOST-');
    }
    expect(claude.promptInjection).toBeUndefined();
    // The row's own prompt is still read — it is config, not host injection.
    const prefix = buildThirdPartyRowPrefix(sup.ctx.config, claude.config, claude.promptInjection, claude.skills, claude.logger);
    expect(prefix.endsWith('</Rules>\n\nROW-P\n\n---\n\n')).toBe(true);
  });
});
