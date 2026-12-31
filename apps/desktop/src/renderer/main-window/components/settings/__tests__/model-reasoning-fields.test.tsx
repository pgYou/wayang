// @vitest-environment happy-dom
// 模型表单的「高级配置」（issue #153 续篇）：推理档位的开关按钮 + 推理参数映射的文本框。
// UI shim 与 settings-forms.test 一致（Label / Button 是「能用」的），文本框是真的。

import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act, type ButtonHTMLAttributes, type LabelHTMLAttributes } from 'react';
import type { ReasoningEffort } from '@wayang-ai/protocol';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';

vi.mock('@/renderer/shared/components/ui/label', () => ({
  Label: ({ children, ...rest }: LabelHTMLAttributes<HTMLLabelElement>) => <label {...rest}>{children}</label>,
}));

vi.mock('@/renderer/shared/components/ui/button', () => ({
  Button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));

vi.mock('lucide-react', () => ({
  ChevronRightIcon: () => <span data-icon="chevron" />,
  CircleHelpIcon: () => <span data-icon="circle-help" />,
}));

import { ModelReasoningFields } from '../model-reasoning-fields';

type Change = { reasoningLevels: ReasoningEffort[] | undefined; reasoningMap: string };

let root: Root | undefined;
let container: HTMLDivElement;
const changes: Change[] = [];

/** 像模型弹窗一样受控：报出去的值成为下一次渲染的输入。 */
function Harness({ modelId, picked, mapText }: { modelId: string; picked?: ReasoningEffort[]; mapText?: string }) {
  const [current, setCurrent] = useState<Change>({ reasoningLevels: picked, reasoningMap: mapText ?? '' });
  return (
    <ModelReasoningFields
      modelId={modelId}
      picked={current.reasoningLevels}
      mapText={current.reasoningMap}
      onChange={(next) => {
        changes.push(next);
        setCurrent(next);
      }}
    />
  );
}

async function render(props: { modelId: string; picked?: ReasoningEffort[]; mapText?: string }): Promise<void> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  const instance = createRoot(container);
  root = instance;
  await act(async () => {
    instance.render(<Harness {...props} />);
  });
}

const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};
const button = (id: string): HTMLButtonElement => byTestId(id, container) as HTMLButtonElement;
const pressed = () => Array.from(container.querySelectorAll('[data-testid^="model-reasoning-level-"]'), el => el.getAttribute('data-testid')!.slice('model-reasoning-level-'.length));
function addLevel(value: string) {
  const input = byTestId('model-reasoning-add', container);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
}
const mapArea = (): HTMLTextAreaElement => byTestId('model-reasoning-map', container) as HTMLTextAreaElement;

async function typeInto(textarea: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  changes.length = 0;
  vi.unstubAllGlobals();
});

