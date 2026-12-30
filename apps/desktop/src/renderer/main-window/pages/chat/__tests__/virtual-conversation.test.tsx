// @vitest-environment happy-dom
import { act, useRef, type RefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allByTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { VirtualConversation } from '../parts/virtual-conversation';
import { conversationWindow, countVirtualizableEntries, indexConversationEntries, NavigationProvider, type TimelineNavigation } from '../timeline-navigation';
import { buildSignalGroups, type ConversationDisplayEntry } from '../signal-groups';
import { TimelineHeights, sessionHeights } from '../timeline-heights';
import { StopFollowingProvider } from '../use-stop-following';
import { createUiStore, StoreProvider } from '@/renderer/main-window/stores/ui-store';
import { useRowExpansion } from '../use-row-expansion';
import { usePrependAnchor } from '../use-prepend-anchor';

const user = (id: number): DisplayItem => ({ id: String(id), timestamp: 0, content: 'hello', read: true, role: 'user' });
const rows = (length: number, start = 0) => buildSignalGroups(Array.from({ length }, (_, i) => user(i + start)));

describe('virtual history addresses and measurements', () => {
  it('keeps the entire running turn, even its already committed displayEntries, in normal flow', () => {
    const displayEntries = buildSignalGroups([user(1), user(2), { ...user(3), role: 'signal' },
      { ...user(4), role: 'assistant', sections: [{ kind: 'content', text: 'answer', id: 'a' }] }]);
    expect(countVirtualizableEntries(displayEntries, true)).toBe(1);
    expect(countVirtualizableEntries(displayEntries, false)).toBe(displayEntries.length);
    expect(countVirtualizableEntries(displayEntries.slice(2), true)).toBe(0);
  });

  it('addresses grouped requests by pair key, not entry UUID, and skips later duplicates', () => {
    const question: DisplayItem = { ...user(2), role: 'signal', inquiryMeta: { inquiryId: 'q', question: 'what?' } };
    const displayEntries = buildSignalGroups([user(1), question, { ...user(3), role: 'signal',
      permissionMeta: { requestId: 'q', toolName: 'read', toolArgs: {}, description: 'read' } },
    user(4), { ...question, id: '5' }]);
    const { turns, pairs } = indexConversationEntries(displayEntries, displayEntries.length);
    expect(turns.get('4')).toBe(2);
    expect(pairs.get('inquiry:q')).toBe(1);
    expect(pairs.get('permission:q')).toBe(1);
    expect(pairs.has('2')).toBe(false);
  });

  it('projects a long execution group as one header and exposes individual pair targets when opened', () => {
    const members: DisplayItem[] = Array.from({ length: 1000 }, (_, i) => ({
      ...user(i), role: 'signal', inquiryMeta: { inquiryId: String(i), question: '?' },
    }));
    const entries = buildSignalGroups([...members, user(1000)]);
    const closed = conversationWindow(entries, 1, new Set(), 24);
    expect(closed.virtualEntryCount).toBe(1);
    expect(closed.displayEntries).toHaveLength(2);
    expect(closed.collapsedPairs.get('inquiry:999')).toBe('0');

    const open = conversationWindow(entries, 1, new Set(['0']), 24);
    expect(open.virtualEntryCount).toBe(1001);
    expect(open.displayEntries[0]).toMatchObject({ kind: 'group', headerOnly: true });
    expect(open.displayEntries[1000]).toMatchObject({ kind: 'row', groupId: '0', item: members[999] });
    expect(open.displayEntries[1001]).toBe(entries[1]);
    expect(indexConversationEntries(open.displayEntries, open.virtualEntryCount).pairs.get('inquiry:999')).toBe(1000);
  });

  it('uses measured sizes, class medians then seeds, and drops stale width measurements', () => {
    const heights = new TimelineHeights();
    const displayEntries = rows(4);
    heights.resize(600);
    expect(heights.estimate(displayEntries[0])).toBe(96);
    [40, 90, 800].forEach((size, i) => heights.record(displayEntries[i], size));
    expect(heights.estimate(displayEntries[2])).toBe(800);
    expect(heights.estimate(displayEntries[3])).toBe(90);
    expect(heights.resize(600)).toBe(false);
    expect(heights.resize(500)).toBe(true);
    expect(heights.estimate(displayEntries[2])).toBe(90);
  });

  it('bounds retained sizes and isolates session buckets', () => {
    const heights = sessionHeights('a');
    const displayEntries = rows(4001);
    for (const displayEntry of displayEntries) heights.record(displayEntry, displayEntry.index === 0 ? 10 : 40);
    expect(heights.estimate(displayEntries[0])).toBe(40);
    expect(sessionHeights('a')).toBe(heights);
    for (const key of ['b', 'c', 'd', 'e']) expect(sessionHeights(key).estimate(displayEntries[1])).toBe(96);
    expect(sessionHeights('a')).not.toBe(heights);
  });
});

function Card({ id }: { id: string }) {
  const [open, setOpen] = useRowExpansion(id);
  return <div data-testid="conversation-entry-card" data-id={id} data-open={open} onClick={() => setOpen(!open)}>{id}</div>;
}

describe('windowed history with the real virtualizer', () => {
  let el: HTMLDivElement;
  let root: Root;
  let store: ReturnType<typeof createUiStore>;
  let navigation: RefObject<TimelineNavigation | null>;
  let load: () => void;
  let beforePrepend: () => void;
  const stop = vi.fn();

  function View({ displayEntries }: { displayEntries: ConversationDisplayEntry[] }) {
    const scroll = useRef(el);
    const pinned = useRef(false);
    const first = displayEntries[0];
    load = usePrependAnchor(scroll, first.kind === 'row' ? first.item.id : first.id, (capture) => { beforePrepend = capture; });
    return (
      <StopFollowingProvider value={stop}>
        <NavigationProvider value={navigation}>
          <StoreProvider store={store}>
            <VirtualConversation
              displayEntries={displayEntries}
              count={displayEntries.length}
              scroller={el}
              pinned={pinned}
              renderEntry={(displayEntry) => displayEntry.kind === 'row'
                ? <Card id={displayEntry.item.id} />
                : <div data-testid="conversation-group-header" />}
            />
          </StoreProvider>
        </NavigationProvider>
      </StopFollowingProvider>
    );
  }

  const move = (top: number): void => {
    act(() => {
      el.scrollTop = top;
      el.dispatchEvent(new Event('scroll'));
    });
  };

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    store = createUiStore();
    store.sessionView.enterSession('first');
    navigation = { current: null };
    stop.mockClear();
    el = document.createElement('div');
    document.body.appendChild(el);
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      clientWidth: { value: 720 },
      scrollHeight: { get: () => parseFloat(queryByTestId('virtual-conversation', el)?.style.height ?? '0') || 0 },
    });
    root = createRoot(el);
    act(() => root.render(<View displayEntries={rows(2000)} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  });

  it('sizes all 2000 rows plus gaps but mounts only the window and overscan', () => {
    expect(el.scrollHeight).toBe(2000 * 96 + 1999 * 12);
    expect(allByTestId('conversation-entry-card', el).length).toBeLessThan(30);
    move(108000);
    expect(allByTestId('conversation-entry-card', el).some((card) => card.dataset.id === '1000')).toBe(true);
    expect(allByTestId('conversation-entry-card', el).some((card) => card.dataset.id === '0')).toBe(false);
    expect(allByTestId('conversation-entry-card', el).length).toBeLessThan(30);
  });

  it('uses layout offsets so sticky group headers follow the scroll container', () => {
    move(108000);
    const card = allByTestId('conversation-entry-card', el).find((node) => node.dataset.id === '1000');
    expect(card?.parentElement?.style.top).toBe('108000px');
    expect(card?.parentElement?.style.transform).toBe('');
  });

  it('keeps a stationary header with the full sticky range while its members are virtualized', () => {
    const members: DisplayItem[] = Array.from({ length: 1000 }, (_, i) => ({ ...user(i), id: 'signal-' + i, role: 'signal' }));
    const entries = buildSignalGroups(members);
    const renderGroup = (open: boolean) => {
      const { displayEntries } = conversationWindow(entries, 1, new Set(open ? ['signal-0'] : []), 24);
      act(() => root.render(<View displayEntries={displayEntries} />));
    };
    renderGroup(true);
    const header = queryByTestId('conversation-group-header', el)?.parentElement;
    move(20000);
    expect(queryByTestId('conversation-group-header', el)?.parentElement).toBe(header);
    expect(header?.style.translate).toBeFalsy();
    expect(header?.style.getPropertyValue('--signal-group-extent')).toBe(`${members.length * (40 + 12)}px`);
    expect(allByTestId('conversation-entry-card', el).length).toBeLessThan(40);
    move(0);
    renderGroup(false);
    expect(header?.style.getPropertyValue('--signal-group-extent')).toBe('0px');
    expect(allByTestId('conversation-entry-card', el)).toHaveLength(0);
  });

  it('restores expanded cards after unmount and remount', () => {
    const card = () => allByTestId('conversation-entry-card', el).find((node) => node.dataset.id === '0');
    act(() => card()!.click());
    move(60000);
    expect(card()).toBeUndefined();
    move(0);
    expect(card()?.dataset.open).toBe('true');
    expect(store.sessionView.isRowExpanded('0')).toBe(true);
    act(() => {
      store.sessionView.enterSession(undefined);
      store.sessionView.enterSession('first');
    });
    expect(card()?.dataset.open).toBe('true');
    act(() => store.sessionView.enterSession('second'));
    expect(card()?.dataset.open).toBe('false');
    expect(store.sessionView.isRowExpanded('0')).toBe(false);
  });

  it('publishes the increased sizer height before the parent restores the prepend anchor', () => {
    load();
    move(1000);
    beforePrepend();
    act(() => root.render(<View displayEntries={rows(2200, -200)} />));
    expect(el.scrollTop).toBe(1000 + 200 * 108);
  });

  it('locks only for a known jump and resolves unmounted turn offsets', () => {
    expect(navigation.current?.jump('pair', 'missing')).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(navigation.current?.turnStart('1000')).toBe(108000);
    act(() => { expect(navigation.current?.jump('turn', '1000')).toBe(true); });
    expect(stop).toHaveBeenCalledOnce();
    expect(el.scrollTop).toBe(108000 - 48);
  });
});
