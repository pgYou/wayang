// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ControllerSignal, ConversationEntry, UserEntry } from '@wayang-ai/protocol';
import { EEntryType, ESignalSubtype, type AssistantEntry, type SignalEntry, type SystemEntry } from '@wayang-ai/protocol/types/conversation';
import { wayangStore } from '@/renderer/shared/lib/store';
import { pendingOutbox } from '@/renderer/shared/lib/pending-outbox';
import { byTestId, allByTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { ChatArea } from '@/renderer/main-window/pages/chat/chat-area';
import { useAtBottom } from '@/renderer/main-window/pages/chat/use-at-bottom';

/** A conversation slice value as the server sends it: a tail page (issue 124). */
const page = (entries: unknown[]): unknown => ({ entries, pending: null, before: null, after: null, found: true });
/** The entry being generated, as it arrives: a delta on the conversation list. */
const pending = (entries: unknown[]): unknown => ({ pending: entries[0] ?? null });

/** 回底按钮的消费者（应用里是 ChatPage 经 useAtBottom 接线）：非底部才渲染。 */
function BottomButton() {
  const { atBottom, scrollToBottom } = useAtBottom();
  return atBottom ? null : <button data-testid="to-bottom" onClick={scrollToBottom} />;
}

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
  wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page(entries) });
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
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: pending(entries) });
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
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([userEntry(1)]) });
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: pending([]) });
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
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: pending(entries) });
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

  /** 不含任何子元素的 assistant 行：没有任何可画的东西，却有列表子元素之间的 12px gap。 */
  const emptyAssistantRows = (): HTMLElement[] =>
    Array.from(container.querySelectorAll<HTMLElement>('.wayang-assistant-row')).filter((row) => row.childElementCount === 0);

  /**
   * 流式条目在第一块到达时就发布，而第一块可以只有空白（很多模型的正文以空行开头）：转换出来没有
   * 任何可显示的段落。它不能在列表里留一个 0 高的行——圆点上方的空白会在 12px 与 24px 之间来回跳，
   * 吸底的列表跟着抖。已提交的空步骤同理。happy-dom 没有布局，钉住的是结构。
   */
  it('a live entry with nothing to show yet (whitespace-only first chunk) leaves no empty row above the dots', () => {
    renderBusy(true);
    act(() => {
      setStreaming([live({ message: { role: 'assistant', content: '\n\n', reasoning: ' ' } })]);
    });
    expect(dots()).not.toBeNull();
    expect(emptyAssistantRows()).toEqual([]);
    // 圆点紧跟在最后一个有内容的块后面，中间没有夹一行空的 assistant。
    expect(dots()!.previousElementSibling?.classList.contains('wayang-assistant-row')).toBe(false);
  });

  it('a committed step with nothing to show leaves no empty row in the list', () => {
    renderBusy(true);
    act(() => {
      wayangStore.applyState({
        target: 'controllerAgent',
        path: 'conversation', data: page([
          userEntry(1),
          live({ uuid: 'a-1', message: { role: 'assistant', content: '好的，我来处理。' } }),
          live({ uuid: 'a-2', message: { role: 'assistant', content: ' \n', reasoning: '' } }),
        ],)
      });
    });
    expect(emptyAssistantRows()).toEqual([]);
    expect(container.querySelectorAll('.wayang-assistant-row')).toHaveLength(1);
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

  // A compaction (cold-start or the context ring's button) is not a turn — nothing streams —
  // but it can run for minutes, so the tail keeps the dots until it ends.
  it('compacting with nothing streaming: dots at the tail, busy or not', () => {
    act(() => {
      root.render(<ChatArea busy={false} compacting />);
    });
    expect(dots()?.querySelector('.wayang-loading-dots')).not.toBeNull();
  });

  it('compacting steps aside for visible live output, like busy does', () => {
    act(() => {
      root.render(<ChatArea busy={false} compacting />);
    });
    act(() => {
      setStreaming([live({ message: { role: 'assistant', content: '好，' } })]);
    });
    expect(dots()).toBeNull();
  });

  it('compacting off: no dots when neither busy nor compacting', () => {
    act(() => {
      root.render(<ChatArea busy={false} compacting={false} />);
    });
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
    geometry.scrollHeight = 1000;
    geometry.clientHeight = 400;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([userEntry(1)]) });
    act(() => {
      root.render(
        <>
          <ChatArea busy={false} />
          <BottomButton />
        </>
      );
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
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([userEntry(1)]) });
    });
    // atBottom 是模块级状态（useAtBottom 的外部订阅），跨用例留着上一个用例的结尾：报一次 scroll
    // 把每个用例的起点统一成「在底部、跟随中」。
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([]) });
    wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: pending([]) });
    vi.unstubAllGlobals();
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
  /**
   * 触控板上滚一小步：wheel 事件 → 浏览器当场把列表挪动并排队 scroll 事件。整步在同一帧里完成，
   * 手势与 scroll 事件之间没有渲染周期——流式片段只会紧跟在它后面到达。
   */
  const trackpadStepUp = (px: number): void => {
    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -px, bubbles: true }));
      scroller.scrollTop = scroller.scrollTop - px;
      scroller.dispatchEvent(new Event('scroll'));
    });
  };
  /**
   * 行内可滚动块（展开的详情行、代码块、思考框正文）的几何。Tailwind 类在 happy-dom 里不是样式表，
   * overflow-y 和尺寸都手工立起来；组件读的是全局 getComputedStyle，stub 它而不是 window 上的那个。
   */
  const stubScrollable = (el: HTMLElement, scrollTop: number): void => {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 300 });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 100 });
    Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => scrollTop, set: () => undefined });
    const originalComputed = globalThis.getComputedStyle;
    vi.stubGlobal('getComputedStyle', (node: Element) => (node === el ? { overflowY: 'auto' } : originalComputed(node)));
  };
  /** 流式中的思考行：思考框正文（thinking-content）是时间线里真实存在的行内可滚动块。 */
  const thinkingLive = (): HTMLElement => {
    act(() => {
      wayangStore.applyState({
        target: 'controllerAgent',
        path: 'conversation', data: pending([{ type: EEntryType.Assistant, uuid: 'live', parentUuid: null, sessionId: 's-1', timestamp: '2026-01-01T00:00:02.000Z', message: { role: 'assistant', reasoning: '先看源库大小' } } as AssistantEntry],)
      });
    });
    return byTestId('thinking-content', container);
  };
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
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: pending([entry]) });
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

  /**
   * 触控板的小步上滚：每一步都还在 64px 的「在底部」带里。手势置锁之后浏览器报出来的 scroll 事件
   * 若只按「距底 ≤ 64px」解锁，第一下就把锁解开，紧跟的流式片段立刻压回底部——每一步都如此，
   * 用户就被按在底部上滚不走。scroll 解锁必须同时看方向：往下走并落回带内才算回底。
   */
  it('a small trackpad step up holds the lock: the streamed chunk right behind it does not drag the list back down', () => {
    grow(1);
    expect(scroller.scrollTop).toBe(bottom());
    trackpadStepUp(12);
    trackpadStepUp(12);
    expect(scroller.scrollTop).toBe(bottom() - 24);
    grow(2);
    // Still where the user left it — 24px up from the old bottom, not pinned to the new one.
    expect(scroller.scrollTop).toBe(bottom() - 324);
  });

  it('a step up and back down inside the 64px band is a return to the bottom: following resumes', () => {
    grow(1);
    trackpadStepUp(12);
    scrollTo(bottom());
    grow(2);
    expect(scroller.scrollTop).toBe(bottom());
  });

  /**
   * 行内可滚动块（思考框正文、展开的详情行、代码块）上的滚轮会冒泡到列表容器。那块自己还能往上滚时
   * 这一下归它——容器根本没动，锁了也不会有 scroll 事件来解：人明明在底部，跟随却停了、回底按钮也不出现。
   */
  it('a wheel-up over a sub-block that can still scroll up is not a gesture on the list: following goes on', () => {
    const nested = thinkingLive();
    stubScrollable(nested, 100);
    act(() => {
      nested.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, bubbles: true }));
    });
    grow(1);
    expect(scroller.scrollTop).toBe(bottom());
    expect(queryByTestId('to-bottom', container)).toBeNull();
  });

  it('PageUp with the focus inside a scrollable sub-block scrolls that block, not the list', () => {
    const nested = thinkingLive();
    stubScrollable(nested, 100);
    act(() => {
      nested.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
    });
    grow(1);
    expect(scroller.scrollTop).toBe(bottom());
  });

  it('a wheel-up over a sub-block already at its top edge chains to the list and locks like a direct wheel-up', () => {
    const nested = thinkingLive();
    stubScrollable(nested, 0);
    act(() => {
      nested.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
    });
    scrollTo(200);
    grow(1);
    expect(scroller.scrollTop).toBe(200);
  });

  /**
   * 程序化跳转（轮次导航圆点、成对事件回跳）不是输入事件，锁认不出它：跳转之前要先停掉跟随
   * （use-stop-following 经 ChatArea 下发），不然跳到早先轮次之后紧跟的流式片段把列表拽回底部；
   * 回底按钮随意图亮出。happy-dom 没有布局：scrollIntoView 是 stub，跳转的位移由测试代浏览器报出来。
   */
  it('a turn-nav jump while streaming stops the following: the chunk right behind it does not drag the list back, and the back-to-bottom button shows', () => {
    // The rail is virtualised against its own clientHeight: happy-dom lays nothing out, so give every
    // element a 400px one for the duration of this case (the scroller's own box is an instance stub,
    // which takes precedence, and nothing else here reads the height).
    const heightProto = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight') ? HTMLElement.prototype : Element.prototype;
    const box = vi.spyOn(heightProto, 'clientHeight', 'get').mockReturnValue(400);
    try {
      act(() => {
        wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([userEntry(1), userEntry(2)]) });
      });
      grow(1);
      expect(scroller.scrollTop).toBe(bottom());
      expect(queryByTestId('to-bottom', container)).toBeNull();

      const dot = container.querySelector<HTMLElement>('[data-nav-index="0"]');
      expect(dot).not.toBeNull();
      act(() => {
        dot!.click();
      });
      // The intent alone shows the button — before the browser has moved anything.
      expect(byTestId('to-bottom', container)).toBeDefined();
      // The browser performs the jump; the streamed chunk behind it leaves the list where the jump landed.
      scrollTo(200);
      grow(2);
      expect(scroller.scrollTop).toBe(200);
      expect(byTestId('to-bottom', container)).toBeDefined();
    } finally {
      box.mockRestore();
    }
  });

  /**
   * 翻页键的监听挂 window，不挂在容器上：容器自己不可聚焦，焦点在 body（没聚焦任何东西）时
   * PageUp 照样滚它，锁得跟上。焦点在输入控件里是编辑操作、焦点在容器外的别的区域时滚的是那边——不锁。
   * 「没锁」这样验：先做一次非手势的小位移（不置锁、仍在 64px 带内），再来新内容——还跟着就是没锁。
   */
  it('PageUp with no focused element (the key lands on body) locks too; from an input or another region it does not', () => {
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
    });
    scrollTo(100);
    grow(1);
    expect(scroller.scrollTop).toBe(100);
    expect(byTestId('to-bottom', container)).toBeDefined();

    // Back at the bottom: following resumes.
    scrollTo(bottom());
    grow(2);
    expect(scroller.scrollTop).toBe(bottom());

    // An input inside the list: PageUp is an editing key there (the list is not what scrolls).
    const input = document.createElement('input');
    scroller.appendChild(input);
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
    });
    scrollTo(bottom() - 10);
    grow(3);
    expect(scroller.scrollTop).toBe(bottom());

    // Focus on an element outside the list (side panel, header): the key scrolls that region.
    const outside = document.createElement('div');
    document.body.appendChild(outside);
    try {
      act(() => {
        outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      });
      scrollTo(bottom() - 10);
      grow(4);
      expect(scroller.scrollTop).toBe(bottom());
    } finally {
      outside.remove();
    }
  });

  it('the back-to-bottom button releases the lock and the list follows again', () => {
    grow(1);
    wheelUp();
    scrollTo(200);
    grow(2);
    expect(scroller.scrollTop).toBe(200);
    const button = byTestId('to-bottom', container);
    scroller.scrollTo = vi.fn();
    act(() => {
      button.click();
    });
    expect(queryByTestId('to-bottom', container)).toBeNull();
    grow(3);
    expect(scroller.scrollTop).toBe(bottom());
  });

  it('locked while the list keeps growing: the back-to-bottom button shows once the reader is more than 64px up', () => {
    grow(1);
    trackpadStepUp(12);
    expect(queryByTestId('to-bottom', container)).toBeNull();
    // 300px of output land under a stationary reader: no scroll event reports the new distance.
    grow(2);
    expect(scroller.scrollTop).toBe(bottom() - 312);
    expect(byTestId('to-bottom', container)).toBeDefined();
  });

  it('the input card swapping (AskPanel ↔ Composer) only changes the box: nothing locks, the next output still follows', () => {
    grow(1);
    // AskPanel is taller: the list box shrinks and the bottom padding grows with it. No input, no scroll event.
    geometry.clientHeight = 300;
    geometry.scrollHeight += 100;
    grow(2);
    expect(scroller.scrollTop).toBe(bottom());
  });

  /**
   * 会话身份变化（切换会话、懒新会话的 server 会话在首条消息时建立）：跟随回到默认。ChatArea 不随切换
   * 重挂载（切换走 IPC + store.rehydrate），上一场里往上翻锁住的 pinnedRef 会残留——不复位的话新会话
   * 不自动滚底。身份信号是 connection.sessionId：server ready 时报出，先于新内容到达；此时列表还是
   * 旧内容，复位只动意图、不动列表（按钮照旧内容的几何留着），新内容到达时吸底 effect 按默认的跟随压到底，
   * 按钮随压底收起。
   */
  it('switching sessions while locked restores following: the new session pins to the bottom and the back-to-bottom button goes away', () => {
    grow(1);
    wheelUp();
    scrollTo(200);
    grow(2);
    expect(scroller.scrollTop).toBe(200);
    expect(byTestId('to-bottom', container)).toBeDefined();

    // The switch in flight (no session id yet) is not an identity: nothing moves.
    act(() => {
      wayangStore.applyStatus({ phase: 'connecting', detail: 'switching session (resume:s-2)' });
    });
    expect(scroller.scrollTop).toBe(200);
    expect(byTestId('to-bottom', container)).toBeDefined();

    // server ready 报出新会话；rehydrate 还没回来，列表仍是旧内容、停在读者翻上去的位置。
    act(() => {
      wayangStore.applyStatus({ phase: 'ready', sessionId: 's-2' });
    });
    expect(scroller.scrollTop).toBe(200);
    expect(byTestId('to-bottom', container)).toBeDefined();

    // 新会话的内容到了（新会话的几何）：跟随已复位，压到底，按钮随即收起。
    act(() => {
      geometry.scrollHeight = 1200;
      wayangStore.applyState({
        target: 'controllerAgent',
        path: 'conversation', data: page([{ ...userEntry(1), sessionId: 's-2' }, { ...userEntry(2), sessionId: 's-2' }],)
      });
    });
    expect(scroller.scrollTop).toBe(bottom());
    expect(queryByTestId('to-bottom', container)).toBeNull();

    // And the new session's output keeps being followed.
    grow(3);
    expect(scroller.scrollTop).toBe(bottom());
  });

  it('a lazy new session follows again: the cleared view is at the bottom, and the server session created by the first message resets the lock', () => {
    grow(1);
    wheelUp();
    scrollTo(200);
    grow(2);
    expect(byTestId('to-bottom', container)).toBeDefined();

    // 「新会话」只清本地视图：空态比视口短，按当前内容重算即在底部，按钮先收起（锁还在，但没内容可跟）。
    act(() => {
      geometry.scrollHeight = 400;
      wayangStore.resetSlices();
    });
    expect(queryByTestId('to-bottom', container)).toBeNull();

    // 首条消息才建立 server 会话（新 sessionId），内容随后到达：跟随是默认的，压到底并继续跟随。
    act(() => {
      wayangStore.applyStatus({ phase: 'ready', sessionId: 's-9' });
    });
    act(() => {
      geometry.scrollHeight = 1200;
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([{ ...userEntry(1), sessionId: 's-9' }]) });
    });
    expect(scroller.scrollTop).toBe(bottom());
    grow(1);
    expect(scroller.scrollTop).toBe(bottom());
  });
});

