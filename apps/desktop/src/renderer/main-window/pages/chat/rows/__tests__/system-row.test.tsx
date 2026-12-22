// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import { ESystemSubtype } from '@wayang-ai/protocol/types/conversation';
import { byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { SystemRow } from '../system-row';

/**
 * 居中的系统气泡：一律单行，最宽占列表的 60%，超出显示省略号。被截断的纯文字悬停浮出全文
 * （tooltip）；压缩标记悬停浮出带样式的摘要面板（内部滚动）。
 */

const item = (patch: Partial<DisplayItem>): DisplayItem => ({ id: 'x', timestamp: 0, read: true, role: 'system', content: '', ...patch });

describe('SystemRow (centred pill)', () => {
  let root: Root;
  let container: HTMLElement;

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
    vi.useRealTimers();
  });

  const render = (it: DisplayItem, variant: 'pill' | 'result' = 'pill'): void => {
    act(() => {
      root.render(<SystemRow item={it} variant={variant} />);
    });
  };
  const pill = (): HTMLElement => container.querySelector('.rounded-full.bg-muted') as HTMLElement;

  it('is one line: the text never wraps and the pill is capped at 60% of the list width', () => {
    render(item({ subtype: ESystemSubtype.Interrupted, content: 'Response interrupted by user.' }));
    const text = pill();
    expect(text.className).toContain('truncate');
    expect(text.className).not.toContain('whitespace-pre-wrap');
    expect(text.textContent).toBe('Response interrupted by user.');
    // The cap sits on the wrapper just outside the pill, which may still shrink with the list.
    const wrap = text.parentElement as HTMLElement;
    expect(wrap.className).toContain('max-w-[60%]');
    expect(wrap.className).toContain('min-w-0');
  });

  it('a multi-line error collapses onto that one line', () => {
    render(item({ subtype: ESystemSubtype.Error, content: 'LLM request failed\nafter 3 attempts', isError: true }));
    expect(pill().className).toContain('text-destructive');
    expect(pill().textContent).toBe('LLM request failed\nafter 3 attempts');
    expect(pill().className).toContain('truncate');
  });

  it('a text that fits gets no tooltip and takes no tab stop', () => {
    render(item({ subtype: ESystemSubtype.Interrupted, content: 'Response interrupted by user.' }));
    expect(byTestId('system-pill', container).tabIndex).toBe(-1);
    byTestId('system-pill', container).dispatchEvent(new Event('pointerover', { bubbles: true }));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('a text that is cut off shows the whole of it on hover, above the pill, and hides again on leave', () => {
    // happy-dom has no layout: report the text as wider than its box.
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => 900 });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 300 });
    try {
      vi.useFakeTimers();
      const long = `LLM request failed after 3 attempts: ${'context overflow '.repeat(30)}`.trim();
      render(item({ subtype: ESystemSubtype.Error, content: long, isError: true }));
      const trigger = byTestId('system-pill', container);
      expect(trigger.tabIndex).toBe(0);
      expect(pill().scrollWidth).toBeGreaterThan(pill().clientWidth);
      expect(document.querySelector('[role="tooltip"]')).toBeNull();

      act(() => {
        trigger.dispatchEvent(new Event('pointerover', { bubbles: true }));
      });
      act(() => {
        vi.advanceTimersByTime(200);
      });
      const tip = document.querySelector<HTMLElement>('[role="tooltip"]');
      expect(tip).not.toBeNull();
      // The tooltip is not clipped by the scrolling list: it hangs off body, placed after measuring.
      expect(container.contains(tip)).toBe(false);
      expect(tip?.dataset.placed).toBe('true');
      expect(tip?.textContent).toBe(long);
      // Line breaks of the original are kept inside the tooltip; the pill itself shows one line.
      expect(tip?.querySelector('.whitespace-pre-wrap')?.textContent).toBe(long);

      act(() => {
        trigger.dispatchEvent(new Event('pointerout', { bubbles: true }));
      });
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
    } finally {
      delete (HTMLElement.prototype as unknown as { scrollWidth?: number }).scrollWidth;
      delete (HTMLElement.prototype as unknown as { clientWidth?: number }).clientWidth;
    }
  });

  it('a compaction marker is a short label; the model-facing note and the summary stay out of the list', () => {
    render(
      item({
        subtype: ESystemSubtype.Compact,
        content: '[Context compacted] The entries above are the retained recent history.',
        compactMeta: { summarizedTokenCount: 41358, summaryEntryUuid: 'u-sum' },
        compactSummary: '# Summary\n\n- did A',
      }),
    );
    const marker = byTestId('compact-marker', container);
    expect(marker.textContent).toBe('已压缩上下文 · 40.4k tokens');
    expect(container.textContent).not.toContain('[Context compacted]');
    expect(container.textContent).not.toContain('did A');
    const markerPill = marker.querySelector('.rounded-full') as HTMLElement;
    expect(markerPill.className).toContain('truncate');
    // Style is the plain system row's (maintainer 12-22: compaction's three states share the system
    // single-row base style + an icon, compaction-queue-mid-turn §8.4): an icon leads the title,
    // and the pill keeps the plain system grey — no tinted/foreground emphasis.
    expect(markerPill.querySelector('svg')).not.toBeNull();
    expect(markerPill.className).toContain('bg-muted');
    expect(markerPill.className).not.toContain('bg-primary/10');
    expect(markerPill.className).not.toContain('font-medium');
  });

  it('hovering the marker opens the summary in a panel of its own that scrolls inside', () => {
    vi.useFakeTimers();
    render(
      item({
        subtype: ESystemSubtype.Compact,
        content: '[Context compacted] The entries above are the retained recent history.',
        compactMeta: { summarizedTokenCount: 41358, summaryEntryUuid: 'u-sum' },
        compactSummary: '# Summary\n\n- did A\n- saw B',
      }),
    );
    expect(queryByTestId('compact-summary')).toBeNull();
    act(() => {
      byTestId('compact-marker', container).dispatchEvent(new Event('pointerover', { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    const panel = byTestId('compact-summary');
    expect(container.contains(panel)).toBe(false);
    expect(panel.textContent).toContain('已压缩上下文');
    expect(panel.textContent).toContain('40.4k');
    expect(panel.textContent).toContain('did A');
    expect(panel.textContent).toContain('saw B');
    // A preview, not the whole summary: 384px wide, the height cap targets the
    // scrolling viewport (set from its wrapper) — the panel body scrolls, the
    // header stays.
    expect(panel.className).toContain('w-96');
    const viewport = panel.querySelector('[data-slot="scroll-area-viewport"]') as HTMLElement;
    expect(viewport.parentElement?.className).toContain('[&>[data-slot=scroll-area-viewport]]:max-h-56');
    expect(viewport.textContent).toContain('did A');
    expect(panel.querySelector('[data-slot="scroll-area-viewport"]')).not.toBe(panel.firstElementChild);
  });

  it('a marker whose summary is not loaded is a plain label with nothing to open', () => {
    render(item({ subtype: ESystemSubtype.Compact, content: '[Context compacted] …', compactMeta: {} }));
    const marker = byTestId('compact-marker', container);
    expect(marker.textContent).toBe('已压缩上下文');
    expect(marker.hasAttribute('data-state')).toBe(false);
  });

  it('a worker closing entry keeps its block form: these rules are for the centred pill only', () => {
    render(item({ subtype: ESystemSubtype.TaskResult, content: '全部完成。\n第二行。' }), 'result');
    expect((container.querySelector('.wayang-system-row') as HTMLElement).dataset.variant).toBe('result');
    expect(pill()).toBeNull();
    expect(container.textContent).toContain('第二行。');
  });
});
