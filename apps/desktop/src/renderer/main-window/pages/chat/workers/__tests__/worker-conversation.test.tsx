// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ConversationEntry } from '@wayang-ai/protocol';
import { EEntryType, ESystemSubtype, type AssistantEntry, type SystemEntry, type UserEntry } from '@wayang-ai/protocol/types/conversation';
import type { WorkerConversationState } from '../../use-conversation-stream';
import { WorkerConversation } from '../worker-conversation';

/**
 * worker 会话列表：加载中是 wayang 标的律动动画；条目里的「用户消息」是任务说明（prompt 形态，
 * 左对齐）；worker 运行期间尾部有进行中圆点。
 */

const user: ConversationEntry = {
  type: EEntryType.User,
  uuid: 'u1',
  parentUuid: null,
  sessionId: 's',
  timestamp: '2026-11-30T08:10:00.000Z',
  message: { role: 'user', content: '归档产物写到仓库 cold/ 目录' },
} as UserEntry;

const step: ConversationEntry = {
  type: EEntryType.Assistant,
  uuid: 'a1',
  parentUuid: null,
  sessionId: 's',
  timestamp: '2026-11-30T08:10:05.000Z',
  message: { role: 'assistant', content: '先看源库大小。' },
} as AssistantEntry;

describe('WorkerConversation', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const render = (state: WorkerConversationState, active: boolean): void => {
    act(() => {
      root.render(<WorkerConversation workerId="w1" state={state} active={active} />);
    });
  };
  const loaded = (entries: ConversationEntry[], patch: Partial<WorkerConversationState> = {}): WorkerConversationState => ({
    stream: { entries, pending: null, before: null, closed: false },
    loading: false,
    found: true,
    error: null,
    hasEarlier: false,
    loadEarlier: vi.fn(),
    ...patch,
  });
  const INITIAL_WORKER_CONVERSATION: WorkerConversationState = { ...loaded([]), loading: true, found: undefined };

  it('while the first page loads: the animated Wayang mark, nothing else', () => {
    render(INITIAL_WORKER_CONVERSATION, true);
    const loading = container.querySelector('[data-testid="worker-conversation-loading"]') as HTMLElement;
    expect(loading).not.toBeNull();
    expect(loading.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('.wayang-user-row')).toBeNull();
    expect(container.querySelector('[data-testid="worker-busy-indicator"]')).toBeNull();
  });

  it('the task brief is a left-aligned prompt, assistant steps use the shared rows', () => {
    render(loaded([user, step]), false);
    const brief = container.querySelector('.wayang-user-row') as HTMLElement;
    expect(brief.dataset.variant).toBe('prompt');
    expect(brief.className).toContain('justify-start');
    expect(brief.textContent).toContain('归档产物写到仓库 cold/ 目录');
    expect(container.querySelector('.wayang-assistant-row')?.textContent).toContain('先看源库大小。');
    expect(container.querySelector('[data-testid="worker-busy-indicator"]')).toBeNull();
  });

  it('a third-party worker\'s closing "task result" entry is a left-aligned block, not a centred pill', () => {
    const result: ConversationEntry = {
      type: EEntryType.System,
      uuid: 's-result',
      parentUuid: null,
      sessionId: 's',
      timestamp: '2026-11-30T08:11:00.000Z',
      subtype: ESystemSubtype.TaskResult,
      content: '已完成：在工作区下创建了 fizzbuzz.py，输出文件共 30 行。',
    } as SystemEntry;
    render(loaded([user, step, result]), false);
    const rows = Array.from(container.querySelectorAll<HTMLElement>('.wayang-system-row'));
    expect(rows).toHaveLength(1);
    expect(rows[0].dataset.variant).toBe('result');
    expect(rows[0].className).toContain('flex-col');
    expect(rows[0].className).not.toContain('justify-center');
    expect(rows[0].textContent).toContain('任务结果');
    expect(rows[0].textContent).toContain('创建了 fizzbuzz.py');
    expect(container.querySelector('.rounded-full.bg-muted')).toBeNull();
  });

  it('other system entries keep the centred pill', () => {
    const compact: ConversationEntry = {
      type: EEntryType.System,
      uuid: 's-compact',
      parentUuid: null,
      sessionId: 's',
      timestamp: '2026-11-30T08:10:30.000Z',
      subtype: ESystemSubtype.Compact,
      content: '上下文已压缩',
    } as SystemEntry;
    render(loaded([user, compact, step]), false);
    const row = container.querySelector('.wayang-system-row') as HTMLElement;
    expect(row.dataset.variant).toBeUndefined();
    expect(row.className).toContain('justify-center');
    expect(row.querySelector('.rounded-full.bg-muted')?.textContent).toBe('上下文已压缩');
  });

  it('the activity dots sit at the tail while the worker runs', () => {
    render(loaded([user, step]), true);
    const dots = container.querySelector('[data-testid="worker-busy-indicator"]') as HTMLElement;
    expect(dots).not.toBeNull();
    expect(dots.querySelector('.wayang-loading-dots')).not.toBeNull();
    expect((container.querySelector('.wayang-assistant-row') as Node).compareDocumentPosition(dots) & 4).toBeTruthy();
  });

  /**
   * 往上翻的意图（滚轮）一出现就停掉吸底：之后追加条目不再把列表拽回底部；滚回距底 ≤ 64px
   * 才恢复跟随（与回底按钮同一条线）。happy-dom 没有布局，滚动几何在这里手工立起来。
   */
  const more = (n: number): ConversationEntry => ({ ...step, uuid: `a-${n}`, message: { role: 'assistant', content: `第 ${n} 步。` } }) as AssistantEntry;
  /** 列表容器的手工几何（1000 高的列表装在 400 高的框里）：bottom 是当前底部位置，grow 让列表长高。 */
  const stubScrollBox = (): { bottom: () => number; grow: (px: number) => void } => {
    const scroller = container.querySelector('[data-testid="worker-conversation"]') as HTMLElement;
    const geometry = { scrollHeight: 1000, clientHeight: 400 };
    let top = 0;
    const bottom = (): number => geometry.scrollHeight - geometry.clientHeight;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => geometry.scrollHeight });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => geometry.clientHeight });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, bottom()));
      },
    });
    return { bottom, grow: (px) => { geometry.scrollHeight += px; } };
  };

  it('a wheel-up stops the following; scrolling back within 64px of the bottom resumes it', () => {
    render(loaded([user, step]), false);
    const scroller = container.querySelector('[data-testid="worker-conversation"]') as HTMLElement;
    const { bottom, grow } = stubScrollBox();
    // The mount pin ran before the geometry existed: another render with new entries pins on the stubbed box.
    render(loaded([user, step, more(2)]), false);
    expect(scroller.scrollTop).toBe(bottom());

    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    });
    act(() => {
      scroller.scrollTop = 200;
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(container.querySelector('[data-testid="worker-conversation-bottom"]')).not.toBeNull();
    grow(300);
    render(loaded([user, step, more(2), more(3)]), false);
    // Still where the user left it — not pinned to the (now larger) bottom.
    expect(scroller.scrollTop).toBe(200);

    act(() => {
      scroller.scrollTop = bottom() - 40;
      scroller.dispatchEvent(new Event('scroll'));
    });
    grow(300);
    render(loaded([user, step, more(2), more(3), more(4)]), false);
    expect(scroller.scrollTop).toBe(bottom());
  });

  /**
   * 触控板的小步上滚（每步都还在 64px 带内）：手势置锁后浏览器报出的 scroll 事件若只按「距底 ≤ 64px」
   * 解锁，第一下就解开，紧跟的条目立刻把列表压回底部。与 ChatArea 同一缺陷、同一修法。
   */
  it('a small trackpad step up holds the lock: the entries right behind it do not drag the list back down', () => {
    render(loaded([user, step]), false);
    const scroller = container.querySelector('[data-testid="worker-conversation"]') as HTMLElement;
    const { bottom, grow } = stubScrollBox();
    render(loaded([user, step, more(2)]), false);
    expect(scroller.scrollTop).toBe(bottom());

    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -12, bubbles: true }));
      scroller.scrollTop = bottom() - 12;
      scroller.dispatchEvent(new Event('scroll'));
    });
    grow(300);
    render(loaded([user, step, more(2), more(3)]), false);
    // Still 12px up from the old bottom — not pinned to the new one.
    expect(scroller.scrollTop).toBe(bottom() - 312);
  });
});
