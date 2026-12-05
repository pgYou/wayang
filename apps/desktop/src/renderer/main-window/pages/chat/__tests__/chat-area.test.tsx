// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ControllerSignal, ConversationEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType, ESignalSubtype, type AssistantEntry, type SignalEntry, type SystemEntry } from '@wayang-ai/protocol/types/conversation';
import { wayangStore } from '@/renderer/shared/lib/store';
import { byTestId, allByTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { ChatArea } from '@/renderer/main-window/pages/chat/chat-area';

/**
 * TurnNav 的跳转落点由锚点自己声明：提问行（data-turn-uuid）带 scroll-margin-top，
 * `scrollIntoView({ block: 'start' })` 才不会把行贴到 header 底下（header 下沿
 * 还有 24px 的渐隐遮罩）。happy-dom 没有布局，这里钉住的是锚点上的留白声明
 * （Tailwind `scroll-mt-12` = 48px）。
 */

const userEntry = (n: number): UserEntry => ({
  type: EEntryType.User,
  uuid: `u-${n}`,
  parentUuid: null,
  sessionId: 's-1',
  timestamp: '2026-01-01T00:00:00.000Z',
  message: { role: 'user', content: `user message ${n}` },
});

const setConversation = (entries: ConversationEntry[]): void => {
  wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: entries });
};

describe('ChatArea turn anchors', () => {
  let root: Root;
  let container: HTMLElement;

  beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // happy-dom has no layout: stub the auto-scroll entry point.
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
  });

  afterAll(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('every user turn anchor declares the 48px jump margin', () => {
    act(() => {
      setConversation([userEntry(1), userEntry(2)]);
    });
    const anchors = [...container.querySelectorAll<HTMLElement>('[data-turn-uuid]')];
    expect(anchors.map((anchor) => anchor.dataset.turnUuid)).toEqual(['u-1', 'u-2']);
    for (const anchor of anchors) {
      expect(anchor.classList.contains('scroll-mt-12')).toBe(true);
    }
  });
});

/**
 * 待处理段（对齐 TUI 的 pending block）：controller 还没消费的 signal 排在分界线之下、
 * 整体置灰；「思考中…」是当前这一轮的实时行，留在分界线之上。
 */
describe('ChatArea pending block', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setSignals([]);
  });

  const signal = (id: string, type: string, status: string, payload: unknown): ControllerSignal =>
    ({ id, source: type === 'input' ? 'user' : 'worker', type, payload, timestamp: 0, status }) as unknown as ControllerSignal;

  const setSignals = (signals: ControllerSignal[]): void => {
    wayangStore.applyState({ target: 'signalQueue', path: 'signals', data: signals });
  };

  const workerDone = (id: string, status: string): ControllerSignal =>
    signal(id, 'worker_completed', status, { workerId: 'w1', taskId: 't1', taskTitle: '清理日志库', summary: 'done' });

  /** Document order, as a list: a before b ⇔ a.compareDocumentPosition(b) has the FOLLOWING bit. */
  const precedes = (a: Element, b: Element): boolean => (a.compareDocumentPosition(b) & 4) === 4;

  it('unread signals sit below a divider, dimmed, after the conversation and the live indicator', () => {
    act(() => {
      root.render(<ChatArea busy />);
    });
    act(() => {
      setConversation([userEntry(1)]);
      setSignals([workerDone('sig-1', 'unread'), signal('sig-2', 'input', 'unread', { text: '帮我把测试也跑了' })]);
    });

    const divider = byTestId('pending-divider', container);
    expect(divider.textContent).toBe('待处理 · 2');
    const pending = allByTestId('pending-item', container);
    expect(pending.map((el) => el.textContent)).toEqual([expect.stringContaining('清理日志库'), expect.stringContaining('帮我把测试也跑了')]);
    for (const el of pending) expect(el.className).toContain('opacity-60');

    // Conversation row → live indicator → divider → pending rows.
    const live = byTestId('busy-indicator', container);
    // The busy indicator is the Thinking component's dots, with no caption.
    expect(live.querySelector('.wayang-loading-dots')).not.toBeNull();
    expect(live.querySelector('[class*="animate-"]')).not.toBeNull();
    expect(live.textContent).toBe('');
    expect(precedes(container.querySelector('[data-turn-uuid]')!, live)).toBe(true);
    expect(precedes(live, divider)).toBe(true);
    expect(precedes(divider, pending[0])).toBe(true);
    expect(precedes(pending[0], pending[1])).toBe(true);
  });

  it('a single pending item shows the divider without a count', () => {
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
    act(() => {
      setSignals([signal('sig-1', 'input', 'unread', { text: '稍后跑测试' })]);
    });
    expect(byTestId('pending-divider', container).textContent).toBe('待处理');
  });

  it('only unread signals are pending: read ones never enter the block', () => {
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
    act(() => {
      setSignals([workerDone('sig-1', 'read')]);
    });
    expect(queryByTestId('pending-divider', container)).toBeNull();
    expect(allByTestId('pending-item', container)).toHaveLength(0);
  });

  it('once consumed the divider and the dimming are gone', () => {
    act(() => {
      root.render(<ChatArea busy />);
    });
    act(() => {
      setSignals([signal('sig-1', 'input', 'unread', { text: '帮我把测试也跑了' })]);
    });
    expect(byTestId('pending-divider', container)).toBeDefined();
    // The controller picked it up: the signal is read and its message now lives in the conversation.
    act(() => {
      setSignals([signal('sig-1', 'input', 'read', { text: '帮我把测试也跑了' })]);
      setConversation([userEntry(1), { ...userEntry(2), message: { role: 'user', content: '帮我把测试也跑了' } }]);
    });
    expect(queryByTestId('pending-divider', container)).toBeNull();
    expect(allByTestId('pending-item', container)).toHaveLength(0);
    expect(container.textContent).toContain('帮我把测试也跑了');
  });
});

