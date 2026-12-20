/**
 * Issue #133 — TitleRepairTracker: register, query-and-delete, capacity cap.
 */

import { describe, expect, it } from 'vitest';
import { TitleRepairTracker } from '@/services/agents/controller-agent/tool-call-repair';

describe('TitleRepairTracker', () => {
  it('registers and reports a marker exactly once (query-and-delete)', () => {
    const tracker = new TitleRepairTracker();
    tracker.register('call-1', 'llm');
    expect(tracker.isTitleAutoCompleted('call-1')).toBe(true);
    expect(tracker.isTitleAutoCompleted('call-1')).toBe(false);
    expect(tracker.isTitleAutoCompleted('call-2')).toBe(false);
  });

  it('re-registering the same id keeps it consumable once more', () => {
    const tracker = new TitleRepairTracker();
    tracker.register('call-1', 'heuristic');
    expect(tracker.isTitleAutoCompleted('call-1')).toBe(true);
    tracker.register('call-1', 'llm');
    expect(tracker.isTitleAutoCompleted('call-1')).toBe(true);
    expect(tracker.isTitleAutoCompleted('call-1')).toBe(false);
  });

  it('drops the oldest entry past the 1000-entry capacity guard', () => {
    const tracker = new TitleRepairTracker();
    for (let i = 0; i <= 1000; i++) tracker.register(`call-${i}`, 'llm');
    // call-1000 was the 1001st distinct id → the oldest (call-0) was evicted.
    expect(tracker.isTitleAutoCompleted('call-0')).toBe(false);
    expect(tracker.isTitleAutoCompleted('call-1')).toBe(true);
    expect(tracker.isTitleAutoCompleted('call-1000')).toBe(true);
  });
});
