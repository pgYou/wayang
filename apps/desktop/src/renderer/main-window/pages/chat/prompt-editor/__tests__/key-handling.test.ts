import { describe, expect, it } from 'vitest';
import { decideEnter, decideEscape } from '../key-handling';

/** Enter / Esc 的去向（issue 128 2.9）。 */
describe('decideEnter', () => {
  const base = { panelOpen: false, shiftKey: false, isComposing: false, canSubmit: true, busy: false, submitWhileLoading: true };

  it('selects while the panel is open — even when everything else says submit', () => {
    expect(decideEnter({ ...base, panelOpen: true })).toBe('select');
    expect(decideEnter({ ...base, panelOpen: true, shiftKey: true, canSubmit: false })).toBe('select');
  });

  it('Shift+Enter is a newline', () => {
    expect(decideEnter({ ...base, shiftKey: true })).toBe('newline');
  });

  it('does nothing while composing, with nothing to send, or while busy without queueing', () => {
    expect(decideEnter({ ...base, isComposing: true })).toBe('ignore');
    expect(decideEnter({ ...base, canSubmit: false })).toBe('ignore');
    expect(decideEnter({ ...base, busy: true, submitWhileLoading: false })).toBe('ignore');
  });

  it('submits when idle, and while busy only with submitWhileLoading', () => {
    expect(decideEnter(base)).toBe('submit');
    expect(decideEnter({ ...base, busy: true, submitWhileLoading: true })).toBe('submit');
  });
});

describe('decideEscape', () => {
  it('only closes the panel while it is open — it never stops a busy controller then', () => {
    expect(decideEscape({ panelOpen: true, busy: false })).toBe('close-panel');
    expect(decideEscape({ panelOpen: true, busy: true })).toBe('close-panel');
  });

  it('stops the controller only when the panel is closed and it is busy', () => {
    expect(decideEscape({ panelOpen: false, busy: true })).toBe('cancel');
    expect(decideEscape({ panelOpen: false, busy: false })).toBe('ignore');
  });
});
