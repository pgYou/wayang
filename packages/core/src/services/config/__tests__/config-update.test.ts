// Direct unit tests for ConfigUpdateService (monorepo-design 4.1 运行时热更)
// — the semantics behind the eight RPC methods: declared-value in-place
// mutation, validate-on-clone, strict duplicate rejection, reference-list
// removal rejection, and reference-graph-derived impact lists.

import { describe, it, expect } from 'vitest';
import { ConfigUpdateService, removeProviderBlockers, removeModelBlockers, applyConfigUpdate } from '@/services/config/config-update';
import { parseConfigUpdateRequest, type ModelReasoning, type WayangConfig } from '@wayang-ai/protocol';
import { RpcError, RPC_ERROR } from '@wayang-ai/protocol/rpc/protocol';

/**
 * One config exercising every reference shape:
 * - models.fast / models.big sit on provider `main`;
 * - controller.model names models.fast (key ref — the entry is the blocker);
 * - worker.model is a `main/gpt` composite (direct provider ref);
 * - workers.codex.model is an inline entry on `main`;
 * - workers.research.model is an inline entry on `other`.
 */
function makeConfig(): WayangConfig {
  return {
    providers: {
      main: { type: 'openai-compatible', baseURL: 'http://main', apiKey: 'k1' },
      other: { type: 'openai-compatible', baseURL: 'http://other', apiKey: 'k2' },
    },
    models: {
      fast: { provider: 'main', name: 'gpt-mini', contextWindowTokens: 128_000 },
      big: { provider: 'main', name: 'gpt-big', contextWindowTokens: 200_000 },
    },
    controller: { model: 'fast' },
    worker: { model: 'main/gpt', maxConcurrency: 1 },
    workers: {
      codex: { type: 'claude-code', description: 'coding', model: { provider: 'main', name: 'codex-model' } },
      research: { type: 'claude-code', description: 'research', model: { provider: 'other', name: 'research-model' } },
    },
  };
}

/** Expect a structured rejection and return its payload. */
function rejectionOf(fn: () => unknown): { reason: string; detail: string; blockers: Array<{ site: string; kind: string }> } {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(RpcError);
    const rpcErr = err as RpcError;
    expect(rpcErr.code).toBe(RPC_ERROR.INVALID_PARAMS);
    return rpcErr.data as { reason: string; detail: string; blockers: Array<{ site: string; kind: string }> };
  }
  throw new Error('expected the call to reject');
}

describe('ConfigUpdateService: updateProvider', () => {
  it('mutates the declared value in place — object identity preserved, no downstream rewrite', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const providersRef = config.providers;

    const result = service.updateProvider('main', { baseURL: 'http://new-main' });

    // In place: the SAME config object and the SAME providers record carry
    // the new value — consumers reading ctx.config see it at their boundary.
    expect(config.providers).toBe(providersRef);
    expect(config.providers.main.baseURL).toBe('http://new-main');
    // No cascade: models entries and bindings are untouched copies-by-reference.
    expect(config.models!.fast.provider).toBe('main');
    expect(config.controller.model).toBe('fast');
    // Impact list: the bindings that resolve through `main` (worker composite
    // + codex inline), each with its effect boundary. controller.model goes
    // through models.fast, so it is affected as well — the graph is derived
    // from the BINDING's resolution, not the entry it names.
    expect(result.affected).toEqual([
      { kind: 'controller', via: 'fast', effective: 'next-turn' },
      { kind: 'worker', via: 'main/gpt', effective: 'next-spawn' },
      { kind: 'workerRow', workerId: 'codex', via: 'inline', effective: 'next-spawn' },
    ]);
  });

  it('rejects an unknown provider and leaves the config untouched', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.updateProvider('nope', { baseURL: 'http://x' }));
    expect(payload.reason).toBe('not-found');
    expect(config.providers.main.baseURL).toBe('http://main');
  });

  it('validates the patch through the shared protocol validator — invalid values reject without partial writes', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.updateProvider('main', { apiKey: '' }));
    expect(payload.reason).toBe('invalid');
    expect(payload.detail).toContain('apiKey');
    // apiKey is required non-empty by validateConfig → the live config must
    // still carry the old value.
    expect(config.providers.main.apiKey).toBe('k1');
  });
});

