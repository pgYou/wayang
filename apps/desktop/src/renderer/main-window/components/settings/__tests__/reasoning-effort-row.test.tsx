// @vitest-environment happy-dom
// 「思考强度」行（issue #153）的各种状态，以及选择如何落到 role 级字段。可选档位来自模型
// （条目里写了的，否则内置推荐）。
// UI shim 与 settings-forms.test 一致：Label / Select 是「能用」的（真 label 的
// htmlFor、原生 select 的 change），这样「按标签找控件 → 改值」才测得到组件本身。

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act, type LabelHTMLAttributes, type ReactNode } from 'react';
import type { ReasoningEffort, WayangConfig } from '@wayang-ai/protocol';
import { boundModelId, boundReasoning, setReasoningEffort } from '@/renderer/shared/lib/config-draft';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';

vi.mock('@/renderer/shared/components/ui/label', () => ({
  Label: ({ children, ...rest }: LabelHTMLAttributes<HTMLLabelElement>) => <label {...rest}>{children}</label>,
}));

vi.mock('@/renderer/shared/components/ui/select', async () => {
  const React = await import('react');
  const SelectTrigger = (_props: { id?: string }): null => null;
  const SelectValue = (): null => null;
  const SelectContent = (_props: { children?: ReactNode }): null => null;
  const SelectItem = (_props: { value: string; children?: ReactNode; disabled?: boolean }): null => null;
  const Select = ({ value, onValueChange, disabled, children }: { value?: string; onValueChange: (value: string) => void; disabled?: boolean; children: ReactNode }) => {
    const options: { value: string; label: ReactNode }[] = [];
    let id: string | undefined;
    const walk = (nodes: ReactNode): void => {
      React.Children.forEach(nodes, (child) => {
        if (!React.isValidElement<{ id?: string; value?: string; children?: ReactNode }>(child)) return;
        if (child.type === SelectItem) options.push({ value: child.props.value ?? '', label: child.props.children });
        else {
          if (child.type === SelectTrigger) id = child.props.id;
          walk(child.props.children);
        }
      });
    };
    walk(children);
    return (
      <select id={id} value={value ?? ''} disabled={disabled} onChange={(e) => onValueChange(e.target.value)}>
        <option value="" />
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  };
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});

import { ReasoningEffortRow } from '../reasoning-effort-row';

const config: WayangConfig = {
  providers: { main: { type: 'openai-compatible', baseURL: 'https://a.example/v1', apiKey: 'sk-1' } },
  models: {
    glm: { provider: 'main', name: 'glm-5.4' },
    'glm-dated': { provider: 'main', name: 'GLM-5.4-2026-01-15' },
    gpt: { provider: 'main', name: 'gpt-4o' },
  },
  controller: { model: 'glm' },
  worker: { model: 'main/glm-5.4', maxConcurrency: 1 },
};

let root: Root | undefined;
let container: HTMLDivElement;
const commits: Array<ReasoningEffort | undefined> = [];

async function render(cfg: WayangConfig, role: 'controller' | 'puppet', value: ReasoningEffort | undefined): Promise<HTMLSelectElement> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  const instance = createRoot(container);
  root = instance;
  await act(async () => {
    instance.render(
      <ReasoningEffortRow
        label="思考强度"
        config={cfg}
        role={role}
        value={value}
        onCommit={(effort) => {
          commits.push(effort);
          return Promise.resolve();
        }}
        testId="row"
      />,
    );
  });
  return byTestId('row', container).querySelector('select')!;
}

async function choose(select: HTMLSelectElement, option: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, option);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

afterEach(async () => {
  // Pure-function cases never mount anything.
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  commits.length = 0;
  vi.unstubAllGlobals();
});

describe('boundModelId: the model ID behind a role binding', () => {
  it('models entry → its name; composite → after the first `/`; inline → .name; unbound → undefined', () => {
    expect(boundModelId(config, 'controller')).toBe('glm-5.4');
    expect(boundModelId(config, 'puppet')).toBe('glm-5.4');
    expect(boundModelId({ ...config, controller: { model: { provider: 'main', name: 'glm-5.4' } } }, 'controller')).toBe('glm-5.4');
    // The model name itself may contain `/` — only the first one is the separator.
    expect(boundModelId({ ...config, worker: { ...config.worker, model: 'main/org/glm-5.4' } }, 'puppet')).toBe('org/glm-5.4');
    expect(boundModelId({ ...config, controller: {} }, 'controller')).toBeUndefined();
  });
});

