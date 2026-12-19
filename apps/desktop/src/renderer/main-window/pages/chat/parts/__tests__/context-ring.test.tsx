// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ContextUsage } from '@wayang-ai/protocol';

// vi.mock 会被提到文件顶部：桩要先经 vi.hoisted 建好。
const { bridge, toast } = vi.hoisted(() => ({
  bridge: { performCompaction: vi.fn<() => Promise<{ outcome: 'summarized' | 'truncated' | 'skipped' }>>() },
  // sonner 的 toast 既能直接调用（中性提示），也带 success / error。
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/renderer/shared/lib/wayang-api', () => ({ wayang: bridge }));
vi.mock('sonner', () => ({ toast }));

import { ContextRing } from '../context-ring';

/**
 * 上下文圆环悬浮面板里的「压缩上下文」（issue 128 2.7）：点下去走 IPC，忙碌时禁用，
 * 进行中按钮变字，调用失败弹一次提示。
 *
 * 自动触发和手动触发一视同仁（issue #101）：server 在压缩时——不论是循环自己触发的
 * 还是这个按钮触发的——按钮同样禁用并显示「压缩中…」；压缩完不弹成功提示，列表里
 * 多出的那一行「上下文已压缩」就是提示。server 判定不需要压缩时没有那一行，就弹一句说明。
 */

const usage: ContextUsage = {
  usedTokens: 1200,
  contextWindowTokens: 200000,
  breakdown: { user: 600, assistant: 400, toolCalls: 100, toolResults: 100, compactSummary: 0, total: 1200 },
} as unknown as ContextUsage;

describe('ContextRing — compact button', () => {
  let root: Root;
  let container: HTMLElement;

  const render = (props: { busy?: boolean; compacting?: boolean } = {}): void => {
    act(() => {
      root.render(<ContextRing usage={usage} busy={props.busy ?? false} compacting={props.compacting ?? false} />);
    });
  };
  const trigger = (): HTMLElement => container.querySelector('button[aria-label^="上下文"]') as HTMLElement;
  const compactButton = (): HTMLButtonElement | null => document.querySelector('[data-testid="context-compact"]');
  const click = (el: HTMLElement): void => {
    act(() => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
  };

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    bridge.performCompaction.mockReset();
    toast.mockReset();
    toast.success.mockReset();
    toast.error.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('the popover offers the button; idle and not busy, it runs compaction and raises no toast', async () => {
    bridge.performCompaction.mockResolvedValue({ outcome: 'summarized' });
    render();
    expect(compactButton()).toBeNull();
    click(trigger());
    const button = compactButton();
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe('压缩上下文');
    expect(button?.disabled).toBe(false);

    await act(async () => {
      click(button as HTMLElement);
    });
    expect(bridge.performCompaction).toHaveBeenCalledTimes(1);
    // No toast of any kind: the "上下文已压缩" row that appears in the list is
    // the notice, the same one an automatic compaction leaves.
    expect(toast).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    // Once the call has returned the button is offered again.
    expect(compactButton()?.textContent).toBe('压缩上下文');
    expect(compactButton()?.disabled).toBe(false);
  });

  it('when the server has nothing to compact it says so, and the button comes back', async () => {
    bridge.performCompaction.mockResolvedValue({ outcome: 'skipped' });
    render();
    click(trigger());
    await act(async () => {
      click(compactButton() as HTMLElement);
    });
    // Nothing ran and no row lands in the list: without this the click looks ignored.
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0][0]).toBe('上下文还不需要压缩');
    expect(toast.error).not.toHaveBeenCalled();
    expect(compactButton()?.textContent).toBe('压缩上下文');
    expect(compactButton()?.disabled).toBe(false);
  });

  it('while its own request is in flight the button is disabled and reads 压缩中…', async () => {
    let release!: () => void;
    bridge.performCompaction.mockReturnValue(new Promise<{ outcome: 'summarized' }>((resolve) => { release = () => resolve({ outcome: 'summarized' }); }));
    render();
    click(trigger());
    act(() => {
      click(compactButton() as HTMLElement);
    });
    expect(compactButton()?.textContent).toBe('压缩中…');
    expect(compactButton()?.disabled).toBe(true);
    // A second click on the disabled button does not start another compaction.
    click(compactButton() as HTMLElement);
    expect(bridge.performCompaction).toHaveBeenCalledTimes(1);

    await act(async () => {
      release();
    });
    expect(compactButton()?.textContent).toBe('压缩上下文');
    expect(toast).not.toHaveBeenCalled();
  });

  it('while the server is compacting on its own the button is disabled, reads 压缩中…, and a click does nothing', () => {
    render({ compacting: true });
    click(trigger());
    const button = compactButton();
    expect(button?.textContent).toBe('压缩中…');
    expect(button?.disabled).toBe(true);
    click(button as HTMLElement);
    expect(bridge.performCompaction).not.toHaveBeenCalled();
  });

  it('while the controller is busy the button is disabled and does nothing', () => {
    render({ busy: true });
    click(trigger());
    const button = compactButton();
    expect(button?.disabled).toBe(true);
    click(button as HTMLElement);
    expect(bridge.performCompaction).not.toHaveBeenCalled();
  });

  it('a failure is reported with its reason', async () => {
    bridge.performCompaction.mockRejectedValue(new Error('model unavailable'));
    render();
    click(trigger());
    await act(async () => {
      click(compactButton() as HTMLElement);
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error.mock.calls[0][0]).toBe('压缩上下文失败');
    expect(toast.error.mock.calls[0][1]).toMatchObject({ description: 'model unavailable' });
    expect(toast.success).not.toHaveBeenCalled();
  });
});
