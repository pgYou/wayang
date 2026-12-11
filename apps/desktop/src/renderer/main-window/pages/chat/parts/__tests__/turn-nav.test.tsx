// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act, type ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { byTestId } from '@/renderer/shared/lib/__tests__/anchors';
import { TurnNav } from '../turn-nav';

/**
 * 轮次导航 rail 的纵向范围、层级与滚动条。happy-dom 没有布局，这里钉住的是声明：
 * - rail 占满聊天区的高度、上下各留 48px（封顶于「容器高度 − 6rem」，垂直居中），
 *   不为悬浮的输入卡片让位；
 * - nav 的层级高于 composer 浮层（z-30 对 z-20）：rail 下段与卡片同高时不被盖住；
 * - rail 的滚动条不画（turn-nav.scss 盖掉全局的细滚动条），滚动本身照常。
 */

const partsDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const ITEMS = [1, 2, 3].map((n) => ({ id: `u-${n}`, preview: `提问 ${n}` }));

describe('TurnNav rail', () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  const render = (element: ReactNode): HTMLElement => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(element);
    });
    return container;
  };

  afterEach(() => {
    if (root) act(() => root!.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it('the rail keeps the chat-area height minus 48px top and bottom; it does not yield to the composer card', () => {
    const container = render(<TurnNav items={ITEMS} scrollContainer={null} />);
    const rail = byTestId('turn-nav-rail', container);

    expect(rail.className).toContain('top-1/2');
    expect(rail.className).toContain('-translate-y-1/2');
    expect(rail.className).toContain('max-h-[calc(100%-6rem)]');
    expect(rail.className).toContain('overflow-y-auto');
    // 让位给输入卡片的是消息流的底部留白（--chat-bottom），rail 不走这个变量。
    expect(rail.className).not.toContain('--chat-bottom');
  });

  it('the nav sits above the composer layer', () => {
    const container = render(<TurnNav items={ITEMS} scrollContainer={null} />);
    const nav = byTestId('turn-nav-rail', container).closest('nav');
    expect(nav).not.toBeNull();
    expect(nav!.className.split(' ')).toContain('z-30');

    // 对照的那一层：chat-page 里挂输入卡片（或回答面板）的浮层。
    const chatPage = readFileSync(join(partsDir, '../chat-page.tsx'), 'utf-8');
    expect(chatPage).toContain('absolute inset-x-0 bottom-0 z-20');
  });

  it('the rail draws no scrollbar', () => {
    const container = render(<TurnNav items={ITEMS} scrollContainer={null} />);
    expect(byTestId('turn-nav-rail', container).className).toContain('wayang-turn-nav-rail');

    const scss = readFileSync(join(partsDir, 'turn-nav.scss'), 'utf-8');
    expect(scss).toMatch(/\.wayang-turn-nav-rail\s*\{[^}]*scrollbar-width:\s*none;/);
  });
});