describe('boundReasoning: the reasoning spec behind a role binding', () => {
  const custom: WayangConfig = {
    ...config,
    models: {
      ...config.models,
      gpt: { provider: 'main', name: 'gpt-4o', reasoning: { levels: ['disabled', 'enabled'], map: { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } } } },
      off: { provider: 'main', name: 'glm-5.4', reasoning: { levels: [] } },
    },
  };

  it('named entry → its own declaration over the recommendation; composite → the recommendation of its ID', () => {
    // A registered pass-through model: recommended levels, pass-through map.
    expect(boundReasoning(config, 'controller')?.levels).toEqual(['low', 'high', 'max']);
    expect(boundReasoning(config, 'puppet')?.source).toEqual({ levels: 'recommended', map: 'default' });
    // The entry's declaration wins.
    expect(boundReasoning({ ...custom, controller: { model: 'gpt' } }, 'controller')).toEqual({
      levels: ['disabled', 'enabled'],
      map: { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } },
      source: { levels: 'entry', map: 'entry' },
    });
    expect(boundReasoning({ ...custom, controller: { model: 'off' } }, 'controller')).toBeUndefined();
  });

  it('inline object → its own declaration; unbound or unregistered → undefined', () => {
    expect(boundReasoning({ ...config, controller: { model: { provider: 'main', name: 'my-model', reasoning: { levels: ['none'] } } } }, 'controller')?.levels).toEqual(['none']);
    expect(boundReasoning({ ...config, controller: {} }, 'controller')).toBeUndefined();
    expect(boundReasoning({ ...config, worker: { ...config.worker, model: 'main/gpt-x' } }, 'puppet')).toBeUndefined();
  });
});