describe('ModelReasoningFields', () => {
  it('an untouched entry opens collapsed; the toggle reveals the two fields', async () => {
    await render({ modelId: 'my-model' });
    expect(queryByTestId('model-reasoning-body', container)).toBeNull();
    click(button('model-reasoning-toggle'));
    expect(queryByTestId('model-reasoning-body', container)).not.toBeNull();
    expect(Array.from(container.querySelectorAll('label')).map((el) => el.textContent)).toEqual(['可选推理档位', '推理参数映射']);
    // Nothing is selected and nothing is reported until the user acts.
    expect(pressed()).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('an entry with hand-written settings opens expanded', async () => {
    await render({ modelId: 'my-model', picked: ['none'] });
    expect(queryByTestId('model-reasoning-body', container)).not.toBeNull();
  });

  it('a registered switch-style model shows its recommended levels and map as the starting point', async () => {
    await render({ modelId: 'qwen-plus' });
    click(button('model-reasoning-toggle'));
    expect(pressed()).toEqual(['disabled', 'enabled']);
    expect(byTestId('model-reasoning-levels-source', container).textContent).toBe('来自内置推荐');
    expect(JSON.parse(mapArea().placeholder)).toEqual({ disabled: { enable_thinking: false }, enabled: { enable_thinking: true } });
    expect(queryByTestId('model-reasoning-reset-levels', container)).toBeNull();
    expect(changes).toEqual([]);
  });

  it('an ID without a recommendation says so; the placeholder shows what "blank" would send', async () => {
    await render({ modelId: 'my-model' });
    click(button('model-reasoning-toggle'));
    expect(byTestId('model-reasoning-levels-source', container).textContent).toMatch(/^未设置/);
    expect(mapArea().placeholder).toBe('{}');
  });

  it('toggling a level turns the recommendation into a manual choice; a manual choice can be reset', async () => {
    await render({ modelId: 'hy3' });
    click(button('model-reasoning-toggle'));
    click(button('model-reasoning-level-none'));
    expect(pressed()).toEqual(['low', 'high']);
    expect(changes.at(-1)).toEqual({ reasoningLevels: ['low', 'high'], reasoningMap: '' });
    expect(byTestId('model-reasoning-levels-source', container).textContent).toContain('手动设置');

    click(button('model-reasoning-reset-levels'));
    expect(changes.at(-1)).toEqual({ reasoningLevels: undefined, reasoningMap: '' });
    expect(pressed()).toEqual(['none', 'low', 'high']);
  });

  it('adds, reorders and restores vendor levels with their mapping', async () => {
    await render({ modelId: 'custom', picked: ['quick'], mapText: '{"quick":{"budget":42}}' });
    addLevel('deep-think');
    const deep = button('model-reasoning-level-deep-think');
    act(() => { deep.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true })); });
    expect(pressed()).toEqual(['deep-think', 'quick']);
    click(button('model-reasoning-level-quick'));
    addLevel('quick');
    expect(JSON.parse(mapArea().value).quick).toEqual({ budget: 42 });
    addLevel('quick');
    expect(pressed()).toEqual(['deep-think', 'quick']);
  });

  it('an unregistered model gets its levels from scratch', async () => {
    await render({ modelId: 'my-model' });
    click(button('model-reasoning-toggle'));
    addLevel('disabled');
    addLevel('enabled');
    expect(pressed()).toEqual(['disabled', 'enabled']);
    expect(changes.at(-1)?.reasoningLevels).toEqual(['disabled', 'enabled']);
    expect(JSON.parse(mapArea().placeholder)).toEqual({ disabled: { reasoning_effort: 'disabled' }, enabled: { reasoning_effort: 'enabled' } });
  });

  it('a written map follows level toggles, can be typed, and can be reset to the recommendation', async () => {
    await render({ modelId: 'my-model', picked: ['none', 'high'], mapText: '{\n  "none": {\n    "thinking": {\n      "type": "disabled"\n    }\n  },\n  "high": {\n    "reasoning_effort": "high"\n  }\n}' });
    addLevel('low');
    expect(JSON.parse(changes.at(-1)?.reasoningMap ?? '')).toEqual({
      none: { thinking: { type: 'disabled' } },
      low: { reasoning_effort: 'low' },
      high: { reasoning_effort: 'high' },
    });
    expect(mapArea().getAttribute('aria-invalid')).toBeNull();

    await typeInto(mapArea(), '{"none": {"thinking": {"type": "disabled"}}}');
    expect(changes.at(-1)).toEqual({ reasoningLevels: ['none', 'high', 'low'], reasoningMap: '{"none": {"thinking": {"type": "disabled"}}}' });
    // Two levels have no entry: the field is flagged, and the section cannot be collapsed while it is.
    expect(mapArea().getAttribute('aria-invalid')).toBe('true');
    click(button('model-reasoning-toggle'));
    expect(queryByTestId('model-reasoning-body', container)).not.toBeNull();

    click(button('model-reasoning-reset-map'));
    expect(changes.at(-1)).toEqual({ reasoningLevels: ['none', 'high', 'low'], reasoningMap: '' });
    expect(queryByTestId('model-reasoning-reset-map', container)).toBeNull();
  });
});
