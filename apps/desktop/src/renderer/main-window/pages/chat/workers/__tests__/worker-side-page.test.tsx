// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ActiveWorkerInfo, ConversationEntry, ListPage, TaskDetail } from '@wayang-ai/protocol';
import { EEntryType, type AssistantEntry, type UserEntry } from '@wayang-ai/protocol/types/conversation';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { WorkerSidePage } from '../worker-side-page';
import type { WorkerPanelController } from '../use-worker-panel';
import { wayangStore } from '@/renderer/shared/lib/store';

const { subscribeWorkerConversation, unsubscribeWorkerConversation, readList, cancelTask, getAppInfo } = vi.hoisted(() => ({
  subscribeWorkerConversation: vi.fn(),
  unsubscribeWorkerConversation: vi.fn(),
  readList: vi.fn(),
  cancelTask: vi.fn(),
  getAppInfo: vi.fn(),
}));

vi.mock('@/renderer/shared/lib/wayang-api', () => ({
  wayang: { getWorkerRecord: async () => null, subscribeWorkerConversation, unsubscribeWorkerConversation, readList, cancelTask, getAppInfo },
}));

/**
 * worker 侧边页：tab 条 → 任务详情卡（默认收起）→ 会话列表 → 底部状态条（运行中可取消 /
 * 结束后横幅）。tab 按 workerId 记，任务按 worker 回查（失败、取消的也要找得到）。
 */

const START = new Date(2026, 10, 30, 8, 10).getTime();

const ACTIVE: ActiveWorkerInfo[] = [
  { workerId: 'w1', taskId: 't1', startedAt: START, workerType: 'puppet', taskTitle: '重试归档慢查询日志', emoji: '🧸', status: 'running' },
];

const task = (id: string, patch: Partial<TaskDetail>): TaskDetail => ({
  id,
  title: id,
  description: '',
  priority: 'normal',
  status: 'completed',
  createdAt: START,
  ...patch,
});

const TASKS: TaskDetail[] = [
  task('t1', { title: '重试归档慢查询日志', status: 'running', startedAt: START, workerSessionId: 'w1', workerType: 'puppet' }),
  task('t2', { title: '迁移订单库', workerSessionId: 'w2', workerType: 'claude-code', startedAt: START, completedAt: START + 60_000, result: '行数一致' }),
  task('t3', { title: '归档慢查询日志', status: 'failed', workerSessionId: 'w3', workerType: 'puppet', startedAt: START, completedAt: START + 1000, error: 'EACCES' }),
  task('t4', { title: '清理索引', status: 'cancelled', workerSessionId: 'w4', workerType: 'puppet', startedAt: START, completedAt: START + 1000 }),
];

const userEntry: ConversationEntry = {
  type: EEntryType.User,
  uuid: 'u1',
  parentUuid: null,
  sessionId: 's',
  timestamp: '2026-11-30T08:10:00.000Z',
  message: { role: 'user', content: '迁移订单库的任务说明' },
} as UserEntry;

const stepEntry: ConversationEntry = {
  type: EEntryType.Assistant,
  uuid: 'a1',
  parentUuid: null,
  sessionId: 's',
  timestamp: '2026-11-30T08:10:05.000Z',
  message: { role: 'assistant', content: '先看源库大小。' },
} as AssistantEntry;

/** A conversation page as the server sends it (issue 124). */
const page = (entries: ConversationEntry[], found = true): ListPage => ({ entries, pending: null, before: null, after: null, found });
const subscribed = (entries: ConversationEntry[], found = true) => ({ key: 'unused', page: page(entries, found) });

function workerTabs(ids: string[], active: string): WorkerPanelController['side'] {
  return { tabs: ids.map(workerId => ({ kind: 'worker', workerId })), activeTab: 'worker:' + active };
}

function makeController(overrides: Partial<WorkerPanelController> = {}): WorkerPanelController {
  return {
    mode: 'hidden',
    floatingMounted: false,
    floatingClosing: false,
    side: workerTabs(['w1', 'w2', 'w9'], 'w1'),
    sideOpen: true,
    sideMounted: true,
    sideWidth: 400,
    resizing: false,
    indicatorProps: { onMouseEnter: vi.fn(), onMouseLeave: vi.fn(), onClick: vi.fn() },
    floatingProps: { onMouseEnter: vi.fn(), onMouseLeave: vi.fn() },
    toggleSide: vi.fn(),
    openPage: vi.fn(),
    openWorker: vi.fn(),
    selectTab: vi.fn(),
    closeTab: vi.fn(),
    setSideWidth: vi.fn(),
    setResizing: vi.fn(),
    ...overrides,
  } as WorkerPanelController;
}