describe('ReasoningEffortRow: four states (issue #153)', () => {
  it('registered model: default + its efforts; choosing one commits it', async () => {
    const select = await render(config, 'controller', undefined);
    expect([...select.options].map((o) => o.textContent)).toEqual(['', '默认（不发送）', 'low', 'high', 'max']);
    expect(select.disabled).toBe(false);
    expect(select.value).toBe('__unset__');

    await choose(select, 'high');
    expect(commits).toEqual(['high']);
  });

  it('a model without levels: no effort can be added', async () => {
    const select = await render({ ...config, controller: { model: 'gpt' } }, 'controller', undefined);
    expect(select.disabled).toBe(true);
    expect(byTestId('row', container).textContent).toContain('该模型没有可选的思考强度档位：在模型的「高级配置」里勾选');
  });

  // The levels come from the model entry over the built-in recommendation.
  it('a model entry may declare its own levels: the dropdown lists them and choosing one commits', async () => {
    const cfg: WayangConfig = {
      ...config,
      models: { ...config.models, gpt: { provider: 'main', name: 'gpt-4o', reasoning: { levels: ['disabled', 'enabled'], map: { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } } } } },
      controller: { model: 'gpt' },
    };
    const select = await render(cfg, 'controller', undefined);
    expect(select.disabled).toBe(false);
    expect([...select.options].map((o) => o.textContent)).toEqual(['', '默认（不发送）', 'disabled', 'enabled']);
    await choose(select, 'enabled');
    expect(commits).toEqual(['enabled']);
  });

  it('an entry may narrow a recommended model\'s levels, or turn them off', async () => {
    const narrowed = await render({ ...config, models: { ...config.models, glm: { provider: 'main', name: 'glm-5.4', reasoning: { levels: ['high'] } } } }, 'controller', undefined);
    expect([...narrowed.options].map((o) => o.textContent)).toEqual(['', '默认（不发送）', 'high']);

    const off = await render({ ...config, models: { ...config.models, glm: { provider: 'main', name: 'glm-5.4', reasoning: { levels: [] } } } }, 'controller', undefined);
    expect(off.disabled).toBe(true);
    expect(byTestId('row', container).textContent).toContain('该模型没有可选的思考强度档位');
  });

  it('unregistered model whose effort comes from the extra request params: the hint names the value sent', async () => {
    const select = await render({ ...config, controller: { model: 'gpt', requestParams: { reasoning_effort: 'low' } } }, 'controller', undefined);
    expect(select.disabled).toBe(true);
    expect(byTestId('row', container).textContent).toContain('由额外请求参数设置（reasoning_effort: "low"）');
  });

  it('extra request params win a name clash: a chosen effort is shown as overridden, not silently replaced', async () => {
    const select = await render({ ...config, controller: { model: 'glm', reasoningEffort: 'high', requestParams: { reasoning_effort: 'low' } } }, 'controller', 'high');
    // The dropdown still shows what the role picked; the hint says what actually goes out.
    expect(select.value).toBe('high');
    expect(byTestId('row', container).textContent).toContain('已被额外请求参数覆盖');
  });

  it('the override hint follows the fields the chosen level actually sends', async () => {
    const toggle: WayangConfig = {
      ...config,
      models: { ...config.models, gpt: { provider: 'main', name: 'gpt-4o', reasoning: { levels: ['disabled', 'enabled'], map: { disabled: { enable_thinking: false }, enabled: { enable_thinking: true } } } } },
      controller: { model: 'gpt', reasoningEffort: 'enabled', requestParams: { enable_thinking: false } },
    };
    await render(toggle, 'controller', 'enabled');
    // This level sends `enable_thinking`, so a hand-written one overrides it…
    expect(byTestId('row', container).textContent).toContain('已被额外请求参数覆盖');
    // …while a hand-written `reasoning_effort` is a different field: no clash, no hint.
    const other = await render({ ...toggle, controller: { ...toggle.controller, requestParams: { reasoning_effort: 'low' } } }, 'controller', 'enabled');
    expect(byTestId('row', container).textContent).not.toContain('覆盖');
    expect(other.value).toBe('enabled');
  });

  it('unregistered model: an existing value can be kept or cleared', async () => {
    const cfg: WayangConfig = { ...config, controller: { model: 'gpt', reasoningEffort: 'high' } };
    const select = await render(cfg, 'controller', 'high');
    expect(select.disabled).toBe(false);
    expect(select.value).toBe('__current__');
    expect([...select.options].map((o) => o.textContent)).toEqual(['', '默认（不发送）', 'high（保持现状）']);
    await choose(select, '__current__');
    expect(commits).toEqual([]);
    await choose(select, '__unset__');
    expect(commits).toEqual([undefined]);
  });

  it('DeepSeek none is a literal effort, separate from the provider default', async () => {
    const cfg = { ...config, worker: { ...config.worker, model: 'main/deepseek-flash' } };
    const select = await render(cfg, 'puppet', undefined);
    await choose(select, 'none');
    expect(commits).toEqual(['none']);
  });

  it('unbound model: disabled with a hint', async () => {
    const select = await render({ ...config, controller: {} }, 'controller', undefined);
    expect(select.disabled).toBe(true);
    expect(byTestId('row', container).textContent).toContain('请先选择模型');
  });

  it('a set effort outside the model\'s registered list: kept as「保持现状」, hinted, never auto-cleared', async () => {
    const select = await render(config, 'controller', 'minimal');
    expect(select.disabled).toBe(false);
    expect(select.value).toBe('__current__');
    expect([...select.options].map((o) => o.textContent)).toEqual(['', '默认（不发送）', 'low', 'high', 'max', 'minimal（保持现状）']);
    expect(byTestId('row', container).textContent).toContain('当前档位不在该模型的档位内');

    // Re-picking「保持现状」is a no-op; a registered effort commits.
    await choose(select, '__current__');
    expect(commits).toEqual([]);
    await choose(select, 'low');
    expect(commits).toEqual(['low']);
  });

  it('choosing「默认（不发送）」commits a clear (undefined)', async () => {
    const select = await render(config, 'puppet', 'high');
    expect(select.value).toBe('high');
    await choose(select, '__unset__');
    expect(commits).toEqual([undefined]);
  });
});

describe('setReasoningEffort: the draft helper behind the row', () => {
  it('writes controller / worker independently and clears by deleting the key', () => {
    const withBoth = setReasoningEffort(setReasoningEffort(config, 'controller', 'high'), 'puppet', 'low');
    expect(withBoth.controller.reasoningEffort).toBe('high');
    expect(withBoth.worker.reasoningEffort).toBe('low');
    expect(config.controller.reasoningEffort).toBeUndefined();

    const cleared = setReasoningEffort(withBoth, 'controller', undefined);
    expect('reasoningEffort' in cleared.controller).toBe(false);
    expect(cleared.worker.reasoningEffort).toBe('low');
  });
});
