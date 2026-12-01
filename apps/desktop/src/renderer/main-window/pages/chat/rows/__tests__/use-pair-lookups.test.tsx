// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { usePairLookups } from '../use-pair-lookups';
import type { PairLookups } from '../paired-events-model';

/**
 * 成对事件索引的引用稳定性：它是每一行的 props，流式期间每来一个片段就重建一次的话，
 * 行的 memo 会全部失效、整条时间线重渲染。只有索引真正读到的内容变了才换新对象。
 */

const assistant = (id: string, sections: DisplayItem['sections'] = [{ kind: 'content', id: 'c', text: '正文' }]): DisplayItem => ({
  id,
  timestamp: 1,
  read: true,
  role: 'assistant',
  content: '',
  sections,
});

const permissionRequest = (id: string): DisplayItem => ({
  id,
  timestamp: 1,
  read: true,
  role: 'signal',
  subtype: 'permission_request',
  content: '',
  permissionMeta: { requestId: 'req-1', toolName: 'Bash', toolArgs: { command: 'ls' }, description: 'ls' },
});

const DECISION: DisplayItem = assistant('live', [
  { kind: 'tool_call', id: 'tc1', text: '{"requestId":"req-1","approved":true}', toolName: 'respond_permission' },
]);

describe('usePairLookups', () => {
  let root: Root;
  let container: HTMLElement;
  let latest: PairLookups;

  function Probe({ committed, live }: { committed: DisplayItem[]; live: DisplayItem[] }) {
    latest = usePairLookups(committed, live);
    return null;
  }
  const render = (committed: DisplayItem[], live: DisplayItem[]): void => {
    act(() => {
      root.render(<Probe committed={committed} live={live} />);
    });
  };

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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

  it('keeps the same object while the live rows change in ways the index does not read', () => {
    const committed = [permissionRequest('s1'), assistant('a1')];
    render(committed, [assistant('live')]);
    const first = latest;
    expect(first.permissions.get('req-1')).toMatchObject({ toolName: 'Bash' });
    expect(first.decisions.size).toBe(0);

    // Streaming text grows on the live row — not something the index reads.
    render(committed, [assistant('live', [{ kind: 'content', id: 'c', text: '更长的正文，还在长' }])]);
    expect(latest).toBe(first);

    // A new array with the same committed items (what a streaming tick produces upstream).
    render([...committed], [assistant('live')]);
    expect(latest).toBe(first);
  });

  it('rebuilds only when pair-relevant data changes, and holds on to the new object afterwards', () => {
    const committed = [permissionRequest('s1'), assistant('a1')];
    render(committed, [assistant('live')]);
    const first = latest;

    // The live row emits a respond_permission call.
    render(committed, [DECISION]);
    expect(latest).not.toBe(first);
    expect(latest.decisions.get('req-1')).toMatchObject({ approved: true });

    const second = latest;
    render(committed, [DECISION]);
    expect(latest).toBe(second);

    // The request reaches the committed conversation too: the content is the same, but the
    // committed input changed, so it is rebuilt — equal content, new object.
    render([permissionRequest('s1'), assistant('a1'), DECISION], []);
    expect(latest).not.toBe(second);
    expect(latest.decisions.get('req-1')).toMatchObject({ approved: true });
  });
});
