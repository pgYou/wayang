// @vitest-environment happy-dom
// 「额外请求参数」行：草稿 + 显式保存，JSON 在这里解析，写到 role 级的 requestParams。
// UI shim 与 reasoning-effort-row.test 一致（Label 是「能用」的），文本域与保存条是真的。

import { describe, it, expect, vi, afterEach } from 'vitest';
import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act, type LabelHTMLAttributes } from 'react';
import type { WayangConfig } from '@wayang-ai/protocol';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';

vi.mock('@/renderer/shared/components/ui/label', () => ({
  Label: ({ children, ...rest }: LabelHTMLAttributes<HTMLLabelElement>) => <label {...rest}>{children}</label>,
}));

import { RequestParamsRow } from '../request-params-row';

const config: WayangConfig = {
  providers: { main: { type: 'openai-compatible', baseURL: 'https://a.example/v1', apiKey: 'sk-1' } },
  models: { glm: { provider: 'main', name: 'glm-5.4' } },
  controller: { model: 'glm' },
  worker: { model: 'glm', maxConcurrency: 1 },
};

type Role = 'controller' | 'puppet';

let root: Root | undefined;
let container: HTMLDivElement;
const commits: WayangConfig[] = [];
let failWith: Error | undefined;

/** 像设置页一样：提交成功后卡片拿到新配置（已提交值跟着变，保存条才收得起来）。 */
function Harness({ initial, role }: { initial: WayangConfig; role: Role }) {
  const [current, setCurrent] = useState(initial);
  return (
    <RequestParamsRow
      config={current}
      role={role}
      commit={async (next) => {
        if (failWith) throw failWith;
        commits.push(next);
        setCurrent(next);
      }}
      testId="row"
    />
  );
}

async function render(cfg: WayangConfig, role: Role): Promise<HTMLTextAreaElement> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  const instance = createRoot(container);
  root = instance;
  await act(async () => {
    instance.render(<Harness initial={cfg} role={role} />);
  });
  return byTestId('row-input', container) as HTMLTextAreaElement;
}

async function typeInto(textarea: HTMLTextAreaElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const click = (el: Element): void => {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};
/** 保存条上的「保存」；没改动时整条不出现，是 null。 */
const saveButton = (): HTMLButtonElement | null => container.querySelector('[data-testid="save-bar-save"]');
const cancelButton = (): HTMLButtonElement | null => container.querySelector('[data-testid="save-bar-cancel"]');
/** 等异步的保存落定（useDraftSection 的 catch/finally 在 promise 之后）。 */
const settle = (): Promise<void> => act(async () => undefined);

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  commits.length = 0;
  failWith = undefined;
  vi.unstubAllGlobals();
});

describe('RequestParamsRow', () => {
  it('shows the committed value as formatted JSON, blank when unset; with nothing changed there is no save bar', async () => {
    const unset = await render(config, 'controller');
    expect(unset.value).toBe('');
    expect(saveButton()).toBeNull();
    await act(async () => root!.unmount());
    root = undefined;
    container.remove();

    const set = await render({ ...config, controller: { model: 'glm', requestParams: { enable_thinking: false } } }, 'controller');
    expect(set.value).toBe('{\n  "enable_thinking": false\n}');
    expect(saveButton()).toBeNull();
  });

  it('typing a JSON object shows the save bar; saving writes the role\'s field and the draft snaps to the canonical form', async () => {
    const area = await render(config, 'controller');
    await typeInto(area, '{"top_k":5}');
    expect(saveButton()?.disabled).toBe(false);
    click(saveButton()!);
    await settle();
    expect(commits).toHaveLength(1);
    expect(commits[0]!.controller.requestParams).toEqual({ top_k: 5 });
    // 所见即所存的是对象；文本框回到规范写法，保存条随之收起。
    expect(area.value).toBe('{\n  "top_k": 5\n}');
    expect(saveButton()).toBeNull();
    // 入参没被改。
    expect(config.controller).toEqual({ model: 'glm' });
  });

  it('the puppet row writes worker.requestParams and leaves the controller alone', async () => {
    const area = await render(config, 'puppet');
    await typeInto(area, '{"thinking":{"type":"disabled"}}');
    click(saveButton()!);
    await settle();
    expect(commits[0]!.worker).toEqual({ model: 'glm', maxConcurrency: 1, requestParams: { thinking: { type: 'disabled' } } });
    expect(commits[0]!.controller).toEqual({ model: 'glm' });
  });

  it('invalid JSON: the reason shows next to the field, save is not clickable, cancel restores', async () => {
    const area = await render(config, 'controller');
    await typeInto(area, '{"a": ');
    expect(byTestId('row', container).textContent).toContain('不是合法的 JSON');
    expect(saveButton()?.disabled).toBe(true);
    click(saveButton()!);
    await settle();
    expect(commits).toHaveLength(0);
    click(cancelButton()!);
    await settle();
    expect(area.value).toBe('');
    expect(saveButton()).toBeNull();
  });

  it.each([
    ['[1, 2]', '必须是一个 JSON 对象'],
    ['"x"', '必须是一个 JSON 对象'],
    ['{"messages": []}', '不能写 "messages"'],
    ['{"stream": true}', '不能写 "stream"'],
  ])('%s is refused: %s', async (text, reason) => {
    const area = await render(config, 'controller');
    await typeInto(area, text);
    expect(byTestId('row', container).textContent).toContain(reason);
    expect(saveButton()?.disabled).toBe(true);
  });

  it('clearing the box and saving removes the key', async () => {
    const area = await render({ ...config, controller: { model: 'glm', requestParams: { enable_thinking: false } } }, 'controller');
    await typeInto(area, '   ');
    click(saveButton()!);
    await settle();
    expect('requestParams' in commits[0]!.controller).toBe(false);
    expect(area.value).toBe('');
    expect(saveButton()).toBeNull();
  });

  it('a failed save keeps the text, shows the reason and leaves the bar up', async () => {
    const area = await render(config, 'controller');
    await typeInto(area, '{"top_k":5}');
    failWith = new Error('server 拒绝');
    click(saveButton()!);
    await settle();
    expect(byTestId('row', container).textContent).toContain('server 拒绝');
    expect(area.value).toBe('{"top_k":5}');
    expect(saveButton()?.disabled).toBe(false);
  });

  it('names the Wayang fields the params override', async () => {
    await render({ ...config, controller: { model: 'glm', requestParams: { reasoning_effort: 'low', temperature: 0.2 } } }, 'controller');
    expect(byTestId('row', container).textContent).toContain('将覆盖：思考强度、温度');
  });
});
