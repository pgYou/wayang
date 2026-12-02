// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { ConversationEntry, WorkerConversationPage } from '@wayang-ai/protocol';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';
import {
  INITIAL_WORKER_CONVERSATION,
  WORKER_CONVERSATION_POLL_MS,
  WorkerConversationLoader,
  useWorkerConversation,
  type WorkerConversationState,
} from '../use-worker-conversation';

// The hook goes through wayang.readWorkerConversation; the loader takes the request as a
// parameter — both tests drive the same mock.
const { request } = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock('@/renderer/shared/lib/wayang-api', () => ({
  wayang: { readWorkerConversation: request },
}));

/**
 * worker 会话的读取：先整份读进来；worker 在跑就每秒增量问一次「从第 N 条起有什么新的」。
 * server 那头整份被换掉时按第一条的 uuid 认出来，整份重读。
 */

const uuids = (state: unknown): string[] => (state as WorkerConversationState).entries.map((e) => e.uuid);

const entry = (uuid: string): ConversationEntry => ({ type: 'user', uuid, parentUuid: null, sessionId: 's', timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: uuid } }) as ConversationEntry;

const page = (entries: ConversationEntry[], found = true, all = entries): WorkerConversationPage => ({ entries, total: all.length, head: all[0]?.uuid ?? null, found });

/** What the server answers to `offset: n`: only the entries after the first n, with the full head/total. */
const delta = (all: ConversationEntry[], offset: number): WorkerConversationPage => page(all.slice(offset), true, all);

describe('WorkerConversationLoader', () => {
  beforeEach(() => {
    request.mockReset();
  });

  it('load() reads everything from 0; refresh() asks only for what it does not have yet and appends it', async () => {
    const emitted: unknown[] = [];
    const loader = new WorkerConversationLoader(request, 'w1', 't1', (state) => emitted.push(state));
    const all = [entry('a'), entry('b'), entry('c')];
    // First read: two entries so far. By the next poll a third one landed.
    request.mockResolvedValueOnce(page(all.slice(0, 2))).mockResolvedValueOnce(delta(all, 2));

    await loader.load();
    expect(request).toHaveBeenLastCalledWith({ workerId: 'w1', offset: 0, taskId: 't1' });
    expect(uuids(emitted[0])).toEqual(['a', 'b']);
    expect(emitted[0]).toMatchObject({ loading: false, found: true, error: null });

    await loader.refresh();
    expect(request).toHaveBeenLastCalledWith({ workerId: 'w1', offset: 2, taskId: 't1' });
    expect(uuids(emitted[1])).toEqual(['a', 'b', 'c']);
    expect(emitted[1]).toMatchObject({ loading: false });
  });

  it('a poll that brings nothing back does not emit — the list is not re-rendered every second', async () => {
    const emitted: unknown[] = [];
    const loader = new WorkerConversationLoader(request, 'w1', undefined, (state) => emitted.push(state));
    request.mockResolvedValueOnce(page([entry('a')]));
    await loader.load();
    expect(emitted).toHaveLength(1);
    request.mockResolvedValueOnce(delta([entry('a')], 1));
    await loader.refresh();
    expect(emitted).toHaveLength(1);
    // A failed poll does emit (the error must show)…
    request.mockRejectedValueOnce(new Error('server not ready'));
    await loader.refresh();
    expect(emitted).toHaveLength(2);
    // …and the next clean poll emits once more to clear it, even with nothing new.
    request.mockResolvedValueOnce(delta([entry('a')], 1));
    await loader.refresh();
    expect(emitted).toHaveLength(3);
    expect(emitted[2]).toMatchObject({ error: null });
  });

  it('a changed head means the transcript was replaced underneath — reread from 0 and take the new copy whole', async () => {
    const emitted: unknown[] = [];
    const loader = new WorkerConversationLoader(request, 'w1', undefined, (state) => emitted.push(state));
    request.mockResolvedValueOnce(page([entry('a'), entry('b')]));
    await loader.load();
    // Compacted server-side: the first entry is now "x".
    request.mockResolvedValueOnce(delta([entry('x'), entry('y'), entry('z')], 2)).mockResolvedValueOnce(page([entry('x'), entry('y'), entry('z')]));
    await loader.refresh();
    expect(request).toHaveBeenNthCalledWith(2, { workerId: 'w1', offset: 2, taskId: undefined });
    expect(request).toHaveBeenNthCalledWith(3, { workerId: 'w1', offset: 0, taskId: undefined });
    expect(uuids(emitted.at(-1))).toEqual(['x', 'y', 'z']);
  });

  it('one request in flight at a time; a response that lands after dispose is dropped', async () => {
    let release: (value: WorkerConversationPage) => void = () => {};
    const emitted: unknown[] = [];
    const loader = new WorkerConversationLoader(request, 'w1', undefined, (state) => emitted.push(state));
    request.mockImplementationOnce(() => new Promise<WorkerConversationPage>((resolve) => { release = resolve; }));
    const first = loader.load();
    await loader.refresh();
    expect(request).toHaveBeenCalledTimes(1);
    release(page([entry('a')]));
    await first;
    expect(emitted).toHaveLength(1);

    request.mockImplementationOnce(() => new Promise<WorkerConversationPage>((resolve) => { release = resolve; }));
    const late = loader.load();
    loader.dispose();
    release(page([entry('b')]));
    await late;
    expect(emitted).toHaveLength(1);
  });

  it('a failed read reports the reason and keeps what was already held', async () => {
    const emitted: unknown[] = [];
    const loader = new WorkerConversationLoader(request, 'w1', undefined, (state) => emitted.push(state));
    request.mockResolvedValueOnce(page([entry('a')]));
    await loader.load();
    request.mockRejectedValueOnce(new Error('server not ready'));
    await loader.refresh();
    expect(uuids(emitted.at(-1))).toEqual(['a']);
    expect(emitted.at(-1)).toMatchObject({ loading: false, error: 'server not ready' });
  });

  it('passes on found=false instead of pretending', async () => {
    const emitted: unknown[] = [];
    const loader = new WorkerConversationLoader(request, 'w1', undefined, (state) => emitted.push(state));
    request.mockResolvedValueOnce(page([], false));
    await loader.load();
    expect(emitted[0]).toMatchObject({ entries: [], found: false, loading: false });
  });
});