describe('WorkerSidePage', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    subscribeWorkerConversation.mockReset().mockResolvedValue(subscribed([userEntry, stepEntry]));
    unsubscribeWorkerConversation.mockReset().mockResolvedValue(undefined);
    readList.mockReset().mockResolvedValue(page([]));
    wayangStore.resetSlices();
    wayangStore.applyStatus({phase:'ready',sessionId:'s'});
    cancelTask.mockReset().mockResolvedValue(undefined);
    // 工作区锚点（issue #129 / 130）：任务详情卡的 defaultWorkspace 与会话区的根都来自它。
    getAppInfo.mockReset().mockResolvedValue({
      version: '1.0.0',
      workspace: { controllerWorkspace: '/home/me', defaultWorkerWorkspace: '/home/me/.agents/wayang-workspace', home: '/home/me' },
    });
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

  const render = (controller = makeController(), tasks: TaskDetail[] = TASKS): void => {
    act(() => {
      root.render(<WorkerSidePage panel={controller} workers={ACTIVE} tasks={tasks} />);
    });
  };
  const rootRender = (side: WorkerPanelController['side'], tasks: TaskDetail[] = TASKS): void => {
    render(makeController({ side }), tasks);
  };
  const flush = async (): Promise<void> => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  const click = (el: Element): void => {
    act(() => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
  };

  it('one tab per worker, in order; a temporarily missing worker stays open; the active one is marked', async () => {
    render();
    // The conversation read resolves a tick later: let it land inside act like the other cases.
    await flush();
    const tabs = Array.from(container.querySelectorAll<HTMLElement>('.wayang-worker-tab'));
    expect(tabs.map((t) => t.dataset.testid)).toEqual(['worker-tab-w1', 'worker-tab-w2', 'worker-tab-w9']);
    expect(byTestId('worker-tab-w1', container).dataset.active).toBe('true');
    expect(byTestId('worker-tab-w2', container).dataset.active).toBe('false');
    // A finished worker keeps its title and gets an emoji back from its type.
    expect(byTestId('worker-tab-w2', container).textContent).toContain('迁移订单库');
    expect(byTestId('worker-tab-w2', container).textContent).toContain('🤖');
    // Each tab is one select button plus one close button — never a button inside a button.
    expect(byTestId('worker-tab-w1', container).querySelectorAll('button')).toHaveLength(2);
    expect(byTestId('worker-tab-w1', container).querySelector('[role="tab"]')).not.toBeNull();
  });

  it('clicking a tab selects it; its × closes it without selecting', async () => {
    const controller = makeController();
    render(controller);
    await flush();
    click(byTestId('worker-tab-w2', container).querySelector('.wayang-worker-tab__select') as Element);
    expect(controller.selectTab).toHaveBeenCalledWith('worker:w2');
    click(byTestId('worker-tab-w2', container).querySelector('.wayang-worker-tab__close') as Element);
    expect(controller.closeTab).toHaveBeenCalledWith('worker:w2');
    expect(controller.selectTab).toHaveBeenCalledTimes(1);
  });

  it('the task detail card starts collapsed and expands on click', async () => {
    render();
    await flush();
    const toggle = byTestId('task-detail-toggle', container);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // Collapse keeps the content in the DOM (height clipping), so the collapsed state is read from data-state.
    expect(byTestId('task-detail', container).dataset.state).toBe('closed');
    expect(toggle.textContent).toContain('任务详情· 运行中');
    click(toggle);
    expect(byTestId('task-detail-toggle', container).getAttribute('aria-expanded')).toBe('true');
    expect(byTestId('task-detail', container).dataset.state).toBe('open');
    expect(byTestId('task-detail-body', container).textContent).toContain('重试归档慢查询日志');
  });

  it('the detail card receives the anchors\' defaultWorkspace (issue 129): a task on the default workspace gets the 默认 badge, one elsewhere does not', async () => {
    rootRender(
      workerTabs(['w2'], 'w2'),
      [
        task('t2', {
          title: '迁移订单库',
          workerSessionId: 'w2',
          workerType: 'claude-code',
          status: 'running',
          startedAt: START,
          workspace: { path: '/home/me/.agents/wayang-workspace', slug: 'wayang-workspace' },
        }),
      ],
    );
    await flush();
    click(byTestId('task-detail-toggle', container));
    expect(byTestId('task-detail-workspace-path', container).textContent).toBe('/home/me/.agents/wayang-workspace');
    expect(byTestId('task-detail-body', container).textContent).toContain('默认');
    rootRender(
      workerTabs(['w3'], 'w3'),
      [
        task('t3', {
          title: '归档慢查询日志',
          workerSessionId: 'w3',
          workerType: 'puppet',
          status: 'running',
          startedAt: START,
          workspace: { path: '/home/me/work/ws-b', slug: 'ws-b' },
        }),
      ],
    );
    await flush();
    click(byTestId('task-detail-toggle', container));
    expect(byTestId('task-detail-workspace-path', container).textContent).toBe('/home/me/work/ws-b');
    expect(byTestId('task-detail-body', container).textContent).not.toContain('默认');
  });

  it('an over-long task detail is capped and scrolls inside its card; the conversation keeps its place', async () => {
    // A third-party worker's result can reach 20000 characters (core caps it there): the card must
    // not grow with it, or it pushes the conversation out of the side page.
    const long = 'x'.repeat(20000);
    rootRender(
      workerTabs(['w2'], 'w2'),
      [
        task('t2', {
          title: '迁移订单库',
          workerSessionId: 'w2',
          workerType: 'claude-code',
          status: 'failed',
          startedAt: START,
          completedAt: START + 60_000,
          description: long,
          result: long,
          error: 'EACCES',
        }),
      ],
    );
    await flush();
    click(byTestId('task-detail-toggle', container));
    expect(byTestId('task-detail', container).dataset.state).toBe('open');

    // The expanded body is height-capped and scrolls inside the card.
    const body = byTestId('task-detail-body', container);
    expect(body.className).toContain('max-h-[50vh]');
    expect(body.className).toContain('overflow-y-auto');
    expect(body.textContent).toContain(long.slice(0, 200));
    // Result and error go through the shared LinePre (own max-h + overflow): the long result is intact
    // inside a <pre>, the error keeps the destructive tone.
    const result = byTestId('task-detail-result', container);
    expect(result.tagName).toBe('PRE');
    expect(result.className).toContain('max-h-40');
    expect(result.textContent).toBe(long);
    const error = byTestId('task-detail-error', container);
    expect(error.tagName).toBe('PRE');
    expect(error.className).toContain('text-destructive');
    expect(error.textContent).toBe('EACCES');

    // The conversation container is still there under the expanded detail, with its minimum height —
    // the detail area shrinks (flex-shrink: 1 in worker-side-page.scss) instead of squeezing it out.
    const area = byTestId('worker-conversation-area', container);
    expect(area.className).toContain('min-h-[160px]');
    const conversation = byTestId('worker-conversation', container);
    expect(area.contains(conversation)).toBe(true);
    expect(conversation.textContent).toContain('迁移订单库的任务说明');
  });

  it('a running worker: the conversation is read for it and the status bar offers to cancel its task', async () => {
    render();
    await flush();
    expect(subscribeWorkerConversation).toHaveBeenCalledTimes(1);
    expect(subscribeWorkerConversation).toHaveBeenCalledWith({ workerId: 'w1', limit: 200 });
    expect(byTestId('worker-conversation', container).textContent).toContain('迁移订单库的任务说明');
    expect(byTestId('worker-conversation', container).textContent).toContain('先看源库大小。');
    const status = byTestId('worker-status', container);
    expect(status.textContent).toMatch(/^运行中 · 已运行 /);
    // The activity dots sit at the tail of the list while the worker runs.
    expect(queryByTestId('worker-busy-indicator', container)).not.toBeNull();
    click(byTestId('worker-cancel', container));
    expect(cancelTask).toHaveBeenCalledWith('t1');
    expect(queryByTestId('worker-finished-banner', container)).toBeNull();
  });

  it('keeps the same conversation but never offers to cancel a past stage or an idle worker', async () => {
    const old = task('old', {workerSessionId: 'w1', result: 'stage A'});
    const side = {tabs: [{kind: 'worker' as const, workerId: 'w1', taskId: 'old'}], activeTab: 'worker:w1'};
    render(makeController({side}), [old,...TASKS]);
    await flush();
    expect(byTestId('task-detail-result', container).textContent).toContain('stage A');
    expect(queryByTestId('worker-cancel', container)).toBeNull();
    render();
    await flush();
    expect(byTestId('worker-cancel', container)).toBeDefined();
    expect(subscribeWorkerConversation).toHaveBeenCalledTimes(1);
    act(() => root.render(<WorkerSidePage panel={makeController()} workers={[{...ACTIVE[0], status:'idle'}]}
      tasks={[old, {...TASKS[0], status:'completed'}]} />));
    await flush();
    expect(queryByTestId('worker-cancel', container)).toBeNull();
    expect(queryByTestId('worker-busy-indicator', container)).toBeNull();
    expect(subscribeWorkerConversation).toHaveBeenCalledTimes(1);
  });

  it('a finished worker keeps its tab and shows the banner for how it ended', async () => {
    render(makeController({ side: workerTabs(['w2', 'w3', 'w4'], 'w2') }));
    await flush();
    // A worker that is gone is followed the same way: the server reads its
    // conversation through the task; the opening page is all there is.
    expect(subscribeWorkerConversation).toHaveBeenCalledWith({ workerId: 'w2', limit: 200 });
    expect(byTestId('worker-finished-banner', container).textContent).toBe('任务完成');
    expect(byTestId('worker-finished-banner', container).dataset.tone).toBe('done');
    expect(queryByTestId('worker-status', container)).toBeNull();
    expect(queryByTestId('worker-busy-indicator', container)).toBeNull();

    for (const [workerId, tone, text] of [
      ['w3', 'failed', '任务失败'],
      ['w4', 'cancelled', '任务已取消'],
    ] as const) {
      render(makeController({ side: workerTabs(['w2', 'w3', 'w4'], workerId) }));
      await flush();
      expect(byTestId('worker-finished-banner', container).dataset.tone).toBe(tone);
      expect(byTestId('worker-finished-banner', container).textContent).toBe(text);
    }
  });

  it('says so when the server has no transcript for the worker', async () => {
    subscribeWorkerConversation.mockResolvedValue(subscribed([], false));
    render();
    await flush();
    expect(byTestId('worker-conversation-missing', container).textContent).toBe('没有这个 worker 的会话记录');
  });

  it('a failed opening read says so for this worker instead of keeping the previous worker on screen; a late page still lands', async () => {
    // Seen on a real device: the server is blocked while a worker runs a command, the read times out
    // after 15s. Until then the page held worker 1's rows under worker 2's tab.
    subscribeWorkerConversation.mockImplementation(({ workerId }: { workerId: string }) =>
      workerId === 'w2'
        ? Promise.reject(new Error('IPC invoke wayang:subscribeWorkerConversation timed out after 15000ms'))
        : Promise.resolve(subscribed([userEntry, stepEntry])),
    );
    render();
    await flush();
    expect(byTestId('worker-conversation', container).textContent).toContain('先看源库大小。');

    rootRender(workerTabs(['w1', 'w2'], 'w2'));
    await flush();
    expect(byTestId('worker-conversation-error', container).textContent).toContain('timed out after 15000ms');
    expect(byTestId('worker-conversation', container).textContent).not.toContain('先看源库大小。');

    // The subscription itself is alive: its opening page arrives as a push and the rows show.
    const w2Step = { ...stepEntry, uuid: 'a-w2', message: { role: 'assistant', content: 'w2 的第一步。' } } as AssistantEntry;
    act(() => {
      wayangStore.applyState({ target: 'worker:w2', path: 'conversation', data: page([userEntry, w2Step]) });
    });
    expect(queryByTestId('worker-conversation-error', container)).toBeNull();
    expect(byTestId('worker-conversation', container).textContent).toContain('w2 的第一步。');
  });

  it('a failure belongs to the worker it happened on: the next worker starts clean', async () => {
    subscribeWorkerConversation.mockImplementation(({ workerId }: { workerId: string }) =>
      workerId === 'w1' ? Promise.reject(new Error('server gone')) : Promise.resolve(subscribed([userEntry, stepEntry])),
    );
    render();
    await flush();
    expect(byTestId('worker-conversation-error', container).textContent).toContain('server gone');

    rootRender(workerTabs(['w1', 'w2'], 'w2'));
    await flush();
    expect(queryByTestId('worker-conversation-error', container)).toBeNull();
    expect(byTestId('worker-conversation', container).textContent).toContain('先看源库大小。');
  });

  it('a tab whose task cannot be found still shows the conversation and says the task is missing', async () => {
    rootRender(workerTabs(['w1'], 'w1'), []);
    await flush();
    expect(byTestId('worker-task-missing', container).textContent).toBe('找不到这个 worker 对应的任务');
    expect(byTestId('worker-conversation', container).textContent).toContain('迁移订单库的任务说明');
  });

  it('while the side page is not mounted the column stays empty — no hidden tab strip left in the DOM', async () => {
    // A collapsed side page must leave nothing behind: its tab strip is a window-drag region, and
    // Electron sizes drag regions from the element's own box regardless of ancestor clipping —
    // a hidden one would sit on top of the header's buttons and swallow their clicks.
    render(makeController({ side: workerTabs(['w1'], 'w1'), sideOpen: false, sideMounted: false }));
    // The page still reads the worker's conversation while unmounted (the hook sits above the mount
    // check): that update belongs to this test too.
    await flush();
    expect(container.querySelector('.wayang-worker-side')).toBeNull();
    expect(byTestId('worker-side', container).dataset.open).toBe('closed');
  });

  it('a drag that is still running when the page unmounts releases its listeners and the body class', async () => {
    const controller = makeController();
    render(controller);
    await flush();
    act(() => {
      byTestId('worker-side-resizer', container).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 400 }));
    });
    expect(controller.setResizing).toHaveBeenLastCalledWith(true);
    expect(document.body.classList.contains('wayang-resizing')).toBe(true);

    // Unmount mid-drag: the window listeners must go (a late pointerup would touch a dead page)
    // and the resizing cursor class must not outlive the page.
    act(() => {
      root.unmount();
    });
    expect(document.body.classList.contains('wayang-resizing')).toBe(false);
    expect(controller.setResizing).toHaveBeenLastCalledWith(false);
    root = createRoot(container);
  });

  it('lays out top to bottom: tabs, detail, conversation, then the status bar', async () => {
    render();
    await flush();
    const side = container.querySelector('.wayang-worker-side') as HTMLElement;
    const order = Array.from(side.children).map((el) => el.getAttribute('data-testid') ?? el.className.split(' ')[0]);
    expect(order.slice(0, 4)).toEqual(['wayang-worker-side__tabs', 'task-detail', 'worker-conversation-area', 'worker-status']);
  });

  /**
   * 切换 worker（切 tab）时跟随回到默认：WorkerConversation 不随切换重挂载，上一个 worker 里往上翻锁住的
   * 状态不能带进下一个——否则新 worker 的会话到了不自动滚底、回底按钮一直亮着。身份是 workerId；
   * 新 worker 的第一页读回来之前列表还显示旧 worker 的条目（use-worker-conversation 保留旧条目到新页到达），
   * 复位只动意图、不动列表，新条目到达时按默认跟随压到底、按钮收起。
   * happy-dom 没有布局：滚动几何（1000 高的列表装在 400 高的框里）手工立起来。
   */
  it('switching to another worker while locked restores following: its conversation pins to the bottom and the back-to-bottom button goes away', async () => {
    const w2Step = { ...stepEntry, uuid: 'a-w2', message: { role: 'assistant', content: 'w2 的第一步。' } } as AssistantEntry;
    subscribeWorkerConversation.mockImplementation(({ workerId }: { workerId: string }) =>
      Promise.resolve(subscribed(workerId === 'w2' ? [userEntry, stepEntry, w2Step] : [userEntry, stepEntry])),
    );
    render();
    await flush();
    const scroller = byTestId('worker-conversation', container);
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
    // Locked on w1's conversation, 200px up from its bottom; the back-to-bottom button shows.
    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      scroller.scrollTop = 200;
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(scroller.scrollTop).toBe(200);
    expect(byTestId('worker-conversation-bottom', container)).toBeDefined();

    // Select w2: its page has not landed yet, w1's entries stay on screen where the reader left them.
    render(makeController({ side: workerTabs(['w1', 'w2'], 'w2') }));
    expect(scroller.scrollTop).toBe(200);
    expect(byTestId('worker-conversation-bottom', container)).toBeDefined();

    // w2's page lands: following is back to default — pinned to the bottom, button gone.
    geometry.scrollHeight += 300;
    await flush();
    expect(scroller.textContent).toContain('w2 的第一步');
    expect(scroller.scrollTop).toBe(bottom());
    expect(queryByTestId('worker-conversation-bottom', container)).toBeNull();
  });

  it('no polling: the conversation is read once on open, then only pushed deltas update it', async () => {
    render();
    await flush();
    expect(subscribeWorkerConversation).toHaveBeenCalledTimes(1);
    expect(readList).not.toHaveBeenCalled();

    // A step the worker finishes arrives as a delta on the subscription — no read.
    const step2 = { ...stepEntry, uuid: 'a2', message: { role: 'assistant', content: '第二步。' } } as AssistantEntry;
    act(() => {
      wayangStore.applyState({ target: 'worker:w1', path: 'conversation', data: { appended: [step2] } });
    });
    expect(byTestId('worker-conversation', container).textContent).toContain('第二步。');
    expect(subscribeWorkerConversation).toHaveBeenCalledTimes(1);
    expect(readList).not.toHaveBeenCalled();
  });

  it('the entry being generated shows as the pending row and turns into a committed one in place', async () => {
    render();
    await flush();
    const partial = { ...stepEntry, uuid: 's-live', message: { role: 'assistant', content: '先看' } } as AssistantEntry;
    act(() => {
      wayangStore.applyState({ target: 'worker:w1', path: 'conversation', data: { pending: partial } });
    });
    expect(byTestId('worker-conversation', container).textContent).toContain('先看');

    const done = { ...partial, message: { role: 'assistant', content: '先看源库大小。' } } as AssistantEntry;
    act(() => {
      wayangStore.applyState({ target: 'worker:w1', path: 'conversation', data: { committed: done } });
    });
    const text = byTestId('worker-conversation', container).textContent ?? '';
    // The committed row is there (besides the first step's identical text), and
    // the partial never stays behind as a second copy of the same step.
    expect(text).toContain('先看源库大小。');
    expect(text.split('先看源库大小。')).toHaveLength(3);
    expect(text.split('先看')).toHaveLength(3);
  });

  it('when the worker ends the server sends one closing page and the stream stops', async () => {
    render();
    await flush();
    const final = { ...stepEntry, uuid: 'a-final', message: { role: 'assistant', content: '收尾。' } } as AssistantEntry;
    act(() => {
      wayangStore.applyState({
        target: 'worker:w1',
        path: 'conversation',
        data: { ...page([userEntry, stepEntry, final], true), closed: true },
      });
    });
    const text = byTestId('worker-conversation', container).textContent ?? '';
    expect(text).toContain('收尾。');
    expect(text.split('先看源库大小。')).toHaveLength(2);
  });

  it('re-subscribes after a same-session reconnect and ignores the old opening page', async () => {
    let resolveOld!: (result: ReturnType<typeof subscribed>) => void;
    subscribeWorkerConversation
      .mockImplementationOnce(() => new Promise<ReturnType<typeof subscribed>>((resolve) => { resolveOld = resolve; }))
      .mockResolvedValueOnce(subscribed([stepEntry]));
    wayangStore.applyStatus({ phase: 'ready', sessionId: 's', connectionEpoch: 10 });
    render();
    await flush();
    expect(subscribeWorkerConversation).toHaveBeenNthCalledWith(1, { workerId: 'w1', connectionEpoch: 10, limit: 200 });

    await act(async () => {
      wayangStore.applyStatus({ phase: 'ready', sessionId: 's', connectionEpoch: 11 });
    });
    expect(unsubscribeWorkerConversation).toHaveBeenCalledWith('w1', 10);
    expect(subscribeWorkerConversation).toHaveBeenNthCalledWith(2, { workerId: 'w1', connectionEpoch: 11, limit: 200 });

    await act(async () => {
      resolveOld(subscribed([userEntry]));
    });
    const text = byTestId('worker-conversation', container).textContent;
    expect(text).toContain('先看源库大小。');
    expect(text).not.toContain('迁移订单库的任务说明');
  });

  it('closing the side page ends the subscription', async () => {
    render();
    await flush();
    await act(async () => {
      root.unmount();
      root = createRoot(container);
    });
    expect(unsubscribeWorkerConversation).toHaveBeenCalledWith('w1');
  });
});
