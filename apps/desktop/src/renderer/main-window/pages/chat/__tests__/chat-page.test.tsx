// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ActiveWorkerInfo, TaskDetail } from '@wayang-ai/protocol';
import { EEntryType, type UserEntry } from '@wayang-ai/protocol/types/conversation';
import { wayangStore } from '@/renderer/shared/lib/store';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { pendingOutbox } from '@/renderer/shared/lib/pending-outbox';
import { ChatPage } from '../chat-page';
import { StoreProvider, createUiStore } from '@/renderer/main-window/stores/ui-store';
import { editorOf, KEY, press, sendText, type as typeInto } from '../prompt-editor/__tests__/editor-harness';

/** A conversation slice value as the server sends it: a tail page (issue 124). */
const page = (entries: unknown[]): unknown => ({ entries, pending: null, before: null, after: null, found: true });

/** What the fake bridge answers to sendInput; the failure-backfill tests swap it per case. */
let sendInputResult: unknown = { ok: true, status: 'accepted' };
let sendInputThrows = false;
/** While set, sendInput waits on this promise — a failure that lands after the user kept typing. */
let sendInputGate: Promise<unknown> | null = null;

/**
 * worker 面板在 chat 页上的接线。整页左右两块：左块 = header + 对话区（对话列表 → 卡片面板，
 * 顺序固定），右块 = worker 侧边页，通到窗口顶（header 不延伸过去）。
 * header 的指示器恒展示，交互也一直在（没有 worker 时 hover 出空面板、点击固定空面板）；
 * 图钉内嵌在指示器右侧，只在悬浮面板出来时可见，平时隐形占位——宽度不变。
 * 末尾一条是 composer 草稿在 UI store 里的接线（输入栏被 AskPanel 顶替再回来）。
 */

const START = new Date(2026, 10, 30, 8, 10).getTime();

const WORKERS: ActiveWorkerInfo[] = [
  { workerId: 'w1', taskId: 't1', startedAt: START, workerType: 'puppet', taskTitle: '重试归档慢查询日志', emoji: '🧸', status: 'running' },
  { workerId: 'w2', taskId: 't2', startedAt: START, workerType: 'claude-code', taskTitle: '给冷数据补建索引', emoji: '🤖', status: 'running' },
];

const TASKS: TaskDetail[] = WORKERS.map((w) => ({
  id: w.taskId,
  title: w.taskTitle,
  description: '',
  priority: 'normal',
  status: 'running',
  createdAt: START,
  startedAt: START,
  workerSessionId: w.workerId,
  workerType: w.workerType,
}));

