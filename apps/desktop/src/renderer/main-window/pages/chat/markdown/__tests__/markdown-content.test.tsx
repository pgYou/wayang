// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { MarkdownContent } from '../markdown-content';

/**
 * 裸链接在中文/全角标点处截断（issue #171）：`https://a.com/x（注）` 的 href 只到 `x`，
 * `（注）` 作为普通文本跟在 `<a>` 后面。只经 <MarkdownContent /> 渲染断言 DOM，不直接碰 marked。
 */

let root: Root | null = null;
let container: HTMLElement | null = null;

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const renderMarkdown = (content: string): HTMLElement => {
  act(() => root!.render(<MarkdownContent content={content} />));
  return container!;
};
const links = (el: HTMLElement): HTMLAnchorElement[] => Array.from(el.querySelectorAll('a'));

describe('MarkdownContent 裸链接边界', () => {
  it('issue 原句：全角括号及其后文字不进 href', () => {
    const el = renderMarkdown('https://iwiki.woa.com/p/4071981044（version 3 → 4）');
    const [a] = links(el);
    expect(links(el)).toHaveLength(1);
    expect(a!.getAttribute('href')).toBe('https://iwiki.woa.com/p/4071981044');
    expect(a!.textContent).toBe('https://iwiki.woa.com/p/4071981044');
    expect(a!.nextSibling?.textContent).toBe('（version 3 → 4）');
  });

  it('第一个全角标点前截断，后续文字原样保留', () => {
    const el = renderMarkdown('https://a.com/x（version 3 → 4）');
    const [a] = links(el);
    expect(a!.getAttribute('href')).toBe('https://a.com/x');
    expect(a!.nextSibling?.textContent).toBe('（version 3 → 4）');
  });

  it('不配对的全角右括号也断开', () => {
    const el = renderMarkdown('https://a.com/x）后文');
    const [a] = links(el);
    expect(a!.getAttribute('href')).toBe('https://a.com/x');
    expect(a!.nextSibling?.textContent).toBe('）后文');
  });

  it.each([
    ['见 https://a.com/x，后文', '见 ', '，后文'],
    ['https://a.com/x。', '', '。'],
    ['https://a.com/x（注释）。结束', '', '（注释）。结束'],
  ])('%s → href 截到 /x，前后文字都在', (content, before, after) => {
    const el = renderMarkdown(content);
    const [a] = links(el);
    expect(links(el)).toHaveLength(1);
    expect(a!.getAttribute('href')).toBe('https://a.com/x');
    expect(a!.previousSibling?.textContent ?? '').toBe(before);
    expect(a!.nextSibling?.textContent).toBe(after);
  });

  it('www. 开头的裸链接同样截断，href 仍补 http://', () => {
    const el = renderMarkdown('www.example.com/p（注）');
    const [a] = links(el);
    expect(a!.getAttribute('href')).toBe('http://www.example.com/p');
    expect(a!.nextSibling?.textContent).toBe('（注）');
  });

  it('协议大小写不敏感：HTTPS:// 同样截断', () => {
    const el = renderMarkdown('HTTPS://a.com/x（注）');
    const [a] = links(el);
    expect(links(el)).toHaveLength(1);
    expect(a!.getAttribute('href')).toBe('HTTPS://a.com/x');
    expect(a!.nextSibling?.textContent).toBe('（注）');
  });

  it('www. 前缀大小写敏感：WWW. 不生成链接、文本原样（对齐 marked 内建）', () => {
    const content = 'WWW.a.com/x（注）';
    const el = renderMarkdown(content);
    expect(links(el)).toHaveLength(0);
    expect(el.textContent?.trim()).toBe(content);
  });

  it.each([
    ['https://（注）'],
    ['www.（注）'],
  ])('%s → scheme 后没有主机段，不做链接、文本原样', (content) => {
    const el = renderMarkdown(content);
    expect(links(el)).toHaveLength(0);
    expect(el.textContent?.trim()).toBe(content);
  });

  it('连续两条裸链接各自成链', () => {
    const el = renderMarkdown('https://a.com/x（注）https://b.com/y（注）');
    expect(links(el).map((a) => a.getAttribute('href'))).toEqual([
      'https://a.com/x',
      'https://b.com/y',
    ]);
    // 段落末尾 x-markdown 会补一个换行，比较前去掉。
    expect(el.textContent?.trim()).toBe('https://a.com/x（注）https://b.com/y（注）');
  });

  it('URL 里的中文路径不截', () => {
    const el = renderMarkdown('https://a.com/中文页面 后文');
    const [a] = links(el);
    expect(a!.getAttribute('href')).toBe('https://a.com/中文页面');
  });

  it('半角括号配对时整体留在链接内（沿用 marked）', () => {
    const el = renderMarkdown('https://a.com/x(abc) 后文');
    const [a] = links(el);
    expect(a!.getAttribute('href')).toBe('https://a.com/x(abc)');
  });

  it.each([
    ['https://a.com/x(abc 后文', 'https://a.com/x'],
    ['https://a.com/x)', 'https://a.com/x'],
    ['https://a.com/x.', 'https://a.com/x'],
  ])('%s → 结尾半角括号/句号仍由 marked 回退', (content, href) => {
    const el = renderMarkdown(content);
    expect(links(el)).toHaveLength(1);
    expect(links(el)[0]!.getAttribute('href')).toBe(href);
  });

  // PR #192 review：截断跳过了 marked 的 `_backpedal`，截断后要对齐它的半角标点回退。
  it.each([
    ['https://a.com/x)，见下文', 'https://a.com/x', ')，见下文'],
    ['https://a.com/x.（注）', 'https://a.com/x', '.（注）'],
    ['https://a.com/x.)（注）', 'https://a.com/x', '.)（注）'],
  ])('%s → 截断后回退结尾半角标点，标点留在正文', (content, href, after) => {
    const el = renderMarkdown(content);
    expect(links(el)).toHaveLength(1);
    expect(links(el)[0]!.getAttribute('href')).toBe(href);
    expect(links(el)[0]!.nextSibling?.textContent).toBe(after);
  });

  it('截断后配对的半角括号仍留在链接内（对齐 marked _backpedal）', () => {
    const el = renderMarkdown('https://a.com/x(abc)，后文');
    const [a] = links(el);
    expect(a!.getAttribute('href')).toBe('https://a.com/x(abc)');
    expect(a!.nextSibling?.textContent).toBe('，后文');
  });

  it('没有中文/全角标点的裸链接照旧', () => {
    const el = renderMarkdown('https://a.com/x?a=1&b=2 后文');
    expect(links(el)[0]!.getAttribute('href')).toBe('https://a.com/x?a=1&b=2');
  });

  it('[文本](url) 语法链接不受影响', () => {
    const el = renderMarkdown('[文本](https://a.com/y)');
    const anchors = links(el);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute('href')).toBe('https://a.com/y');
    expect(anchors[0]!.textContent).toBe('文本');
  });

  it('链接文字里的裸 URL 不会被再切一次（不嵌套 <a>）', () => {
    const el = renderMarkdown('[https://a.com/x（注）](https://a.com/y)');
    const anchors = links(el);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.getAttribute('href')).toBe('https://a.com/y');
    expect(anchors[0]!.textContent).toBe('https://a.com/x（注）');
  });

  it('行内代码里的 URL 原样', () => {
    const el = renderMarkdown('`https://a.com/x（注）`');
    expect(links(el)).toHaveLength(0);
    expect(el.querySelector('code')?.textContent).toBe('https://a.com/x（注）');
  });

  it('链接仍在新标签页打开', () => {
    const el = renderMarkdown('https://a.com/x（注）');
    expect(links(el)[0]!.getAttribute('target')).toBe('_blank');
  });
});