describe('useWorkerConversation', () => {
  let root: Root;
  let container: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    request.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  const render = (workerId: string | null, running: boolean): void => {
    act(() => {
      root.render(<Probe workerId={workerId} running={running} />);
    });
  };
  const state = (): Record<string, unknown> => JSON.parse(byTestId('state', container).textContent ?? '{}');
  const flush = async (): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  };

  function Probe({ workerId, running }: { workerId: string | null; running: boolean }) {
    const value = useWorkerConversation(workerId, 't1', running);
    return <output data-testid="state">{JSON.stringify({ ...value, entries: value.entries.map((e) => e.uuid) })}</output>;
  }

  it('reads the whole conversation once for a worker that is not running, and does not poll', async () => {
    request.mockResolvedValue(page([entry('a')]));
    render('w1', false);
    expect(state()).toEqual({ ...INITIAL_WORKER_CONVERSATION, entries: [] });
    await flush();
    expect(state()).toMatchObject({ entries: ['a'], loading: false, found: true, error: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WORKER_CONVERSATION_POLL_MS * 5);
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('polls while the worker runs, asking for entries after the ones it has; one last read when it finishes', async () => {
    request.mockResolvedValue(page([entry('a')]));
    render('w1', true);
    await flush();
    request.mockResolvedValue(delta([entry('a'), entry('b')], 1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WORKER_CONVERSATION_POLL_MS);
    });
    expect(request).toHaveBeenLastCalledWith({ workerId: 'w1', offset: 1, taskId: 't1' });
    expect(state()).toMatchObject({ entries: ['a', 'b'] });

    render('w1', false);
    await flush();
    expect(request).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WORKER_CONVERSATION_POLL_MS * 3);
    });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('switching workers starts over from the new worker; no worker means nothing to read', async () => {
    request.mockResolvedValue(page([entry('a')]));
    render('w1', false);
    await flush();
    expect(state()).toMatchObject({ entries: ['a'] });
    request.mockResolvedValue(page([entry('z')]));
    render('w2', false);
    await flush();
    expect(request).toHaveBeenLastCalledWith({ workerId: 'w2', offset: 0, taskId: 't1' });
    expect(state()).toMatchObject({ entries: ['z'] });

    render(null, false);
    expect(state()).toEqual({ ...INITIAL_WORKER_CONVERSATION, entries: [] });
    expect(request).toHaveBeenCalledTimes(2);
  });
});
