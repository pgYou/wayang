// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { allByTestId, byTestId, queryByTestId } from '@/renderer/shared/lib/__tests__/anchors';
import type { TriggerCategory } from '../trigger';
import type { SkillSummary } from '../use-skill-catalog';
import { KEY, SKILLS, chips, mountEditor, press, resetHarness, sendText, type } from './editor-harness';

/**
 * `/` 候选面板（issue 128 2.3）：什么时候开、怎么过滤、开着时按键的去向、选中后插进去什么。
 * 键盘事件从可编辑区元素上派发，走的是 Lexical 真实的「DOM 按键 → 命令 → 优先级」那条路。
 */

describe('TriggerMenuPlugin', () => {
  let mounted: ReturnType<typeof mountEditor>;
  const onSubmit = vi.fn();
  const onCancel = vi.fn();

  beforeEach(() => {
    resetHarness();
    onSubmit.mockClear();
    onCancel.mockClear();
  });

  afterEach(() => {
    mounted?.unmount();
  });

  const mount = (props: Partial<Parameters<typeof mountEditor>[0]> = {}): ReturnType<typeof mountEditor>['editor'] => {
    mounted = mountEditor({ onSubmit, onCancel, ...props });
    return mounted.editor;
  };
  const menuText = (): string | null => queryByTestId('skill-menu', mounted.container)?.textContent ?? null;
  const optionNames = (): (string | null)[] =>
    allByTestId('skill-menu-option', mounted.container).map((option) => option.getAttribute('data-id'));
  const highlightedNames = (): (string | null)[] =>
    allByTestId('skill-menu-option', mounted.container)
      .filter((option) => option.getAttribute('aria-selected') === 'true')
      .map((option) => option.getAttribute('data-id'));
  const tabIds = (): (string | null)[] =>
    allByTestId('skill-menu-tab', mounted.container).map((tab) => tab.getAttribute('data-id'));
  const selectedTabs = (): (string | null)[] =>
    allByTestId('skill-menu-tab', mounted.container)
      .filter((tab) => tab.getAttribute('aria-selected') === 'true')
      .map((tab) => tab.getAttribute('data-id'));

  /** 两个类目：面板顶上两个 tab。候选都是 skill 的形状，只是分组不同。 */
  const TWO_CATEGORIES: readonly TriggerCategory<SkillSummary>[] = [
    { id: 'skill', label: 'Skill', items: SKILLS },
    { id: 'other', label: 'Other', items: [{ name: 'standup', description: 'Daily standup' }] },
  ];

  it('opens on "/" at the very start, listing every skill in the overlay host', () => {
    const editor = mount();
    type(editor, '/');
    expect(queryByTestId('skill-menu', mounted.container)).not.toBeNull();
    expect(byTestId('panel-host', mounted.container).contains(byTestId('skill-menu', mounted.container))).toBe(true);
    expect(optionNames()).toEqual(['release-check', 'deploy']);
    expect(highlightedNames()).toEqual(['release-check']);
  });

  it('filters by name and by description', async () => {
    const byName = mount();
    type(byName, '/de');
    expect(optionNames()).toEqual(['deploy']);
    type(byName, 'ploy');
    expect(optionNames()).toEqual(['deploy']);

    // 描述是中文：按描述也能找到。
    mounted.unmount();
    const byDescription = mount();
    type(byDescription, '/发布');
    expect(optionNames()).toEqual(['release-check']);

    // 名字命中的排在描述命中的前面：deploy 只在描述里命中，revert 排在它后面却因为名字命中靠前。
    mounted.unmount();
    const both = mount({ skills: [...SKILLS, { name: 'revert', description: 'undo a release' }] });
    type(both, '/re');
    expect(optionNames()).toEqual(['release-check', 'revert', 'deploy']);
  });

  it('opens after whitespace too, and does not open inside a path, a URL, or right after a word', async () => {
    const editor = mount();
    type(editor, 'src/index.ts');
    expect(menuText()).toBeNull();
    type(editor, ' ');
    type(editor, '/');
    expect(optionNames()).toEqual(['release-check', 'deploy']);
    // 过滤词里出现斜杠：面板关。
    type(editor, 'a/');
    expect(menuText()).toBeNull();
    await press(editor, KEY.enter);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('ArrowDown cycles the highlight with wraparound; Enter selects without submitting', async () => {
    const editor = mount();
    type(editor, '/');
    await press(editor, KEY.down);
    expect(highlightedNames()).toEqual(['deploy']);
    await press(editor, KEY.down);
    expect(highlightedNames()).toEqual(['release-check']);
    await press(editor, KEY.up);
    expect(highlightedNames()).toEqual(['deploy']);

    await press(editor, KEY.enter);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(menuText()).toBeNull();
    // 触发符被换成了引用块加一个空格，光标落在空格后面。
    expect(chips(mounted.container)).toEqual(['deploy']);
    expect(sendText(editor)).toBe('@skill deploy ');
    type(editor, '一下');
    expect(sendText(editor)).toBe('@skill deploy 一下');
  });

  it('Tab selects too', async () => {
    const editor = mount();
    type(editor, '/rel');
    await press(editor, KEY.tab);
    expect(chips(mounted.container)).toEqual(['release-check']);
    expect(sendText(editor)).toBe('@skill release-check ');
  });

  it('Escape closes without inserting — and never stops a busy controller', async () => {
    const editor = mount({ busy: true });
    type(editor, '/de');
    await press(editor, KEY.escape);
    expect(menuText()).toBeNull();
    expect(sendText(editor)).toBe('/de');
    expect(onCancel).not.toHaveBeenCalled();

    // 过滤词变了，面板重新开；再按 Esc 还是只关面板。
    type(editor, 'p');
    expect(optionNames()).toEqual(['deploy']);
    await press(editor, KEY.escape);
    expect(menuText()).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('Escape with no trigger in the editor stops a busy controller', async () => {
    const editor = mount({ busy: true });
    await press(editor, KEY.escape);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('a click on an option selects it', async () => {
    const editor = mount();
    type(editor, '/');
    await press(editor, KEY.down);
    const option = byTestId('skill-menu-option', mounted.container);
    act(() => {
      option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(chips(mounted.container)).toEqual(['release-check']);
    expect(sendText(editor)).toBe('@skill release-check ');
  });

  it('closes when the query is followed by a space, leaving the text as typed', () => {
    const editor = mount();
    type(editor, '/de');
    type(editor, ' ploy');
    expect(menuText()).toBeNull();
    expect(sendText(editor)).toBe('/de ploy');
    expect(chips(mounted.container)).toEqual([]);
  });

  it('an unknown query says so; Enter then does nothing and does not submit', async () => {
    const editor = mount();
    type(editor, '/nothing-like-it');
    expect(menuText()).toContain('没有匹配的 skill');
    await press(editor, KEY.enter);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(sendText(editor)).toBe('/nothing-like-it');
  });

  it('with no skills at all the menu says there is nothing to pick, and reading failed is reported', () => {
    mount({ skills: [] });
    type(mounted.editor, '/');
    expect(menuText()).toContain('skill 列表读取失败');
  });

  it('hovering an option moves the highlight', () => {
    const editor = mount();
    type(editor, '/');
    const second = allByTestId('skill-menu-option', mounted.container)[1];
    act(() => {
      second.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(highlightedNames()).toEqual(['deploy']);
  });

  it('has a category tab strip above the options — Skill is the only one for now', () => {
    const editor = mount();
    type(editor, '/');
    expect(tabIds()).toEqual(['skill']);
    expect(selectedTabs()).toEqual(['skill']);
    expect(byTestId('skill-menu', mounted.container).textContent).toContain('Skill');
    // tab 在候选上面。
    const tab = byTestId('skill-menu-tab', mounted.container);
    const option = byTestId('skill-menu-option', mounted.container);
    expect(tab.compareDocumentPosition(option) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  it('with a single category, ← → are left to the editor: nothing to switch, the key is not taken', async () => {
    const editor = mount();
    type(editor, '/de');
    expect((await press(editor, KEY.right)).defaultPrevented).toBe(false);
    expect((await press(editor, KEY.left)).defaultPrevented).toBe(false);
    expect(selectedTabs()).toEqual(['skill']);
    expect(optionNames()).toEqual(['deploy']);
  });

  it('with several categories, → and ← move between the tabs and wrap; the list and the highlight follow', async () => {
    const editor = mount({ categories: TWO_CATEGORIES });
    type(editor, '/');
    expect(tabIds()).toEqual(['skill', 'other']);
    expect(optionNames()).toEqual(['release-check', 'deploy']);
    await press(editor, KEY.down);
    expect(highlightedNames()).toEqual(['deploy']);

    expect((await press(editor, KEY.right)).defaultPrevented).toBe(true);
    expect(selectedTabs()).toEqual(['other']);
    expect(optionNames()).toEqual(['standup']);
    // 换了类目，高亮回到第一项。
    expect(highlightedNames()).toEqual(['standup']);
    await press(editor, KEY.right);
    expect(selectedTabs()).toEqual(['skill']);
    await press(editor, KEY.left);
    expect(selectedTabs()).toEqual(['other']);
  });

  it('the query filters the active category, and Enter picks from it', async () => {
    const editor = mount({ categories: TWO_CATEGORIES });
    type(editor, '/de');
    expect(optionNames()).toEqual(['deploy']);
    await press(editor, KEY.right);
    expect(menuText()).toContain('没有匹配的 skill');
    await press(editor, KEY.enter);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(chips(mounted.container)).toEqual([]);

    await press(editor, KEY.left);
    expect(optionNames()).toEqual(['deploy']);
    await press(editor, KEY.enter);
    expect(chips(mounted.container)).toEqual(['deploy']);
  });

  it('Enter in another category inserts that category’s item', async () => {
    const editor = mount({ categories: TWO_CATEGORIES });
    type(editor, '/sta');
    expect(menuText()).toContain('没有匹配的 skill');
    await press(editor, KEY.right);
    expect(optionNames()).toEqual(['standup']);
    await press(editor, KEY.enter);
    expect(chips(mounted.container)).toEqual(['standup']);
    expect(sendText(editor)).toBe('@skill standup ');
  });

  it('the chosen category stays while the trigger word grows, and a new trigger word starts over on the first', async () => {
    const editor = mount({ categories: TWO_CATEGORIES });
    type(editor, '/');
    await press(editor, KEY.right);
    type(editor, 'sta');
    expect(selectedTabs()).toEqual(['other']);
    expect(optionNames()).toEqual(['standup']);

    type(editor, ' x /');
    expect(selectedTabs()).toEqual(['skill']);
    expect(optionNames()).toEqual(['release-check', 'deploy']);
  });

  it('a click on a tab switches to it', () => {
    const editor = mount({ categories: TWO_CATEGORIES });
    type(editor, '/');
    const other = allByTestId('skill-menu-tab', mounted.container)[1];
    act(() => {
      other.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    });
    expect(selectedTabs()).toEqual(['other']);
    expect(optionNames()).toEqual(['standup']);
  });

  it('the fades over the list show only on the side that still hides content', () => {
    const many = Array.from({ length: 24 }, (_, i) => ({ name: `skill-${String(i + 1).padStart(2, '0')}`, description: `第 ${i + 1} 个` }));
    const editor = mount({ skills: many });
    type(editor, '/');
    const list = mounted.container.querySelector('.wayang-skill-menu-list') as HTMLElement;
    const fades = (): string[] =>
      [...mounted.container.querySelectorAll('.wayang-skill-menu-fade')].map((fade) =>
        fade.classList.contains('wayang-skill-menu-fade--top') ? 'top' : 'bottom',
      );
    // happy-dom 没有布局：滚动区的几个高度直接给上，再派发 scroll。
    const size = { scrollTop: 0, scrollHeight: 784, clientHeight: 240 };
    for (const key of Object.keys(size) as (keyof typeof size)[]) {
      Object.defineProperty(list, key, { configurable: true, get: () => size[key] });
    }
    const scrollTo = (top: number): void => {
      size.scrollTop = top;
      act(() => {
        list.dispatchEvent(new Event('scroll'));
      });
    };

    // 在顶上：下面还有，盖底沿。
    scrollTo(0);
    expect(fades()).toEqual(['bottom']);
    scrollTo(200);
    expect(fades()).toEqual(['top', 'bottom']);
    // 滚到底：上面还有，盖顶沿，底沿的撤掉。
    scrollTo(544);
    expect(fades()).toEqual(['top']);

    // 过滤到只剩几条、不再溢出：重新渲染后两边的盖板都撤掉。
    size.scrollTop = 0;
    size.scrollHeight = 240;
    type(editor, 'skill-01');
    expect(fades()).toEqual([]);
  });
});