/**
 * 走表的组（docs/develop/desktop-v1.1.1/elapsed-timer-realtime.md §3.1）：只有时间线尾部的组在
 * controller busy 或任务在途（running/pending）时 live；正文回复一 commit 它就不再是尾组，停表。
 */
describe('ChatArea live group', () => {
  let root: Root;
  let container: HTMLElement;
  const stamp = '2026-01-01T00:00:00.000Z';
  const base = { parentUuid: null, sessionId: 's-1', timestamp: stamp };
  const proseEntry = (n: number): AssistantEntry =>
    ({ ...base, type: EEntryType.Assistant, uuid: `a-${n}`, message: { role: 'assistant', content: '两件事都做完了。' } }) as AssistantEntry;
  const signalEntry = (n: number): SignalEntry =>
    ({
      ...base,
      type: EEntryType.Signal,
      uuid: `s-${n}`,
      subtype: ESignalSubtype.WorkerStarted,
      workerId: 'w1',
      workerType: 'puppet',
      emoji: '🧸',
      taskId: 't1',
      taskTitle: '清理日志库',
      content: '',
    }) as SignalEntry;
  const GROUP = [signalEntry(2), signalEntry(3)];
  const setTasks = (running: unknown[], pending: unknown[]): void => {
    wayangStore.applyState({ target: 'engine', path: 'tasks.running', data: running });
    wayangStore.applyState({ target: 'engine', path: 'tasks.pending', data: pending });
  };
  const liveStates = (): (string | null)[] => allByTestId('signal-group', container).map((group) => group.getAttribute('data-live'));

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
    setConversation([]);
    setTasks([], []);
  });

  it('busy: the trailing group ticks; once a prose reply lands after it, the group is no longer live', () => {
    act(() => {
      root.render(<ChatArea busy />);
    });
    act(() => {
      setConversation([userEntry(1), ...GROUP]);
    });
    expect(liveStates()).toEqual(['true']);

    act(() => {
      setConversation([userEntry(1), ...GROUP, proseEntry(4)]);
    });
    expect(liveStates()).toEqual(['false']);
  });

  it('not busy but tasks in flight: the trailing group still ticks — and stops once nothing is running or pending', () => {
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
    act(() => {
      setConversation([userEntry(1), ...GROUP]);
    });
    expect(liveStates()).toEqual(['false']);

    act(() => {
      setTasks([{ taskId: 't1' }], []);
    });
    expect(liveStates()).toEqual(['true']);
    act(() => {
      setTasks([], [{ taskId: 't2' }]);
    });
    expect(liveStates()).toEqual(['true']);
    act(() => {
      setTasks([], []);
    });
    expect(liveStates()).toEqual(['false']);
  });
});

