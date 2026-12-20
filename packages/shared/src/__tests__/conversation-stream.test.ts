import { describe, it, expect } from 'vitest';
import { EEntryType, type ConversationEntry, type ListPage } from '@wayang-ai/protocol';
import {
  EMPTY_CONVERSATION_STREAM,
  applyConversationEvent,
  hasEarlier,
  isListPage,
  prependConversationPage,
  type ConversationStream,
} from '../conversation-stream';

const entry = (uuid: string, content = uuid): ConversationEntry => ({
  type: EEntryType.User,
  uuid,
  parentUuid: null,
  sessionId: 's',
  timestamp: '2026-01-01T00:00:00.000Z',
  message: { role: 'user', content },
});

const page = (entries: ConversationEntry[], overrides: Partial<ListPage> = {}): ListPage => ({
  entries,
  pending: null,
  before: entries.length > 0 ? `before:${entries[0].uuid}` : null,
  after: null,
  found: true,
  ...overrides,
});

const uuids = (stream: ConversationStream) => stream.entries.map((e) => e.uuid);

describe('conversation stream (client side)', () => {
  it('tells a page from a delta', () => {
    expect(isListPage(page([]))).toBe(true);
    expect(isListPage({ appended: [entry('u1')] })).toBe(false);
    expect(isListPage({ pending: entry('s1') })).toBe(false);
    expect(isListPage(null)).toBe(false);
  });

  it('starts empty: nothing loaded, nothing pending, nothing earlier to fetch', () => {
    expect(EMPTY_CONVERSATION_STREAM).toEqual({ entries: [], pending: null, before: null, closed: false });
    expect(hasEarlier(EMPTY_CONVERSATION_STREAM)).toBe(false);
  });

  describe('the three delta rules', () => {
    it('appended goes to the end, oldest first', () => {
      const stream = applyConversationEvent(EMPTY_CONVERSATION_STREAM, { appended: [entry('u1'), entry('u2')] });
      const next = applyConversationEvent(stream, { appended: [entry('u3')] });
      expect(uuids(next)).toEqual(['u1', 'u2', 'u3']);
    });

    it('appended never duplicates an entry that is already loaded (a replayed or repeated event)', () => {
      const stream = applyConversationEvent(EMPTY_CONVERSATION_STREAM, { appended: [entry('u1'), entry('u2')] });
      const replayed = applyConversationEvent(stream, { appended: [entry('u1'), entry('u2')] });
      const partly = applyConversationEvent(replayed, { appended: [entry('u2'), entry('u3')] });
      expect(uuids(replayed)).toEqual(['u1', 'u2']);
      expect(replayed).toBe(stream); // nothing changed: the same state object
      expect(uuids(partly)).toEqual(['u1', 'u2', 'u3']);
    });

    it('pending shows the entry being generated and clears it when it is gone', () => {
      const shown = applyConversationEvent(EMPTY_CONVERSATION_STREAM, { pending: entry('s1', 'hel') });
      expect(shown.pending).toEqual(entry('s1', 'hel'));
      const grown = applyConversationEvent(shown, { pending: entry('s1', 'hello') });
      expect(grown.pending).toEqual(entry('s1', 'hello'));
      const cleared = applyConversationEvent(grown, { pending: null });
      expect(cleared.pending).toBeNull();
      expect(uuids(cleared)).toEqual([]);
    });

    it('committed turns the pending entry into a committed one in place — the row does not disappear', () => {
      const base = applyConversationEvent(EMPTY_CONVERSATION_STREAM, { appended: [entry('u1')] });
      const streaming = applyConversationEvent(base, { pending: entry('s1', 'hel') });
      const done = applyConversationEvent(streaming, { committed: entry('s1', 'hello') });

      expect(uuids(done)).toEqual(['u1', 's1']);
      expect(done.pending).toBeNull();
      // The committed row sits exactly where the pending row was: after u1, nothing in between.
      expect(done.entries.at(-1)).toEqual(entry('s1', 'hello'));
    });

    it('committed for an entry the page never saw as pending simply lands at the end', () => {
      const done = applyConversationEvent(EMPTY_CONVERSATION_STREAM, { committed: entry('a1') });
      expect(uuids(done)).toEqual(['a1']);
      expect(done.pending).toBeNull();
    });

    it('replaces an older copy of the same entry on commit instead of adding a second one', () => {
      const base = applyConversationEvent(EMPTY_CONVERSATION_STREAM, { appended: [entry('s1', 'partial')] });
      const done = applyConversationEvent(base, { committed: entry('s1', 'complete') });
      expect(uuids(done)).toEqual(['s1']);
      expect(done.entries[0]).toEqual(entry('s1', 'complete'));
    });
  });

  describe('pages', () => {
    it('an opening page replaces what was loaded and carries the cursor for earlier entries', () => {
      const stream = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u1'), entry('u2')]));
      expect(uuids(stream)).toEqual(['u1', 'u2']);
      expect(stream.before).toBe('before:u1');
      expect(hasEarlier(stream)).toBe(true);
      expect(stream.closed).toBe(false);
    });

    it('an empty opening page means an empty conversation with nothing earlier', () => {
      const stream = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([]));
      expect(uuids(stream)).toEqual([]);
      expect(hasEarlier(stream)).toBe(false);
    });

    it('a page that already reaches entry 1 has no earlier entries to fetch', () => {
      const stream = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u1')], { before: null }));
      expect(hasEarlier(stream)).toBe(false);
    });

    it('the closing page ends the stream: no more events, pending cleared', () => {
      const live = applyConversationEvent(EMPTY_CONVERSATION_STREAM, { pending: entry('s1') });
      const closed = applyConversationEvent(live, page([entry('u1')], { closed: true }));
      expect(closed.closed).toBe(true);
      expect(closed.pending).toBeNull();
    });

    it('a closed stream still loads earlier: the closing page is a tail page, and the conversation outlives the worker', () => {
      const live = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u3'), entry('u4')]));
      const closed = applyConversationEvent(live, page([entry('u3'), entry('u4')], { closed: true }));

      expect(hasEarlier(closed)).toBe(true);
      const earlier = prependConversationPage(closed, page([entry('u1'), entry('u2')], { before: null, after: 'before:u3' }));
      expect(uuids(earlier)).toEqual(['u1', 'u2', 'u3', 'u4']);
      expect(earlier.closed).toBe(true);
      expect(hasEarlier(earlier)).toBe(false);
    });

    it('a closing page that already reaches entry 1 has nothing earlier', () => {
      const closed = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u1')], { closed: true, before: null }));
      expect(hasEarlier(closed)).toBe(false);
    });

    it('an older page replayed over a newer tail keeps the newer entries, in order', () => {
      // Seeded with the newest tail, then the (older) subscribe handshake page replays.
      const seed = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u1'), entry('u2'), entry('u3')]));
      const stale = applyConversationEvent(seed, page([entry('u0'), entry('u1')], { before: 'before:u0' }));
      expect(uuids(stale)).toEqual(['u0', 'u1', 'u2', 'u3']);
      expect(stale.before).toBe('before:u0');
    });

    it('entries loaded by scrolling up survive a newer opening page', () => {
      const tail = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u4'), entry('u5')], { before: 'before:u4' }));
      const scrolled = prependConversationPage(tail, page([entry('u2'), entry('u3')], { before: 'before:u2' }));
      // The page is replayed: it does not know about u2/u3, which are older than its first entry.
      const replayed = applyConversationEvent(scrolled, page([entry('u4'), entry('u5')], { before: 'before:u4' }));
      expect(uuids(replayed)).toEqual(['u2', 'u3', 'u4', 'u5']);
    });

    it('an empty page over loaded records means another list: everything loaded is dropped', () => {
      // Records are never removed from a list, so an empty tail page over a
      // non-empty state can only mean the conversation was switched underneath.
      const switched = applyConversationEvent(
        applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u1')], { before: 'before:u1' })),
        page([], { before: null }),
      );
      expect(uuids(switched)).toEqual([]);
      expect(switched.before).toBeNull();
      expect(hasEarlier(switched)).toBe(false);
    });

    it('a non-empty page that shares nothing with the loaded records is taken as the truth, with the loaded ones kept in front', () => {
      const loaded = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u1'), entry('u2')], { before: 'before:u1' }));
      const moved = applyConversationEvent(loaded, page([entry('u3'), entry('u4')], { before: 'before:u3' }));
      expect(uuids(moved)).toEqual(['u1', 'u2', 'u3', 'u4']);
      expect(moved.before).toBe('before:u3');
    });

    it('prepend puts the earlier page in front and moves the cursor back', () => {
      const tail = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u4'), entry('u5')], { before: 'before:u4' }));
      const scrolled = prependConversationPage(tail, page([entry('u2'), entry('u3')], { before: 'before:u2' }));
      expect(uuids(scrolled)).toEqual(['u2', 'u3', 'u4', 'u5']);
      expect(scrolled.before).toBe('before:u2');
      // Reaching entry 1: the cursor is null, nothing earlier is left.
      const top = prependConversationPage(scrolled, page([entry('u1')], { before: null }));
      expect(uuids(top)).toEqual(['u1', 'u2', 'u3', 'u4', 'u5']);
      expect(hasEarlier(top)).toBe(false);
    });

    it('prepend skips entries that are already loaded', () => {
      const tail = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u3'), entry('u4')], { before: 'before:u3' }));
      const scrolled = prependConversationPage(tail, page([entry('u2'), entry('u3')], { before: 'before:u2' }));
      expect(uuids(scrolled)).toEqual(['u2', 'u3', 'u4']);
    });

    it('a page carries the pending entry too', () => {
      const stream = applyConversationEvent(EMPTY_CONVERSATION_STREAM, page([entry('u1')], { pending: entry('s1') }));
      expect(stream.pending).toEqual(entry('s1'));
    });
  });
});
