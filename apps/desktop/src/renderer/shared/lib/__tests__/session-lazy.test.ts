import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 新会话懒加载 pin：确认动作只重置本地视图；首条输入才实际创建 server 会话；
 * 创建失败回滚 pending 标记（下次输入重试）且不上送半途消息。
 */

vi.mock('../wayang-api', () => ({
  wayang: {
    newSession: vi.fn(),
    sendInput: vi.fn(),
  },
}));

vi.mock('../store', () => ({
  wayangStore: { resetSlices: vi.fn(), rehydrate: vi.fn() },
}));

import { wayang } from '../wayang-api';
import { wayangStore } from '../store';
import { pendingOutbox } from '../pending-outbox';
import { beginNewSession, cancelLazyNewSession, isLazyNewPending, submitInput } from '../session-lazy';

beforeEach(() => {
  vi.clearAllMocks();
  pendingOutbox.clear();
  // 模块级 pending 标记是跨用例共享的单例状态，逐用例显式归零。
  cancelLazyNewSession();
});

describe('session-lazy (新会话懒加载)', () => {
  it('beginNewSession resets the local view and arms the pending flag', () => {
    expect(isLazyNewPending()).toBe(false);
    beginNewSession();
    expect(wayangStore.resetSlices).toHaveBeenCalledTimes(1);
    expect(isLazyNewPending()).toBe(true);
    // server 不被触碰。
    expect(wayang.newSession).not.toHaveBeenCalled();
  });

  it('submitInput without pending sends directly', async () => {
    await submitInput('hello');
    expect(wayang.sendInput).toHaveBeenCalledWith('hello', undefined);
    expect(wayang.newSession).not.toHaveBeenCalled();
  });

  it('submitInput forwards the message UUID and returns the structured result (issue #158)', async () => {
    const uuid = '3f2b8c1e-9d4a-4f6b-8a2c-1e3d5b7a9c0f';
    vi.mocked(wayang.sendInput).mockResolvedValueOnce({ ok: true, status: 'committed' });
    await expect(submitInput('hello', uuid)).resolves.toEqual({ ok: true, status: 'committed' });
    expect(wayang.sendInput).toHaveBeenLastCalledWith('hello', uuid);
  });

  it('first input after beginNewSession creates the session, rehydrates, then sends', async () => {
    vi.mocked(wayang.newSession).mockResolvedValue({ sessionId: 'fresh' });
    beginNewSession();

    await submitInput('hello');

    const order = [
      vi.mocked(wayangStore.resetSlices).mock.invocationCallOrder[0],
      vi.mocked(wayang.newSession).mock.invocationCallOrder[0],
      vi.mocked(wayangStore.rehydrate).mock.invocationCallOrder[0],
      vi.mocked(wayang.sendInput).mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(wayang.sendInput).toHaveBeenCalledWith('hello', undefined);
    expect(isLazyNewPending()).toBe(false);
  });

  it('a failed creation re-arms pending and never sends the message', async () => {
    vi.mocked(wayang.newSession).mockRejectedValue(new Error('switch failed'));
    beginNewSession();

    await expect(submitInput('hello')).rejects.toThrow('switch failed');
    expect(wayang.sendInput).not.toHaveBeenCalled();
    expect(isLazyNewPending()).toBe(true);
  });

  it('the lazy view owns the outbox identity until the session exists, then binds to its id (issue #158)', async () => {
    vi.mocked(wayang.newSession).mockResolvedValue({ sessionId: 'fresh' });
    beginNewSession();
    // status.sessionId still reports the old server session while the view is local.
    const local = pendingOutbox.scopeFor('stale');
    expect(local).toMatch(/^local:/);
    pendingOutbox.add({ uuid: 'u-1', text: 'hello', queued: false, scope: local });

    // Still local when rehydrate runs; bound right after, so ChatArea's filter key
    // flips in the same task as the new session identity.
    vi.mocked(wayangStore.rehydrate).mockImplementationOnce(async () => {
      expect(pendingOutbox.scopeFor('fresh')).toBe(local);
    });
    await submitInput('hello', 'u-1');
    expect(pendingOutbox.scopeFor('fresh')).toBe('session:fresh');
    expect(pendingOutbox.forScope(local)).toHaveLength(0);
    expect(pendingOutbox.forScope('session:fresh')).toMatchObject([{ uuid: 'u-1' }]);
  });

  it('a failed creation keeps the local view: the unsent row stays visible in it', async () => {
    vi.mocked(wayang.newSession).mockRejectedValue(new Error('switch failed'));
    beginNewSession();
    const local = pendingOutbox.scopeFor('stale');
    pendingOutbox.add({ uuid: 'u-1', text: 'hello', queued: false, scope: local });
    await expect(submitInput('hello', 'u-1')).rejects.toThrow('switch failed');
    expect(pendingOutbox.scopeFor('stale')).toBe(local);
    expect(pendingOutbox.forScope(local)).toHaveLength(1);
  });

  it('cancelling the lazy state abandons its view and drops the rows that had no session to land in', () => {
    beginNewSession();
    const local = pendingOutbox.scopeFor('stale');
    pendingOutbox.add({ uuid: 'u-1', text: 'hello', queued: false, scope: local });
    cancelLazyNewSession();
    expect(pendingOutbox.scopeFor('stale')).toBe('session:stale');
    expect(pendingOutbox.all()).toHaveLength(0);
  });
});