/**
 * issue #158 §3 本地待发表的接线：按会话身份过滤（切会话后上一场的待发行不渲染）、
 * 已转正集合压住旧的未读快照、空闲路径的真实信号过完宽限期才接管分区。
 */
describe('ChatArea local pending rows (issue #158)', () => {
  let root: Root;
  let container: HTMLElement;
  const U1 = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f';
  const inputSignal = (id: string, uuid: string, status: string): ControllerSignal =>
    ({ id, source: 'user', type: 'input', payload: { text: 'hello', uuid }, timestamp: 0, status }) as unknown as ControllerSignal;
  const setSignals = (signals: ControllerSignal[]): void => {
    wayangStore.applyState({ target: 'signalQueue', path: 'signals', data: signals });
  };
  const localRow = (): HTMLElement | null => queryByTestId('local-pending-item', container);
  const pendingRows = (): HTMLElement[] => allByTestId('pending-item', container);

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    pendingOutbox.clear();
    wayangStore.applyStatus({ phase: 'ready', sessionId: 's-a' });
    act(() => {
      root.render(<ChatArea busy={false} />);
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setSignals([]);
    pendingOutbox.clear();
    wayangStore.applyStatus({ phase: 'ready', sessionId: 's-1' });
  });

  it('pending rows belong to their session: another session does not render them, coming back does', () => {
    act(() => {
      pendingOutbox.add({ uuid: U1, text: 'from session A', queued: false, scope: pendingOutbox.scopeFor('s-a') });
    });
    expect(localRow()?.textContent).toContain('from session A');
    act(() => {
      wayangStore.applyStatus({ phase: 'ready', sessionId: 's-b' });
    });
    expect(localRow()).toBeNull();
    expect(pendingRows()).toHaveLength(0);
    act(() => {
      wayangStore.applyStatus({ phase: 'ready', sessionId: 's-a' });
    });
    expect(localRow()?.textContent).toContain('from session A');
  });

  it('a `session:none` orphan is cleaned once its user row lands: the cleanup scans the whole outbox, not the current scope', () => {
    const orphan = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0e';
    // Sent before the session id was known: its scope is never the current one, so it is
    // not among pendingInputs — a per-scope cleanup would leave it in the outbox forever.
    act(() => {
      pendingOutbox.add({ uuid: orphan, text: 'orphan', queued: false, scope: pendingOutbox.scopeFor(undefined) });
    });
    expect(pendingOutbox.scopeFor(undefined)).toBe('session:none');
    expect(localRow()).toBeNull();
    expect(pendingOutbox.all().map((p) => p.uuid)).toEqual([orphan]);
    try {
      act(() => {
        setConversation([{ ...userEntry(1), uuid: orphan }]);
      });
      expect(pendingOutbox.all()).toEqual([]);
    } finally {
      // The store's conversation outlives the test: do not leak the row into the next one.
      setConversation([]);
    }
  });

  it('a landed UUID does not revive as a greyed row under an old unread snapshot', () => {
    act(() => {
      pendingOutbox.add({ uuid: U1, text: 'hello', queued: true, scope: 'session:s-a' });
    });
    expect(pendingRows()).toHaveLength(1);
    act(() => {
      pendingOutbox.remove(U1);
    });
    expect(pendingRows()).toHaveLength(0);
    // Stale push: the signal with this UUID is still unread, the local row is gone.
    act(() => {
      setSignals([inputSignal('sig-1', U1, 'unread')]);
    });
    expect(pendingRows()).toHaveLength(0);
    expect(queryByTestId('pending-divider', container)).toBeNull();
    expect(localRow()).toBeNull();
  });

  it('idle path: a real unread signal takes the row over only once it outlives the grace period', async () => {
    act(() => {
      pendingOutbox.add({ uuid: U1, text: 'hello', queued: false, scope: 'session:s-a' });
    });
    act(() => {
      setSignals([inputSignal('sig-1', U1, 'unread')]);
    });
    // Immediately: still the plain tail row, no divider — the unread→read gap does not flash.
    expect(localRow()?.textContent).toContain('hello');
    expect(queryByTestId('pending-divider', container)).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 220));
    });
    expect(localRow()).toBeNull();
    expect(pendingRows()).toHaveLength(1);
    // Consumed before the row lands: the real signal is read, the local tail row is back.
    act(() => {
      setSignals([inputSignal('sig-1', U1, 'read')]);
    });
    expect(pendingRows()).toHaveLength(0);
    expect(queryByTestId('pending-divider', container)).toBeNull();
    expect(localRow()?.textContent).toContain('hello');
  });

  it('idle path: a signal consumed inside the grace period never shows the divider', async () => {
    act(() => {
      pendingOutbox.add({ uuid: U1, text: 'hello', queued: false, scope: 'session:s-a' });
    });
    act(() => {
      setSignals([inputSignal('sig-1', U1, 'unread')]);
    });
    act(() => {
      setSignals([inputSignal('sig-1', U1, 'read')]);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 220));
    });
    expect(queryByTestId('pending-divider', container)).toBeNull();
    expect(pendingRows()).toHaveLength(0);
    expect(localRow()?.textContent).toContain('hello');
  });
});
