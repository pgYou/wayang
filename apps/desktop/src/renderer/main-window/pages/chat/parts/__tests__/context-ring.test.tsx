// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ContextUsage } from '@wayang-ai/protocol';

// vi.mock 会被提到文件顶部：桩要先经 vi.hoisted 建好。
const { bridge, toast } = vi.hoisted(() => ({
  bridge: { performCompaction: vi.fn<() => Promise<void>>() },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/renderer/shared/lib/wayang-api', () => ({ wayang: bridge }));
vi.mock('sonner', () => ({ toast }));

import { ContextRing } from '../context-ring';

/**
 * 上下文圆环悬浮面板里的「压缩上下文」（issue 128 2.7）：点下去走 IPC，忙碌时禁用，
 * 进行中按钮变字，完成与失败各弹一次提示。
 */

const usage: ContextUsage = {
  usedTokens: 1200,
  contextWindowTokens: 200000,
  breakdown: { user: 600, assistant: 400, toolCalls: 100, toolResults: 100, compactSummary: 0, total: 1200 },
} as unknown as ContextUsage;

describe('ContextRing — compact button', () => {
  let root: Root;
  let container: HTMLElement;

  const render = (busy = false): void => {
    act(() => {
      root.render(<ContextRing usage={usage} busy={busy} />);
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
    toast.success.mockReset();
    toast.error.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('the popover offers the button; idle and not busy, it runs compaction and reports success', async () => {
    bridge.performCompaction.mockResolvedValue(undefined);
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
    expect(toast.success).toHaveBeenCalledWith('上下文已压缩');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('while the controller is busy the button is disabled and does nothing', () => {
    render(true);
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
