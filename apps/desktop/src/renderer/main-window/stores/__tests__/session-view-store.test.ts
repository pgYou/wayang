import { describe, expect, it } from 'vitest';
import { autorun } from 'mobx';
import { SessionViewStore } from '../session-view-store';

/**
 * session-view 是「当前正在看的会话」的视图状态：单槽，身份变化时整组重置。
 * 身份规则在这里钉死——`undefined` 不算身份、相同 id 幂等——`App.tsx` 的订阅只管把
 * `connection.sessionId` 原样交进来。
 */

describe('SessionViewStore — composer draft', () => {
  it('starts empty; setting and clearing write the draft', () => {
    const store = new SessionViewStore();
    expect(store.composerDraft).toBe('');
    store.setComposerDraft('把日志库清理一下');
    expect(store.composerDraft).toBe('把日志库清理一下');
    store.clearComposerDraft();
    expect(store.composerDraft).toBe('');
  });

  it('the draft is observable: a reaction sees every change', () => {
    const store = new SessionViewStore();
    const seen: string[] = [];
    const dispose = autorun(() => {
      seen.push(store.composerDraft);
    });
    store.setComposerDraft('a');
    store.clearComposerDraft();
    dispose();
    expect(seen).toEqual(['', 'a', '']);
  });

  it('reset() brings the whole group back to its initial values', () => {
    const store = new SessionViewStore();
    store.enterSession('s-1');
    store.setComposerDraft('typed');
    store.reset();
    expect(store.composerDraft).toBe('');
  });
});

describe('SessionViewStore — session identity', () => {
  it('entering a session resets the whole group', () => {
    const store = new SessionViewStore();
    store.setComposerDraft('stale');
    store.enterSession('s-1');
    expect(store.composerDraft).toBe('');
  });

  it('entering another session resets again — the draft does not carry across sessions', () => {
    const store = new SessionViewStore();
    store.enterSession('s-1');
    store.setComposerDraft('typed in s-1');
    store.enterSession('s-2');
    expect(store.composerDraft).toBe('');
  });

  it('the same id does not reset (reconnect / restart of the session, repeated notifications)', () => {
    const store = new SessionViewStore();
    store.enterSession('s-1');
    store.setComposerDraft('keep me');
    store.enterSession('s-1');
    expect(store.composerDraft).toBe('keep me');
  });

  it('undefined is not an identity: it neither resets nor replaces the last one', () => {
    const store = new SessionViewStore();
    store.enterSession('s-1');
    store.setComposerDraft('keep me');
    // 切换中：连接状态还没带上新的 sessionId。
    store.enterSession(undefined);
    expect(store.composerDraft).toBe('keep me');
    // 上次身份仍是 s-1：状态回来还是同一个会话，不算换会话。
    store.enterSession('s-1');
    expect(store.composerDraft).toBe('keep me');
    // 真正换到别的会话才重置。
    store.enterSession('s-2');
    expect(store.composerDraft).toBe('');
  });

  it('a store that never entered a session ignores undefined', () => {
    const store = new SessionViewStore();
    store.setComposerDraft('typed before the first status');
    store.enterSession(undefined);
    expect(store.composerDraft).toBe('typed before the first status');
  });
});