describe('ConfigUpdateService: updateModel', () => {
  it('patches only whitelisted fields and returns the key-bound bindings', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const result = service.updateModel('fast', { temperature: 0.3, maxOutputTokens: 512 });

    expect(config.models!.fast.temperature).toBe(0.3);
    expect(config.models!.fast.maxOutputTokens).toBe(512);
    expect(config.models!.fast.contextWindowTokens).toBe(128_000); // untouched
    // Only controller.model names the key 'fast' (worker.model is a composite).
    expect(result.affected).toEqual([{ kind: 'controller', via: 'fast', effective: 'next-turn' }]);
  });

  it('rejects a provider retarget to an unknown provider (validator, no partial write)', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.updateModel('fast', { provider: 'ghost' }));
    expect(payload.reason).toBe('invalid');
    expect(payload.detail).toContain('models.fast.provider');
    expect(config.models!.fast.provider).toBe('main');
  });

  it('rejects an unknown model key', () => {
    const service = new ConfigUpdateService(makeConfig());
    expect(rejectionOf(() => service.updateModel('ghost', { temperature: 1 })).reason).toBe('not-found');
  });

  // #153 follow-up: a model's reasoning levels + map hot-update like the other
  // model fields, replaced whole, and are validated before anything is written.
  it('updateModel sets a model\'s reasoning whole, then replaces it on a later update', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const toggle: ModelReasoning = { levels: ['disabled', 'enabled'], map: { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } } };

    service.updateModel('big', { reasoning: toggle });
    expect(config.models!.big.reasoning).toEqual(toggle);

    service.updateModel('big', { reasoning: { levels: [] } });
    expect(config.models!.big.reasoning).toEqual({ levels: [] });
    expect(config.models!.big.contextWindowTokens).toBe(200_000); // untouched
  });

  it('updateModel rejects a broken reasoning declaration and writes nothing', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.updateModel('big', { reasoning: { levels: ['low', 'high'], map: { low: { reasoning_effort: 'low' } } } }));
    expect(payload.reason).toBe('invalid');
    expect(payload.detail).toContain('models.big.reasoning: level high has no entry in the reasoning map');
    expect(config.models!.big).not.toHaveProperty('reasoning');
  });
});

describe('ConfigUpdateService: addProvider / addModel — strict duplicates', () => {
  it('addProvider inserts a validated entry with an empty impact list', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const result = service.addProvider('extra', { type: 'openai-compatible', baseURL: 'http://extra', apiKey: 'kx' });

    expect(config.providers.extra).toEqual({ type: 'openai-compatible', baseURL: 'http://extra', apiKey: 'kx' });
    expect(result.affected).toEqual([]); // nothing references a brand-new entry
  });

  it('addProvider strictly rejects an existing name — no overwrite', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.addProvider('main', { type: 'openai-compatible', baseURL: 'http://x', apiKey: 'k' }));
    expect(payload.reason).toBe('duplicate');
    expect(config.providers.main.baseURL).toBe('http://main'); // unchanged
  });

  it('addModel registers the entry; nothing references it yet', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const result = service.addModel('m2', { provider: 'other', name: 'model-2', contextWindowTokens: 64_000 });

    expect(config.models!.m2).toEqual({ provider: 'other', name: 'model-2', contextWindowTokens: 64_000 });
    expect(result.affected).toEqual([]);
  });

  it('addModel strictly rejects an existing key', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    expect(rejectionOf(() => service.addModel('fast', { provider: 'main', name: 'x', contextWindowTokens: 1 })).reason).toBe('duplicate');
    expect(config.models!.fast.name).toBe('gpt-mini');
  });

  it('addModel rejects a definition whose provider does not exist (validator)', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.addModel('m2', { provider: 'ghost', name: 'x', contextWindowTokens: 64_000 }));
    expect(payload.reason).toBe('invalid');
    expect(config.models!.m2).toBeUndefined();
  });
});

describe('ConfigUpdateService: removals — reference integrity, no cascade, no force', () => {
  it('removeProvider is refused with the reference list while models/bindings point at it', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const payload = rejectionOf(() => service.removeProvider('main'));

    expect(payload.reason).toBe('referenced');
    // models.fast + models.big name the provider; worker.model (composite
    // main/gpt) and workers.codex.model (inline on main) reference it
    // directly; controller.model goes through models.fast, so the ENTRY is
    // its blocker, not the binding.
    expect(payload.blockers).toEqual([
      { site: 'models.fast', kind: 'models' },
      { site: 'models.big', kind: 'models' },
      { site: 'worker.model', kind: 'binding' },
      { site: 'workers.codex.model', kind: 'binding' },
    ]);
    // No mutation on refusal.
    expect(config.providers.main).toBeDefined();
    expect(config.models!.fast.provider).toBe('main');
  });

  it('removeProvider succeeds once nothing references it, and the removal is real', () => {
    const config = makeConfig();
    delete config.workers!.research; // the research row was the only reference to 'other'
    const service = new ConfigUpdateService(config);

    const result = service.removeProvider('other');

    expect(result.affected).toEqual([]); // nothing referenced it — that is why it could go
    expect(config.providers.other).toBeUndefined();
    // The removal is real: re-adding the same name succeeds afterwards.
    expect(() => service.addProvider('other', { type: 'openai-compatible', baseURL: 'http://other2', apiKey: 'k' })).not.toThrow();
    expect(config.providers.other.baseURL).toBe('http://other2');
  });

  it('removeModel is refused with the binding list while a binding names the key', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const payload = rejectionOf(() => service.removeModel('fast'));

    expect(payload.reason).toBe('referenced');
    expect(payload.blockers).toEqual([{ site: 'controller.model', kind: 'binding' }]);
    expect(config.models!.fast).toBeDefined();
  });

  it('removeModel succeeds once unbound; a second removal is not-found', () => {
    const config = makeConfig();
    config.controller.model = 'big'; // unbind from 'fast'
    const service = new ConfigUpdateService(config);

    const result = service.removeModel('fast');
    expect(result.affected).toEqual([]);
    expect(config.models!.fast).toBeUndefined();

    expect(rejectionOf(() => service.removeModel('fast')).reason).toBe('not-found');
  });
});