describe('ChatPage — worker panel', () => {
  let root: Root;
  let container: HTMLElement;
  // composer 草稿所在的 UI store：整份文件共用一份（页面也只挂载一次）。
  const uiStore = createUiStore();

  beforeAll(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // The preload bridge, as far as the chat page touches it while idle.
    const idle = async () => undefined;
    (window as unknown as { wayang: unknown }).wayang = {
      onWindowState: () => () => {},
      abort: idle,
      answerInquiry: idle,
      cancelTask: idle,
      sendInput: async () => {
        if (sendInputThrows) throw new Error('bridge down');
        return sendInputGate ?? sendInputResult;
      },
      // A worker's conversation is followed by subscription (issue 124): the
      // opening page comes back from subscribe; nothing is ever pushed here.
      subscribeWorkerConversation: async () => ({ key: 'worker::conversation', page: page([]) }),
      unsubscribeWorkerConversation: idle,
      readList: async () => page([]),
      locateList: idle,
      listSessions: async () => [],
    };
    container = document.createElement('div');
    document.body.appendChild(container);
    wayangStore.applyStatus({ phase: 'ready', sessionId: 'active-session' });
    root = createRoot(container);
    // 草稿在 UI store 里：页面必须包在 StoreProvider 里渲染（与 App.tsx 的接线一致）。
    act(() => {
      root.render(
        <StoreProvider store={uiStore}>
          <ChatPage />
        </StoreProvider>,
      );
    });
  });

  afterAll(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  beforeEach(() => {
    act(() => {
      wayangStore.applyState({ target: 'engine', path: 'activeWorkers', data: [] });
      wayangStore.applyState({ target: 'engine', path: 'tasks.running', data: [] });
      wayangStore.applyState({ target: 'engine', path: 'tasks.pending', data: [] });
      wayangStore.applyState({ target: 'engine', path: 'tasks.history', data: [] });
    });
  });

  const fire = (testId: string, type: 'mouseover' | 'mouseout' | 'click'): void => {
    act(() => {
      const related = type === 'click' ? undefined : document.body;
      byTestId(testId, container).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget: related }));
    });
  };
  const setWorkers = (): void => {
    act(() => {
      wayangStore.applyState({ target: 'engine', path: 'activeWorkers', data: WORKERS });
      wayangStore.applyState({ target: 'engine', path: 'tasks.running', data: TASKS });
    });
  };
  /** The page (and its panel state) lives for the whole file: bring the panel back to hidden. */
  const ensureHidden = (): void => {
    if (byTestId('worker-indicator', container).getAttribute('aria-pressed') === 'true') fire('worker-indicator', 'click');
  };

  it('the indicator is always there — with no workers it reads zero', () => {
    ensureHidden();
    expect(byTestId('worker-indicator', container).textContent).toBe('0 Worker 运行中');
    expect(queryByTestId('worker-panel-floating', container)).toBeNull();
  });

  it('with no workers the interactions stay: hover floats an empty panel, a click pins it', async () => {
    ensureHidden();
    fire('worker-indicator', 'mouseover');
    expect(byTestId('worker-panel-floating-empty', container).textContent).toBe('没有运行中的 worker');
    fire('worker-indicator', 'click');
    expect(byTestId('worker-panel-pinned', container).dataset.open).toBe('open');
    expect(byTestId('worker-panel-pinned-empty', container).textContent).toBe('没有运行中的 worker');
    fire('worker-indicator', 'click');
    expect(byTestId('worker-panel-pinned', container).dataset.open).toBe('closed');
    // Let the floating sheet's fade-out finish so later tests start clean.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  });

  it('the icon slot sits inside the indicator: a pin while the panel floats, a collapse arrow once pinned, hidden otherwise — its space is always kept', async () => {
    ensureHidden();
    setWorkers();
    const slot = (): HTMLElement => byTestId('worker-indicator-slot', container);
    const indicator = byTestId('worker-indicator', container);
    expect(indicator.contains(slot())).toBe(true);
    expect(slot().dataset.visible).toBe('false');
    expect(slot().classList.contains('invisible')).toBe(true);
    expect(slot().dataset.icon).toBe('pin');

    fire('worker-indicator', 'mouseover');
    expect(slot().dataset.visible).toBe('true');
    expect(slot().dataset.icon).toBe('pin');
    expect(slot().tagName.toLowerCase()).toBe('svg');
    expect(slot().classList.contains('invisible')).toBe(false);

    // Pinned: the slot shows "collapse to the top" and stays visible — it is how you close the panel.
    fire('worker-indicator', 'click');
    expect(byTestId('worker-panel-pinned', container).dataset.open).toBe('open');
    expect(slot().dataset.visible).toBe('true');
    expect(slot().dataset.icon).toBe('collapse');
    expect(slot().classList.contains('invisible')).toBe(false);
    expect(indicator.getAttribute('title')).toBe('收起 worker 面板');

    fire('worker-indicator', 'click');
    expect(slot().dataset.visible).toBe('false');
    // Let the floating sheet's fade-out finish so later tests start clean.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  });

  it('the conversation column and the composer take their side insets from one place on the column', () => {
    // The insets live as CSS variables on the chat column (chat-page.scss); both the reading column
    // and the composer container read them, so pinning the panel narrows the two together.
    ensureHidden();
    // The reading column only exists once there is something to read.
    const user: UserEntry = {
      type: EEntryType.User,
      uuid: 'u-1',
      parentUuid: null,
      sessionId: 's-1',
      timestamp: '2026-11-30T08:00:00.000Z',
      message: { role: 'user', content: '帮我把日志库清理一下' },
    };
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'conversation', data: page([user]) });
    });
    const column = container.querySelector('.wayang-chat-column') as HTMLElement;
    expect(column).not.toBeNull();
    const reading = column.querySelector('.max-w-250') as HTMLElement;
    expect(reading.className).toContain('pl-(--chat-inset-left)');
    expect(reading.className).toContain('pr-(--chat-inset-right)');
    expect(reading.className).not.toMatch(/\bp[xy]-\d/);
    const composer = column.querySelector('.wayang-composer-float')?.parentElement as HTMLElement;
    expect(composer.className).toContain('pl-(--chat-card-inset-left)');
    expect(composer.className).toContain('pr-(--chat-card-inset-right)');
    expect(composer.className).not.toMatch(/\bp[xy]-\d/);
    // The switch is the column's data-panel attribute — the only place the pinned state is expressed.
    setWorkers();
    expect(column.dataset.panel).toBeUndefined();
    fire('worker-indicator', 'click');
    expect(column.dataset.panel).toBe('pinned');
    fire('worker-indicator', 'click');
  });

  it('hover floats the panel over the conversation; leaving hides it again', async () => {
    ensureHidden();
    setWorkers();
    vi.useFakeTimers();
    try {
      fire('worker-indicator', 'mouseover');
      expect(queryByTestId('worker-panel-floating', container)).not.toBeNull();
      expect(byTestId('worker-card-w1', container).textContent).toContain('重试归档慢查询日志');
      fire('worker-indicator', 'mouseout');
      // Hide (180ms) → fade out → unmount (+180ms): three timers in a chain, and React only
      // commits the next link between steps — so advance in two goes.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(byTestId('worker-panel-floating', container).classList.contains('wayang-worker-floating--closing')).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(queryByTestId('worker-panel-floating', container)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a click on the indicator pins the panel — also from the floating sheet — and a second click closes it', () => {
    ensureHidden();
    setWorkers();
    fire('worker-indicator', 'click');
    expect(byTestId('worker-panel-pinned', container).dataset.open).toBe('open');
    fire('worker-indicator', 'click');
    expect(byTestId('worker-panel-pinned', container).dataset.open).toBe('closed');
  });

  it('clicking a card opens that worker in the side page; closing its tab closes the side page', async () => {
    ensureHidden();
    setWorkers();
    fire('worker-indicator', 'click');
    fire('worker-card-w2', 'click');
    expect(byTestId('worker-side', container).dataset.open).toBe('open');
    expect(byTestId('worker-tab-w2', container).dataset.active).toBe('true');
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      byTestId('worker-tab-w2', container).querySelector('.wayang-worker-tab__close')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(queryByTestId('worker-tab-w2', container)).toBeNull();
    expect(byTestId('worker-side', container).dataset.open).toBe('closed');
    fire('worker-indicator', 'click');
  });

  it('a pinned panel with no workers left says so and can still be closed', () => {
    ensureHidden();
    setWorkers();
    fire('worker-indicator', 'click');
    act(() => {
      wayangStore.applyState({ target: 'engine', path: 'activeWorkers', data: [] });
      wayangStore.applyState({ target: 'engine', path: 'tasks.running', data: [] });
    });
    expect(byTestId('worker-indicator', container).textContent).toBe('0 Worker 运行中');
    expect(byTestId('worker-panel-pinned-empty', container)).not.toBeNull();
    fire('worker-indicator', 'click');
    expect(byTestId('worker-panel-pinned', container).dataset.open).toBe('closed');
  });

  it('the draft outlives the composer: text typed before a pending inquiry is still there once it is gone', () => {
    const composerText = (): string => sendText(editorOf(container));
    act(() => typeInto(editorOf(container), '等它问完我接着写'));
    expect(composerText()).toBe('等它问完我接着写');

    // ask_user_question 到来：回答面板顶替输入栏，Composer 被卸载。
    act(() => {
      wayangStore.applyState({
        target: 'controllerAgent',
        path: 'runtimeState.pendingInquiry',
        data: { questions: [{ message: '清理几天以前的日志？', type: 'text' }], index: 0 },
      });
    });
    expect(queryByTestId('ask-panel', container)).not.toBeNull();
    expect(container.querySelector('.wayang-composer-float')).toBeNull();

    // 问完（或跳过）：输入栏回来，Composer 重挂载，草稿还在。
    act(() => {
      wayangStore.applyState({ target: 'controllerAgent', path: 'runtimeState.pendingInquiry', data: null });
    });
    expect(queryByTestId('ask-panel', container)).toBeNull();
    expect(composerText()).toBe('等它问完我接着写');

    // 收尾：草稿不留给后面的测试。
    act(() => uiStore.sessionView.clearComposerDraft());
  });

  /**
   * issue #158 审查追加（维护者：「发失败能不能把原文回填回 composer」）：三种失败 reason 和
   * bridge 抛错都把正文回填 composer，不显示失败行，条目离开待发表；失败落在用户继续打字之后时
   * 追加而非覆盖。
   */
  it('a failed send hands the text back to the composer instead of a failed row — rejected / conflict / unknown / thrown', async () => {
    const cases: { label: string; arrange: () => void }[] = [
      { label: 'rejected', arrange: () => { sendInputResult = { ok: false, reason: 'rejected', message: 'x' }; } },
      { label: 'conflict', arrange: () => { sendInputResult = { ok: false, reason: 'conflict', message: 'x' }; } },
      { label: 'unknown', arrange: () => { sendInputResult = { ok: false, reason: 'unknown', message: 'x' }; } },
      { label: 'thrown', arrange: () => { sendInputThrows = true; } },
    ];
    for (const c of cases) {
      sendInputThrows = false;
      sendInputResult = { ok: true, status: 'accepted' };
      c.arrange();
      const text = `发不出去的 ${c.label}`;
      // Type and Enter in separate acts: in one act the store goes '' → text → '' in a single
      // React batch, the editor's restore effect sees no change and never clears — a harness
      // artefact, not how real events interleave.
      await act(async () => { typeInto(editorOf(container), text); });
      await act(async () => { await press(editorOf(container), KEY.enter); });
      expect(sendText(editorOf(container))).toBe(text);
      expect(queryByTestId('send-failed', container)).toBeNull();
      expect(queryByTestId('local-pending-item', container)).toBeNull();
      expect(pendingOutbox.all()).toEqual([]);
      act(() => uiStore.sessionView.clearComposerDraft());
    }
    sendInputThrows = false;
    sendInputResult = { ok: true, status: 'accepted' };
  });

  it('a failure that lands while the user is already typing is appended after a blank line, not written over the new text', async () => {
    let resolveSend: (value: unknown) => void = () => undefined;
    sendInputGate = new Promise((resolve) => { resolveSend = resolve; });
    await act(async () => { typeInto(editorOf(container), '第一条发不出去的'); });
    await act(async () => { await press(editorOf(container), KEY.enter); });
    // In flight: the row is on screen as sending, the composer is empty.
    expect(sendText(editorOf(container))).toBe('');
    expect(pendingOutbox.all()).toMatchObject([{ text: '第一条发不出去的', state: 'sending' }]);
    await act(async () => { typeInto(editorOf(container), '正在写的新内容'); });
    await act(async () => { resolveSend({ ok: false, reason: 'rejected', message: 'x' }); });
    sendInputGate = null;
    expect(sendText(editorOf(container))).toBe('正在写的新内容\n\n第一条发不出去的');
    expect(queryByTestId('send-failed', container)).toBeNull();
    expect(pendingOutbox.all()).toEqual([]);
    act(() => uiStore.sessionView.clearComposerDraft());
  });
});
