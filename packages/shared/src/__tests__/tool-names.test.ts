import { describe, it, expect } from 'vitest';
import { SKIP_REPLY_TOOL_NAME } from '../tool-names';

describe('SKIP_REPLY_TOOL_NAME', () => {
  // Persisted conversation entries record the tool name as a plain string —
  // changing the value would make historical sessions unreadable.
  it("is pinned to 'skip_reply' (on-disk format)", () => {
    expect(SKIP_REPLY_TOOL_NAME).toBe('skip_reply');
  });
});