describe('ConfigUpdateService: updateControllerModel / updateWorkerSettings', () => {
  it('updateControllerModel rebinds the controller binding with a next-turn impact', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const result = service.updateControllerModel({ model: 'big' });

    expect(config.controller.model).toBe('big');
    expect(result.affected).toEqual([{ kind: 'controller', via: 'big', effective: 'next-turn' }]);
  });

  it('updateControllerModel rejects an unknown model key through the validator', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.updateControllerModel({ model: 'ghost' }));
    expect(payload.reason).toBe('invalid');
    expect(payload.detail).toContain('controller.model');
    expect(config.controller.model).toBe('fast');
  });

  it('updateWorkerSettings patches model/maxConcurrency/toolChoice lazily-consumed values', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const result = service.updateWorkerSettings({ model: 'fast', maxConcurrency: 3, toolChoice: 'auto' });

    expect(config.worker.model).toBe('fast');
    expect(config.worker.maxConcurrency).toBe(3);
    expect(config.worker.toolChoice).toBe('auto');
    expect(result.affected).toEqual([{ kind: 'worker', via: 'fast', effective: 'next-spawn' }]);
  });

  it('updateWorkerSettings rejects an unknown worker model ref (validator, no partial write)', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.updateWorkerSettings({ model: 'ghost' }));
    expect(payload.reason).toBe('invalid');
    expect(config.worker.model).toBe('main/gpt');
    expect(config.worker.maxConcurrency).toBe(1);
  });
});

// #153: role-level reasoning effort rides the two existing binding methods
// (D5: extend both methods with an explicit null reset).
describe('ConfigUpdateService: role-level reasoningEffort (#153)', () => {
  it('updateControllerModel({reasoningEffort}) sets the effort and leaves the binding alone', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const result = service.updateControllerModel({ reasoningEffort: 'high' });

    expect(config.controller.reasoningEffort).toBe('high');
    expect(config.controller.model).toBe('fast');
    expect(result.affected).toEqual([{ kind: 'controller', via: 'fast', effective: 'next-turn' }]);
  });

  it('updateControllerModel({model, reasoningEffort}) rebinds and sets the effort in one validated step', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const result = service.updateControllerModel({ model: 'big', reasoningEffort: 'low' });

    expect(config.controller.model).toBe('big');
    expect(config.controller.reasoningEffort).toBe('low');
    expect(result.affected).toEqual([{ kind: 'controller', via: 'big', effective: 'next-turn' }]);
  });

  it('keeps omitted values, then deletes both efforts without touching other fields', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    service.updateControllerModel({ reasoningEffort: 'none' });
    service.updateWorkerSettings({ reasoningEffort: 'high' });
    service.updateControllerModel({ model: 'big' });
    service.updateWorkerSettings({ maxConcurrency: 4 });
    expect(config.controller.reasoningEffort).toBe('none');
    expect(config.worker.reasoningEffort).toBe('high');

    service.updateControllerModel({ model: 'fast', reasoningEffort: null });
    expect(config.controller.model).toBe('fast');
    expect(config.controller).not.toHaveProperty('reasoningEffort');
    expect(config.worker.reasoningEffort).toBe('high');
    service.updateWorkerSettings({ reasoningEffort: null });
    expect(config.worker).not.toHaveProperty('reasoningEffort');
    expect(config.worker.maxConcurrency).toBe(4);
  });

  it('rejects invalid bindings without clearing either effort', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    service.updateControllerModel({ reasoningEffort: 'high' });
    service.updateWorkerSettings({ reasoningEffort: 'low' });
    const bad = { model: 'ghost', reasoningEffort: null };
    expect(() => service.updateControllerModel(bad)).toThrow();
    expect(() => service.updateWorkerSettings(bad)).toThrow();
    expect(config.controller.reasoningEffort).toBe('high');
    expect(config.worker.reasoningEffort).toBe('low');
  });

  it('updateControllerModel rejects an effort with an invalid label and writes nothing (no partial write)', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    // Bypass the wire parser on purpose: the validator on the candidate is the
    // last line of defence for hosts calling the service directly.
    const payload = rejectionOf(() => service.updateControllerModel({ model: 'big', reasoningEffort: 'constructor' as never }));
    expect(payload.reason).toBe('invalid');
    expect(payload.detail).toContain('controller.reasoningEffort must be a valid');
    expect(config.controller.model).toBe('fast');
    expect(config.controller.reasoningEffort).toBeUndefined();
  });

  it('updateWorkerSettings({reasoningEffort}) sets the puppet effort next to the other settings', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    const result = service.updateWorkerSettings({ reasoningEffort: 'max' });

    expect(config.worker.reasoningEffort).toBe('max');
    expect(config.worker.model).toBe('main/gpt');
    expect(result.affected).toEqual([{ kind: 'worker', via: 'main/gpt', effective: 'next-spawn' }]);
  });

  it('updateWorkerSettings rejects an effort with an invalid label and leaves the live config untouched', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const payload = rejectionOf(() => service.updateWorkerSettings({ maxConcurrency: 5, reasoningEffort: 7 as never }));
    expect(payload.reason).toBe('invalid');
    expect(payload.detail).toContain('worker.reasoningEffort must be a valid');
    expect(config.worker.maxConcurrency).toBe(1);
    expect(config.worker.reasoningEffort).toBeUndefined();
  });

  it('a later effort-only update keeps the previously set binding', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    service.updateControllerModel({ model: 'big', reasoningEffort: 'low' });

    service.updateControllerModel({ reasoningEffort: 'high' });

    expect(config.controller.model).toBe('big');
    expect(config.controller.reasoningEffort).toBe('high');
  });
});

