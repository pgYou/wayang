/**
 * The shared progress rule (progress-fallback.ts): the 200-character ceiling
 * and error text, and the idle tracker every channel embeds — 3-minute
 * window, latest-reply-only, watermark, reset semantics (fake timers).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  MAX_PROGRESS_CHARS,
  PROGRESS_FALLBACK_MS,
  ProgressFallbackTracker,
  buildProgressEmptyError,
  buildProgressTooLongError,
  clipProgressText,
  isProgressTooLong,
  progressLength,
  validateProgressMessage,
} from '../progress-fallback';

describe('progress limits', () => {
  it('pins the shared rule: 200 characters (JS .length), 3 minutes', () => {
    expect(MAX_PROGRESS_CHARS).toBe(200);
    expect(PROGRESS_FALLBACK_MS).toBe(180_000);
  });

  it('counts UTF-16 code units (JS .length): an astral char counts as 2', () => {
    expect(progressLength('ab')).toBe(2);
    expect(progressLength('进度')).toBe(2);
    // Astral plane (U+1D11E): one code point, two UTF-16 units — counted as 2.
    expect(progressLength('𝄞')).toBe(2);
    expect(progressLength('a𝄞')).toBe(3);
  });

  it('rejects exactly over the limit, accepts exactly at it', () => {
    expect(isProgressTooLong('x'.repeat(MAX_PROGRESS_CHARS))).toBe(false);
    expect(isProgressTooLong('x'.repeat(MAX_PROGRESS_CHARS + 1))).toBe(true);
    expect(isProgressTooLong('字'.repeat(MAX_PROGRESS_CHARS + 1))).toBe(true);
    // 100 astral chars = 200 UTF-16 units: at the limit; 101 is over.
    expect(isProgressTooLong('𝄞'.repeat(MAX_PROGRESS_CHARS / 2))).toBe(false);
    expect(isProgressTooLong('𝄞'.repeat(MAX_PROGRESS_CHARS / 2 + 1))).toBe(true);
  });

  it('the too-long error names the real length and the limit, and points at done/fail', () => {
    const error = buildProgressTooLongError('字'.repeat(MAX_PROGRESS_CHARS + 1));
    expect(error).toContain('201');
    expect(error).toContain(`${MAX_PROGRESS_CHARS}-character limit`);
    expect(error).toContain('详细内容请在结束时使用 done/fail 工具上报');
    expect(error).toContain('nothing was reported');
    // The length in the error is the JS .length too (101 astral chars = 202).
    expect(buildProgressTooLongError('𝄞'.repeat(101))).toContain('202');
  });

  it('validateProgressMessage: empty / non-string → the shared empty error, too long → the shared too-long error, else null', () => {
    expect(validateProgressMessage('')).toBe(buildProgressEmptyError());
    expect(validateProgressMessage(undefined)).toBe(buildProgressEmptyError());
    expect(validateProgressMessage(null)).toBe(buildProgressEmptyError());
    expect(validateProgressMessage(42)).toBe(buildProgressEmptyError());
    // ACP semantics: whitespace is NOT trimmed — a space is a non-empty message.
    expect(validateProgressMessage(' ')).toBeNull();
    const long = '𝄞'.repeat(MAX_PROGRESS_CHARS / 2 + 1);
    expect(validateProgressMessage(long)).toBe(buildProgressTooLongError(long));
    expect(validateProgressMessage('𝄞'.repeat(MAX_PROGRESS_CHARS / 2))).toBeNull();
    expect(validateProgressMessage('half way')).toBeNull();
    expect(buildProgressEmptyError()).toContain('non-empty');
    expect(buildProgressEmptyError()).toContain('nothing was reported');
  });

  it('clipProgressText keeps the first 200 UTF-16 code units (fallback text)', () => {
    const clipped = clipProgressText('𝄞'.repeat(500));
    expect(clipped).toBe('𝄞'.repeat(MAX_PROGRESS_CHARS / 2));
    expect(clipped.length).toBe(MAX_PROGRESS_CHARS);
    // Cutting at exactly 200 units may split a surrogate pair — that is the
    // JS `.length` contract (no code-point expansion).
    const odd = 'a' + '𝄞'.repeat(300);
    expect(clipProgressText(odd)).toBe(odd.slice(0, MAX_PROGRESS_CHARS));
    expect(clipProgressText(odd).length).toBe(MAX_PROGRESS_CHARS);
    expect(clipProgressText('short')).toBe('short');
    expect(clipProgressText('字'.repeat(MAX_PROGRESS_CHARS + 1))).toBe('字'.repeat(MAX_PROGRESS_CHARS));
  });
});

describe('ProgressFallbackTracker (idle fallback)', () => {
  let allowed: boolean;
  let emitted: string[];
  let tracker: ProgressFallbackTracker<number>;

  /** Reply sequence positions, as the puppet / claude-code channels use them. */
  let seq: number;
  const seal = (text: string) => tracker.noteReplySealed(text, ++seq);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    allowed = true;
    emitted = [];
    seq = 0;
    tracker = new ProgressFallbackTracker<number>({
      canFire: () => allowed,
      emit: (message) => { emitted.push(message); },
      isAfter: (a, b) => a > b,
    });
  });

  afterEach(() => {
    tracker.stop();
    vi.useRealTimers();
  });

  it('fires exactly once after 3 minutes with the latest complete reply, verbatim, never repeating it', () => {
    tracker.start();
    seal('the latest complete reply');
    vi.advanceTimersByTime(PROGRESS_FALLBACK_MS - 1);
    expect(emitted).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual(['the latest complete reply']);
    // Consumed → never repeated; the window keeps re-arming instead of spinning.
    vi.advanceTimersByTime(30 * 60_000);
    expect(emitted).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('a later complete reply replaces the earlier one — the report is the latest reply, never a join', () => {
    tracker.start();
    seal('first entry');
    seal('second entry');
    vi.advanceTimersByTime(PROGRESS_FALLBACK_MS);
    expect(emitted).toEqual(['second entry']);
  });

  it('a real update_progress covers the reply produced before it: not re-announced', () => {
    tracker.start();
    seal('covered by update_progress');
    tracker.report('explicit progress');
    expect(emitted).toEqual(['explicit progress']);
    vi.advanceTimersByTime(10 * PROGRESS_FALLBACK_MS);
    expect(emitted).toEqual(['explicit progress']);
  });

  it('an entry produced AFTER a real report is announced when the window expires', () => {
    tracker.start();
    seal('old reply');
    tracker.report('explicit progress');
    seal('fresh reply');
    vi.advanceTimersByTime(PROGRESS_FALLBACK_MS);
    expect(emitted).toEqual(['explicit progress', 'fresh reply']);
  });

  it('a real update_progress one window-minus-1s in resets the idle window', () => {
    tracker.start();
    seal('reply');
    const step = PROGRESS_FALLBACK_MS - 1_000;
    vi.advanceTimersByTime(step);
    tracker.report('explicit progress');
    seal('second reply');
    // The ORIGINAL window would have expired here — the explicit report moved it.
    vi.advanceTimersByTime(step);
    expect(emitted).toEqual(['explicit progress']);
    vi.advanceTimersByTime(999);
    expect(emitted).toEqual(['explicit progress']);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual(['explicit progress', 'second reply']);
  });

  it('a fallback report restarts the window: a later reply waits a full window again', () => {
    tracker.start();
    seal('entry one');
    vi.advanceTimersByTime(PROGRESS_FALLBACK_MS);
    expect(emitted).toEqual(['entry one']);
    seal('entry two');
    vi.advanceTimersByTime(PROGRESS_FALLBACK_MS - 1);
    expect(emitted).toEqual(['entry one']);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual(['entry one', 'entry two']);
  });

  it('a new prompt and a turn end both reset the timer without emitting', () => {
    tracker.start();
    seal('reply');
    const step = PROGRESS_FALLBACK_MS - 1_000;
    vi.advanceTimersByTime(step);
    tracker.noteNewMessage(); // re-arms one window-minus-1s in
    seal('next');
    vi.advanceTimersByTime(step);
    expect(emitted).toHaveLength(0);
    tracker.noteTurnEnd(); // re-arms again
    vi.advanceTimersByTime(step);
    expect(emitted).toHaveLength(0);
    vi.advanceTimersByTime(1_000);
    expect(emitted).toEqual(['next']);
  });

  it('no complete reply → nothing is reported and the window re-arms', () => {
    tracker.start();
    vi.advanceTimersByTime(30 * 60_000);
    expect(emitted).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('long reply is clipped to the first MAX_PROGRESS_CHARS UTF-16 code units (never a summary)', () => {
    tracker.start();
    const long = '字'.repeat(MAX_PROGRESS_CHARS + 500);
    seal(long);
    vi.advanceTimersByTime(PROGRESS_FALLBACK_MS);
    expect(emitted).toEqual(['字'.repeat(MAX_PROGRESS_CHARS)]);
    expect(emitted[0].length).toBe(MAX_PROGRESS_CHARS);
  });

  it('never fires when the run guards are closed (terminal state / cancel / abort / run over)', () => {
    tracker.start();
    seal('reply');
    allowed = false;
    vi.advanceTimersByTime(30 * 60_000);
    expect(emitted).toHaveLength(0);
  });

  it('stop() (run finally / abort / loop exit) cancels the pending fire', () => {
    tracker.start();
    seal('reply');
    tracker.stop();
    vi.advanceTimersByTime(30 * 60_000);
    expect(emitted).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('flush() reports the latest unreported reply immediately, once (ACP degraded turn end)', () => {
    tracker.start();
    seal('you are done');
    expect(tracker.flush()).toBe(true);
    expect(emitted).toEqual(['you are done']);
    // Consumed → a second flush is a no-op, the window restarts.
    expect(tracker.flush()).toBe(false);
    expect(emitted).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('flush() respects the watermark: text already covered by update_progress is not repeated', () => {
    tracker.start();
    seal('stale text');
    tracker.noteProgress(seq);
    expect(tracker.flush()).toBe(false);
    expect(emitted).toHaveLength(0);
  });

  it('idleMs override (tests / config) shortens the window; a non-positive value restores the default', () => {
    const local = new ProgressFallbackTracker<number>({
      canFire: () => true,
      emit: (message) => { emitted.push(message); },
      isAfter: (a, b) => a > b,
      idleMs: 1_000,
    });
    local.start();
    local.noteReplySealed('quick', 1);
    vi.advanceTimersByTime(999);
    expect(emitted).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual(['quick']);
    local.setIdleMs(0);
    local.noteReplySealed('slow', 2);
    vi.advanceTimersByTime(1_000);
    expect(emitted).toEqual(['quick']);
    vi.advanceTimersByTime(PROGRESS_FALLBACK_MS - 1_000);
    expect(emitted).toEqual(['quick', 'slow']);
    local.stop();
  });
});
