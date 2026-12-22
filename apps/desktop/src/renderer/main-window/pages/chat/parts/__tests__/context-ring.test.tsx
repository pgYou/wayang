// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ContextUsage } from '@wayang-ai/protocol';

// vi.mock 会被提到文件顶部：桩要先经 vi.hoisted 建好。
const { bridge, toast } = vi.hoisted(() => ({
  // 发出即返回：IPC 不带压缩结果（compaction-queue-mid-turn）。
  bridge: { performCompaction: vi.fn<() => Promise<void>>() },
  // sonner 的 toast 既能直接调用（中性提示），也带 success / error。
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock('@/renderer/shared/lib/wayang-api', () => ({ wayang: bridge }));
vi.mock('sonner', () => ({ toast }));

import { ContextRing } from '../context-ring';

/**
 * 上下文圆环悬浮面板里的「压缩上下文」（issue 128 2.7）：点下去走 IPC，三态全由 server 推来的
 * compacting / compactionQueued 决定（compaction-queue-mid-turn，docs/develop/desktop-v1.1.1/
 * compaction-queue-mid-turn.md §3）：
 *   可点「压缩上下文」/ 排队中「本轮结束后压缩」（一轮进行中按的，server 本轮结束后才压）/
 *   压缩中「压缩中…」（不论是循环自己触发的还是这个按钮触发的，issue #101）。
 * IPC 发出即返回：成功 = 列表里的压缩行，skipped / 失败 = server 写的系统提示行 / 错误行，
 * 这里都不弹；只有请求没送到 server 才弹一次失败提示。
 */

const usage: ContextUsage = {
  usedTokens: 1200,
  contextWindowTokens: 200000,
  breakdown: { user: 600, assistant: 400, toolCalls: 100, toolResults: 100, compactSummary: 0, total: 1200 },
} as unknown as ContextUsage;

describe('ContextRing — compact button', () => {
  let root: Root;
  let container: HTMLElement;

  const render = (props: { compacting?: boolean; compactionQueued?: boolean } = {}): void => {
    act(() => {
      root.render(<ContextRing usage={usage} compacting={props.compacting ?? false} compactionQueued={props.compactionQueued ?? false} />);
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

  it('idle: the popover offers the button; a click sends the request and raises no toast', async () => {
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
    // No toast of any kind: the outcome is not the button's business any more —
    // the "上下文已压缩" row (or the server's notice / error line) is the notice.
    expect(toast).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    // Until the server's state arrives the button is unchanged: the three states are the server's.
    expect(compactButton()?.textContent).toBe('压缩上下文');
    expect(compactButton()?.disabled).toBe(false);
  });

  it('queued: while the server holds the request for the turn in flight the button is disabled and reads 本轮结束后压缩', () => {
    render({ compactionQueued: true });
    click(trigger());
    const button = compactButton();
    expect(button?.textContent).toBe('本轮结束后压缩');
    expect(button?.disabled).toBe(true);
    // Not re-requestable: a click on the disabled button sends nothing.
    click(button as HTMLElement);
    expect(bridge.performCompaction).not.toHaveBeenCalled();
  });

  it('compacting: while the server compacts the button is disabled, reads 压缩中…, and a click does nothing', () => {
    render({ compacting: true });
    click(trigger());
    const button = compactButton();
    expect(button?.textContent).toBe('压缩中…');
    expect(button?.disabled).toBe(true);
    click(button as HTMLElement);
    expect(bridge.performCompaction).not.toHaveBeenCalled();
  });

  it('compacting wins over queued: both flags true reads 压缩中…', () => {
    render({ compacting: true, compactionQueued: true });
    click(trigger());
    expect(compactButton()?.textContent).toBe('压缩中…');
    expect(compactButton()?.disabled).toBe(true);
  });

  it('the three states follow the server: queued → compacting → idle', () => {
    render({ compactionQueued: true });
    click(trigger());
    expect(compactButton()?.textContent).toBe('本轮结束后压缩');
    render({ compactionQueued: false, compacting: true });
    expect(compactButton()?.textContent).toBe('压缩中…');
    render({ compacting: false });
    expect(compactButton()?.textContent).toBe('压缩上下文');
    expect(compactButton()?.disabled).toBe(false);
  });

  it('a request that never reaches the server is reported with its reason', async () => {
    bridge.performCompaction.mockRejectedValue(new Error('server gone'));
    render();
    click(trigger());
    await act(async () => {
      click(compactButton() as HTMLElement);
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error.mock.calls[0][0]).toBe('压缩上下文失败');
    expect(toast.error.mock.calls[0][1]).toMatchObject({ description: 'server gone' });
    expect(toast.success).not.toHaveBeenCalled();
  });
});
