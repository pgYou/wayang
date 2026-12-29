// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { autorun } from 'mobx';
import { SessionViewStore } from '../session-view-store';

/**
 * session-view 是「当前正在看的会话」的视图状态：单槽，身份变化时整组重置。
 * 身份规则在这里钉死——`undefined` 不算身份、相同 id 幂等——`App.tsx` 的订阅只管把
 * `connection.sessionId` 原样交进来。
 * 草稿分两份：发送文本，和能原样恢复（含引用块）的编辑器状态（issue 128 2.8）。
 */

const draft = (store: SessionViewStore): { text: string; state: string | null } => ({
  text: store.composerText,
  state: store.composerState,
});

describe('SessionViewStore — composer draft', () => {
  it('starts empty; setting and clearing write both parts together', () => {
    const store = new SessionViewStore();
    expect(draft(store)).toEqual({ text: '', state: null });
    store.setComposerDraft({ text: '把日志库清理一下', state: '{"root":1}' });
    expect(draft(store)).toEqual({ text: '把日志库清理一下', state: '{"root":1}' });
    store.clearComposerDraft();
    expect(draft(store)).toEqual({ text: '', state: null });
  });

  it('the draft is observable: a reaction sees every change of either part', () => {
    const store = new SessionViewStore();
    const seen: string[] = [];
    const dispose = autorun(() => {
      seen.push(`${store.composerText}|${store.composerState}`);
    });
    store.setComposerDraft({ text: 'a', state: '{"r":1}' });
    store.setComposerDraft({ text: 'ab', state: null });
    store.clearComposerDraft();
    dispose();
    expect(seen).toEqual(['|null', 'a|{"r":1}', 'ab|null', '|null']);
  });

  it('reset() brings the whole group back to its initial values', () => {
    const store = new SessionViewStore();
    store.enterSession('s-1');
    store.setComposerDraft({ text: 'typed', state: '{"r":1}' });
    store.reset();
    expect(draft(store)).toEqual({ text: '', state: null });
  });
});

/**
 * issue #158 审查追加（维护者简化设计）：草稿落盘到 localStorage——打字防抖 200ms + 退出 flush，
 * 提交清空 / 回填 / 重置直接写；启动恢复；发送失败回填（空则置入，非空空行追加）；
 * 首次进入会话不重置（启动恢复的草稿归开场会话）。
 */
describe('SessionViewStore — draft persistence and failure backfill (issue #158)', () => {
  const KEY = 'wayang.composerDraft.v1';
  const saved = (): unknown => (localStorage.getItem(KEY) === null ? null : JSON.parse(localStorage.getItem(KEY)!));

  beforeEach(() => localStorage.clear());

  it('typing is debounced; submit, backfill and reset write at once', () => {
    vi.useFakeTimers();
    const store = new SessionViewStore();
    store.setComposerDraft({ text: 'a', state: '{"r":1}' });
    store.setComposerDraft({ text: 'ab', state: '{"r":2}' });
    expect(saved()).toBeNull();
    vi.advanceTimersByTime(200);
    expect(saved()).toEqual({ text: 'ab', state: '{"r":2}' });
    // A submit right after a keystroke: on disk now, not 200ms later.
    store.setComposerDraft({ text: 'abc', state: null });
    store.clearComposerDraft();
    expect(saved()).toBeNull();
    // A backfill after a keystroke: same (the typed text is kept, the failure appended after a blank line).
    store.setComposerDraft({ text: 'x', state: null });
    store.appendComposerText('发失败的那条');
    expect(saved()).toEqual({ text: 'x\n\n发失败的那条', state: null });
    vi.useRealTimers();
  });

  it('a pending debounced write is flushed synchronously when the page goes away', () => {
    vi.useFakeTimers();
    const store = new SessionViewStore();
    store.setComposerDraft({ text: '退出前刚打的', state: null });
    expect(saved()).toBeNull();
    window.dispatchEvent(new Event('pagehide'));
    expect(saved()).toEqual({ text: '退出前刚打的', state: null });
    // Nothing pending: beforeunload is a no-op, no error.
    window.dispatchEvent(new Event('beforeunload'));
    vi.useRealTimers();
  });

  it('backfill: empty draft takes the text, a non-empty one gets it appended after a blank line; editor state is rebuilt as plain text', () => {
    const store = new SessionViewStore();
    store.appendComposerText('第一条失败的');
    expect(draft(store)).toEqual({ text: '第一条失败的', state: null });
    store.setComposerDraft({ text: '正在写的', state: '{"r":1}' });
    store.appendComposerText('第二条失败的');
    expect(draft(store)).toEqual({ text: '正在写的\n\n第二条失败的', state: null });
    // Restart restore feeds several entries in createdAt order: blank-line separated.
    const fresh = new SessionViewStore();
    for (const text of ['一', '二', '三']) fresh.appendComposerText(text);
    expect(fresh.composerText).toBe('一\n\n二\n\n三');
  });

  it('restore: the saved draft comes back on a new store; missing, empty or broken saves read as empty', () => {
    localStorage.setItem(KEY, JSON.stringify({ text: '上次没发的', state: '{"r":1}' }));
    const store = new SessionViewStore();
    store.restoreComposerDraft();
    expect(draft(store)).toEqual({ text: '上次没发的', state: '{"r":1}' });
    // Idempotent (StrictMode double call).
    store.restoreComposerDraft();
    expect(draft(store)).toEqual({ text: '上次没发的', state: '{"r":1}' });

    localStorage.removeItem(KEY);
    const missing = new SessionViewStore();
    missing.restoreComposerDraft();
    expect(draft(missing)).toEqual({ text: '', state: null });
    for (const bad of ['{not json', JSON.stringify({ text: '', state: null }), JSON.stringify({ text: 7 })]) {
      localStorage.setItem(KEY, bad);
      const broken = new SessionViewStore();
      broken.restoreComposerDraft();
      expect(draft(broken)).toEqual({ text: '', state: null });
    }
  });

  it('entering the first session keeps a restored draft; a later switch resets it', () => {
    localStorage.setItem(KEY, JSON.stringify({ text: '启动恢复的', state: null }));
    const store = new SessionViewStore();
    store.restoreComposerDraft();
    store.enterSession('s-1');
    expect(store.composerText).toBe('启动恢复的');
    // Same identity again / switching (undefined): nothing changes.
    store.enterSession('s-1');
    store.enterSession(undefined);
    expect(store.composerText).toBe('启动恢复的');
    store.enterSession('s-2');
    expect(draft(store)).toEqual({ text: '', state: null });
    expect(saved()).toBeNull();
  });
});