// #153 follow-up: a role's extra request-body fields ride the same two
// methods — omit keeps, null deletes, an object replaces whole.
describe('ConfigUpdateService: role-level requestParams', () => {
  it('sets, replaces whole and deletes — each role on its own', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    service.updateControllerModel({ requestParams: { enable_thinking: false, top_k: 5 } });
    service.updateWorkerSettings({ requestParams: { thinking: { type: 'disabled' } } });
    expect(config.controller.requestParams).toEqual({ enable_thinking: false, top_k: 5 });
    expect(config.worker.requestParams).toEqual({ thinking: { type: 'disabled' } });

    // A later object replaces the previous one — it is not merged into it.
    service.updateControllerModel({ model: 'big', requestParams: { reasoning_effort: 'low' } });
    expect(config.controller.model).toBe('big');
    expect(config.controller.requestParams).toEqual({ reasoning_effort: 'low' });

    service.updateControllerModel({ requestParams: null });
    expect(config.controller).not.toHaveProperty('requestParams');
    expect(config.controller.model).toBe('big');
    expect(config.worker.requestParams).toEqual({ thinking: { type: 'disabled' } });
  });

  it('rejects a request-structure key or a non-object and leaves the live config untouched', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);

    // Bypass the wire parser on purpose: the validator on the candidate is the
    // last line of defence for hosts calling the service directly.
    const controller = rejectionOf(() => service.updateControllerModel({ model: 'big', requestParams: { messages: [] } }));
    expect(controller.reason).toBe('invalid');
    expect(controller.detail).toContain('controller.requestParams must not override "messages"');
    expect(config.controller.model).toBe('fast');
    expect(config.controller).not.toHaveProperty('requestParams');

    const worker = rejectionOf(() => service.updateWorkerSettings({ requestParams: 'x' as never }));
    expect(worker.detail).toContain('worker.requestParams must be an object');
  });
});

describe('applyConfigUpdate dispatch + parser integration', () => {
  it('routes a parsed wire request to the right service method', () => {
    const config = makeConfig();
    const service = new ConfigUpdateService(config);
    const request = parseConfigUpdateRequest('update_provider', { name: 'main', patch: { apiKey: 'new-key' } });

    const result = applyConfigUpdate(service, request);

    expect(config.providers.main.apiKey).toBe('new-key');
    expect(result.affected.length).toBe(3);
  });
});

describe('blocker derivation helpers (exported for hosts/tests)', () => {
  it('removeProviderBlockers distinguishes entry references from direct binding references', () => {
    expect(removeProviderBlockers(makeConfig(), 'main').map((b) => b.site)).toEqual([
      'models.fast', 'models.big', 'worker.model', 'workers.codex.model',
    ]);
    expect(removeProviderBlockers(makeConfig(), 'other').map((b) => b.site)).toEqual(['workers.research.model']);
  });

  it('removeModelBlockers lists only bindings that NAME the key', () => {
    expect(removeModelBlockers(makeConfig(), 'fast').map((b) => b.site)).toEqual(['controller.model']);
    expect(removeModelBlockers(makeConfig(), 'big')).toEqual([]);
  });
});