/**
 * Signal 组（见 signal-groups.ts）：时间线里「非用户、非正文」的连续段落收成一组、默认
 * 收起；用户消息、有正文的输出、向用户提问的记录、系统错误行留在明面上。流式中的
 * 那一轮由 ChatArea 单独渲染，永远在组外。
 */
describe('ChatArea signal groups', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setConversation([]);
    setStreaming([]);
  });

  const stamp = '2026-01-01T00:00:00.000Z';
  const base = { parentUuid: null, sessionId: 's-1', timestamp: stamp };
  const proseEntry = (n: number, text: string): AssistantEntry =>
    ({ ...base, type: EEntryType.Assistant, uuid: `a-${n}`, message: { role: 'assistant', content: text } }) as AssistantEntry;
  const toolEntry = (n: number, toolName: string, args: unknown): AssistantEntry =>
    ({
      ...base,
      type: EEntryType.Assistant,
      uuid: `a-${n}`,
      message: { role: 'assistant', content: '' },
      toolCalls: [{ toolCallId: `c-${n}`, toolName, arguments: JSON.stringify(args) }],
      toolResults: [{ toolCallId: `c-${n}`, toolName, output: { type: 'text', value: 'ok' } }],
    }) as AssistantEntry;
  const signalEntry = (n: number, subtype: ESignalSubtype): SignalEntry =>
    ({
      ...base,
      type: EEntryType.Signal,
      uuid: `s-${n}`,
      subtype,
      workerId: 'w1',
      workerType: 'puppet',
      emoji: '🧸',
      taskId: 't1',
      taskTitle: '清理日志库',
      content: '',
    }) as SignalEntry;
  const errorEntry = (n: number): SystemEntry =>
    ({ ...base, type: EEntryType.System, uuid: `e-${n}`, subtype: 'error', content: 'LLM request failed after 3 attempts' }) as SystemEntry;
  const setStreaming = (entries: ConversationEntry[]): void => {
    wayangStore.applyState({ target: 'controllerAgent', path: 'dynamicState.streamingEntries', data: entries });
  };

  /** Document order, as a list: a before b ⇔ a.compareDocumentPosition(b) has the FOLLOWING bit. */
  const precedes = (a: Element, b: Element): boolean => (a.compareDocumentPosition(b) & 4) === 4;
  const toggleGroup = (): void => {
    act(() => {
      byTestId('signal-group-toggle', container).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
  };

  it('consecutive background rows between prose collapse into one closed group', () => {
    act(() => {
      setConversation([
        userEntry(1),
        proseEntry(2, '好，我分给两个 worker。'),
        signalEntry(3, ESignalSubtype.WorkerStarted),
        toolEntry(4, 'add_task', { title: '清理日志库' }),
        signalEntry(5, ESignalSubtype.WorkerCompleted),
        proseEntry(6, '两件事都做完了。'),
      ]);
    });
    const groups = allByTestId('signal-group', container);
    expect(groups).toHaveLength(1);
    expect(groups[0].getAttribute('data-state')).toBe('closed');
    expect(byTestId('signal-group-toggle', groups[0]).textContent).toContain('添加 1 个任务');
    // The group sits between the two prose rows; the user message and both prose rows stay outside.
    const prose = [...container.querySelectorAll('.wayang-assistant-row')];
    expect(prose.map((row) => row.closest('[data-testid="signal-group"]') === null)).toEqual([true, false, true]);
    expect(precedes(prose[0], groups[0])).toBe(true);
    expect(precedes(groups[0], prose[2])).toBe(true);
    expect(container.querySelector('[data-turn-uuid]')?.closest('[data-testid="signal-group"]')).toBeNull();
  });

  it('the toggle opens and closes the group; an open trailing group stays open while more rows arrive', () => {
    const first = [signalEntry(1, ESignalSubtype.TaskQueued), signalEntry(2, ESignalSubtype.WorkerStarted)];
    act(() => {
      setConversation(first);
    });
    expect(byTestId('signal-group', container).getAttribute('data-state')).toBe('closed');
    expect(byTestId('signal-group-toggle', container).textContent).toContain('2 个任务启动');

    toggleGroup();
    expect(byTestId('signal-group', container).getAttribute('data-state')).toBe('open');
    expect(container.querySelectorAll('.wayang-signal-row')).toHaveLength(2);

    // Rows keep arriving at the end: the group keeps its id (and so its state), the summary follows.
    act(() => {
      setConversation([...first, signalEntry(3, ESignalSubtype.WorkerProgress)]);
    });
    expect(byTestId('signal-group', container).getAttribute('data-state')).toBe('open');
    expect(container.querySelectorAll('.wayang-signal-row')).toHaveLength(3);
    expect(byTestId('signal-group-toggle', container).textContent).toContain('1 次进度上报');

    toggleGroup();
    expect(byTestId('signal-group', container).getAttribute('data-state')).toBe('closed');
  });

  it('the streaming row is never folded: a trailing group ends right before it', () => {
    act(() => {
      root.render(<ChatArea busy />);
    });
    act(() => {
      setConversation([userEntry(1), signalEntry(2, ESignalSubtype.WorkerStarted), signalEntry(3, ESignalSubtype.WorkerProgress)]);
      setStreaming([proseEntry(9, '正在输出的那一轮')]);
    });
    const group = byTestId('signal-group', container);
    const live = [...container.querySelectorAll('.wayang-assistant-row')].find((row) => row.textContent?.includes('正在输出的那一轮')) as HTMLElement;
    expect(live.closest('[data-testid="signal-group"]')).toBeNull();
    expect(precedes(group, live)).toBe(true);
  });

  it('a lone background row between prose stays as it is', () => {
    act(() => {
      setConversation([proseEntry(1, '先看一下。'), signalEntry(2, ESignalSubtype.WorkerCompleted), proseEntry(3, '做完了。')]);
    });
    expect(queryByTestId('signal-group', container)).toBeNull();
    expect(container.querySelectorAll('.wayang-signal-row')).toHaveLength(1);
  });

  it('ask-the-user records and system errors stay in the open and split the groups around them', () => {
    act(() => {
      setConversation([
        proseEntry(1, '可以。先确认一件事：'),
        signalEntry(2, ESignalSubtype.WorkerStarted),
        toolEntry(3, 'ask_user_question', { questions: [{ message: '归档保留多久？', type: 'select', options: ['30 天', '90 天'] }] }),
        signalEntry(4, ESignalSubtype.WorkerProgress),
        errorEntry(5),
        signalEntry(6, ESignalSubtype.WorkerProgress),
        signalEntry(7, ESignalSubtype.WorkerFailed),
      ]);
    });
    // Each of them cuts the run: only the two rows after the error are left to form a group.
    const groups = allByTestId('signal-group', container);
    expect(groups).toHaveLength(1);
    expect(byTestId('signal-group-toggle', groups[0]).textContent).toBe('1 次进度上报，1 个任务失败');
    const ask = byTestId('ask-record', container);
    const error = container.querySelector('.wayang-system-row') as HTMLElement;
    expect(error.textContent).toContain('LLM request failed');
    expect(ask.closest('[data-testid="signal-group"]')).toBeNull();
    expect(error.closest('[data-testid="signal-group"]')).toBeNull();
    expect(precedes(ask, error)).toBe(true);
    expect(precedes(error, groups[0])).toBe(true);
  });
});

