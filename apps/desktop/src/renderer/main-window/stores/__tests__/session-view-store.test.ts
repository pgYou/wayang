import { describe, expect, it } from 'vitest';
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
