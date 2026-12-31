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
      getWorkerRecord: async () => null,
      listEndedWorkers: async ({order}: {order: string}) => ({
        revision: 1,
        rows: (order === 'asc' ? ['w1','w2'] : ['w2','w1']).map(workerId => ({
          workerId, latestTaskId: workerId === 'w1' ? 'b' : 'c', phase: 'ended', reason: 'disposed', time: START,
        })),
      }),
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
  it('the indicator is always there — with no workers it reads zero', () => {
    expect(byTestId('worker-indicator', container).textContent).toBe('0 Worker 活跃中');
    expect(queryByTestId('worker-panel-floating', container)).toBeNull();
  });

  it('opens Home without a tab and restores the list after collapsing', () => {
    uiStore.sessionView.enterSession('first');
    fire('side-toggle', 'click');
    expect(byTestId('side-home', container)).toBeDefined();
    expect(queryByTestId('workers-tab', container)).toBeNull();
    fire('home-workers', 'click');
    expect(byTestId('workers-active', container).getAttribute('aria-pressed')).toBe('true');
    fire('side-home-button', 'click');
    expect(byTestId('workers-tab', container).dataset.active).toBe('false');
    fire('worker-indicator', 'click');
    fire('worker-indicator', 'click');
    expect(queryByTestId('worker-panel-pinned', container)).toBeNull();
    expect(uiStore.sessionView.sideTabs.tabs).toHaveLength(1);
    fire('side-toggle', 'click');
    expect(byTestId('worker-side', container).dataset.open).toBe('closed');
    fire('side-toggle', 'click');
    expect(byTestId('workers-tab', container).dataset.active).toBe('true');
    act(() => {
      uiStore.sideLayout.setWidth(460);
      uiStore.sessionView.enterSession('second');
    });
    expect(uiStore.sideLayout.width).toBe(460);
    expect(byTestId('side-home', container)).toBeDefined();
    expect(queryByTestId('workers-tab', container)).toBeNull();
    fire('side-toggle', 'click');
  });

  it('shows one ended row per worker, orders it and opens the latest stage', async () => {
    const history = ['a','b','c'].map((id,i) => ({
      ...TASKS[0], id, workerSessionId: i === 2 ? 'w2' : 'w1',
      completedAt: START + i, status: 'completed', result: 'result-' + id,
    }));
    act(() => {
      wayangStore.applyState({ target: 'engine', path: 'tasks.history', data: history });
    });
    fire('worker-indicator', 'click');
    const ids = () => Array.from(container.querySelectorAll<HTMLElement>('[data-testid="history-item"]'), el => el.dataset.id);
    expect(ids()).toEqual([]);
    await act(async () => { byTestId('workers-ended', container).click(); });
    expect(ids()).toEqual(['w2','w1']);
    await act(async () => { byTestId('history-sort', container).click(); });
    expect(ids()).toEqual(['w1','w2']);
    await act(async () => { byTestId('history-item', container).click(); });
    expect(byTestId('worker-tab-w1', container).dataset.active).toBe('true');
    expect(byTestId('task-detail-result', container).textContent).toContain('result-b');
    expect(byTestId('worker-task-selector', container)).toBeDefined();
    expect(uiStore.sessionView.sideTabs.tabs).toHaveLength(2);
    act(() => { uiStore.sessionView.enterSession('third'); });
    fire('side-toggle', 'click');
  });

  it('the conversation column and the composer take their side insets from one place on the column', () => {
    // The insets live as CSS variables on the chat column (chat-page.scss); both the reading column
    // and the composer container read them, so opening the side page narrows the two together.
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
    fire('side-toggle', 'click');
    expect(column.dataset.panel).toBe('side');
    fire('side-toggle', 'click');
  });

  it('hover floats the panel over the conversation; leaving hides it again', async () => {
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

  it('clicking a card opens that worker in the side page; closing its last tab shows Home', async () => {
    setWorkers();
    fire('worker-indicator', 'mouseover');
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
    expect(byTestId('side-home', container)).toBeDefined();
    fire('side-toggle', 'click');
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