/**
 * 进行中指示只在列表尾部（思考框自己不画圆点）：controller 在忙、且最后一行还没有可见输出时
 * 才亮——没有流式行，或流式行还在思考阶段（只有 reasoning）。正文或工具一出来就让位。
 */
describe('ChatArea tail activity dots', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: [userEntry(1)] });
    wayangStore.applyState({ target: 'controllerAgent', path: 'dynamicState.streamingEntries', data: [] });
    wayangStore.applyState({ target: 'signalQueue', path: 'signals', data: [] });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const live = (patch: Record<string, unknown>): AssistantEntry =>
    ({ type: EEntryType.Assistant, uuid: 'live', parentUuid: null, sessionId: 's-1', timestamp: '2026-01-01T00:00:02.000Z', message: { role: 'assistant' }, ...patch }) as AssistantEntry;
  const setStreaming = (entries: ConversationEntry[]): void => {
    wayangStore.applyState({ target: 'controllerAgent', path: 'dynamicState.streamingEntries', data: entries });
  };
  const dots = (): HTMLElement | null => queryByTestId('busy-indicator', container);
  const renderBusy = (busy: boolean): void => {
    act(() => {
      root.render(<ChatArea busy={busy} />);
    });
  };

  it('busy with nothing streaming yet: dots at the tail', () => {
    renderBusy(true);
    expect(dots()?.querySelector('.wayang-loading-dots')).not.toBeNull();
  });

  it('the live row is still thinking (reasoning only): the thinking box stays plain, the dots stay at the tail', () => {
    renderBusy(true);
    act(() => {
      setStreaming([live({ message: { role: 'assistant', reasoning: '先看源库大小' } })]);
    });
    const thinking = container.querySelector('.wayang-thinking');
    expect(thinking).not.toBeNull();
    expect(thinking?.querySelector('.wayang-loading-dots')).toBeNull();
    expect(dots()).not.toBeNull();
    // The dots come after the live row.
    expect((thinking!.compareDocumentPosition(dots()!) & 4) === 4).toBe(true);
  });

  it('a live row that exists but has nothing visible yet — the first instant of a new step — keeps the dots on', () => {
    // sections is transiently empty right as a new step starts; the dots must not blink off.
    renderBusy(true);
    act(() => {
      setStreaming([live({ message: { role: 'assistant' } })]);
    });
    expect(dots()).not.toBeNull();
  });

  it('once the live row shows output — text or a tool call — the dots step aside', () => {
    renderBusy(true);
    act(() => {
      setStreaming([live({ message: { role: 'assistant', reasoning: '想一下', content: '好，' } })]);
    });
    expect(dots()).toBeNull();
    act(() => {
      setStreaming([live({ message: { role: 'assistant', reasoning: '想一下' }, toolCalls: [{ toolCallId: 'c1', toolName: 'bash', arguments: '{}' }] })]);
    });
    expect(dots()).toBeNull();
  });

  it('never when the controller is not busy', () => {
    renderBusy(false);
    expect(dots()).toBeNull();
  });
});

