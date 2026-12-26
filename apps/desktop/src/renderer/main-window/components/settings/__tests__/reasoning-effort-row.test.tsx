// @vitest-environment happy-dom
// 「思考强度」行（issue #153）的四种状态，以及选择如何落到 role 级字段。
// UI shim 与 settings-forms.test 一致：Label / Select 是「能用」的（真 label 的
// htmlFor、原生 select 的 change），这样「按标签找控件 → 改值」才测得到组件本身。

import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act, type LabelHTMLAttributes, type ReactNode } from 'react';
import type { ReasoningEffort, WayangConfig } from '@wayang-ai/protocol';
import { boundModelId, setReasoningEffort } from '@/renderer/shared/lib/config-draft';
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

describe('ReasoningEffortRow: four states (issue #153)', () => {
  it('registered model: default + its efforts; choosing one commits it', async () => {
    const select = await render(config, 'controller', undefined);
    expect([...select.options].map((o) => o.textContent)).toEqual(['', '默认（不发送）', 'low', 'high', 'max']);
    expect(select.disabled).toBe(false);
    expect(select.value).toBe('__unset__');

    await choose(select, 'high');
    expect(commits).toEqual(['high']);
  });

  it('unregistered model: no effort can be added', async () => {
    const select = await render({ ...config, controller: { model: 'gpt' } }, 'controller', undefined);
    expect(select.disabled).toBe(true);
    expect(byTestId('row', container).textContent).toContain('该模型未登记思考强度档位，可在下方「额外请求参数」里设置');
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
    expect(byTestId('row', container).textContent).toContain('当前档位不在该模型的登记档位内');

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
