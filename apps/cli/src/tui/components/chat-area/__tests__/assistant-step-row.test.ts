import { describe, it, expect } from 'vitest';
import type { DisplayItem } from '@/tui/types/display-item';
import { AssistantStepRow } from '@/tui/components/chat-area/assistant-step-row';
import { renderToString, h } from './render-to-string';

/**
 * Interrupted assistant steps (the user pressed ESC mid-stream). Whatever had
 * reached the terminal stays on the record and is marked as cut off — text
 * and thinking alike. A thinking-only step must not vanish just because it
 * never got to its text.
 */
describe('AssistantStepRow — interrupted steps', () => {
  const step = (sections: DisplayItem['sections'], content = ''): DisplayItem => ({
    id: `a-${Math.random().toString(36).slice(2)}`,
    timestamp: 0,
    read: true,
    role: 'assistant',
    content,
    sections,
    interrupted: true,
  });

  it('a step cut off while it was still thinking shows the thinking and the mark', () => {
    const out = renderToString(h(AssistantStepRow, { item: step([{ kind: 'reasoning', id: 'reasoning', text: 'weighing the options' }]) }));
    expect(out).toContain('thinking:');
    expect(out).toContain('weighing the options');
    expect(out).toContain('interrupted');
  });

  it('a step cut off mid-text shows the text it managed and the mark', () => {
    const out = renderToString(
      h(AssistantStepRow, { item: step([{ kind: 'content', id: 'content', text: 'partial answer so fa' }], 'partial answer so fa') }),
    );
    expect(out).toContain('partial answer so fa');
    expect(out).toContain('interrupted');
  });
});