/**
 * 吸底跟随 vs 往上翻的手势：滚轮上滚、拖滚动条、PageUp 这类「往上翻」的意图一出现就停掉
 * 跟随，新内容来了不再把列表拽回底部；滚回距底 ≤ 64px 才恢复。scroll 事件只管解锁——
 * 程序化压底也会触发 scroll，不能靠它判锁定。
 * happy-dom 没有布局：滚动几何（scrollHeight / clientHeight / 带钳位的 scrollTop）在这里手工立起来。
 */
describe('ChatArea scroll lock', () => {
  let root: Root;
  let container: HTMLElement;
  let scroller: HTMLElement;
  const geometry = { scrollHeight: 1000, clientHeight: 400 };
  let top = 0;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: [userEntry(1)] });
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
    scroller = byTestId('chat-scroller', container);
    top = 0;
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
    // The mount pin ran before the geometry existed: feed the list again so the pin lands on the stubbed box.
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: [userEntry(1)] });
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: [] });
    wayangStore.applyState({ target: 'controllerAgent', path: 'dynamicState.streamingEntries', data: [] });
  });

  const bottom = (): number => geometry.scrollHeight - geometry.clientHeight;
  /** The list moved (by the user or by the pin) and the browser reports it. */
  const scrollTo = (value: number): void => {
    act(() => {
      scroller.scrollTop = value;
      scroller.dispatchEvent(new Event('scroll'));
    });
  };
  const intent = (event: Event): void => {
    act(() => {
      scroller.dispatchEvent(event);
    });
  };
  const wheelUp = (): void => intent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
  /** More output arrives while the controller streams: the list grows and ChatArea re-renders. */
  const grow = (n: number): void => {
    const entry = {
      type: EEntryType.Assistant,
      uuid: `live-${n}`,
      parentUuid: null,
      sessionId: 's-1',
      timestamp: '2026-01-01T00:00:02.000Z',
      message: { role: 'assistant', content: `streamed ${n}` },
    } as AssistantEntry;
    act(() => {
      geometry.scrollHeight += 300;
      wayangStore.applyState({ target: 'controllerAgent', path: 'dynamicState.streamingEntries', data: [entry] });
    });
  };

  it('follows while pinned — new output keeps the list at the bottom, and the pin itself never counts as a gesture', () => {
    expect(scroller.scrollTop).toBe(bottom());
    grow(1);
    expect(scroller.scrollTop).toBe(bottom());
  });

  it('a wheel-up stops the following: streamed output no longer drags the list down; scrolling back within 64px resumes it', () => {
    wheelUp();
    scrollTo(200);
    expect(scroller.scrollTop).toBe(200);
    grow(1);
    // Still where the user left it — not pinned to the (now larger) bottom.
    expect(scroller.scrollTop).toBe(200);

    // Back near the bottom (≤ 64px away): following resumes, and the next output pins again.
    scrollTo(bottom() - 40);
    grow(2);
    expect(scroller.scrollTop).toBe(bottom());
  });

  it('PageUp and a drag on the scrollbar lock too; a click on the content does not', () => {
    // A 6px scrollbar at the right edge of a 500px-wide box.
    Object.defineProperty(scroller, 'offsetWidth', { configurable: true, get: () => 406 });
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, get: () => 400 });
    scroller.getBoundingClientRect = () => ({ right: 500 }) as DOMRect;

    intent(new PointerEvent('pointerdown', { clientX: 300, bubbles: true }));
    grow(1);
    expect(scroller.scrollTop).toBe(bottom());

    intent(new PointerEvent('pointerdown', { clientX: 498, bubbles: true }));
    scrollTo(200);
    grow(2);
    expect(scroller.scrollTop).toBe(200);

    scrollTo(bottom());
    intent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
    scrollTo(100);
    grow(3);
    expect(scroller.scrollTop).toBe(100);
  });

  it('a wheel-up on a list shorter than the viewport locks nothing — there is nowhere to scroll up to', () => {
    geometry.scrollHeight = 300;
    wheelUp();
    // Output makes the list outgrow the viewport: following was never switched off.
    grow(1);
    expect(scroller.scrollTop).toBe(bottom());
  });
});
