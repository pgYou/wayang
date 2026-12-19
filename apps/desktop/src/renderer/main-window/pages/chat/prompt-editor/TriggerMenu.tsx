import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { SkillSummary } from './use-skill-catalog';
import { cn } from '@/renderer/shared/lib/cn';

/**
 * 滚动区哪一侧还有没露出来的内容：决定上下沿的渐变盖不盖。滚动时、每次渲染后（候选变了，
 * 滚动高度跟着变）各量一遍。
 */
function useScrollEdges(ref: RefObject<HTMLElement | null>): { above: boolean; below: boolean } {
  const [edges, setEdges] = useState({ above: false, below: false });
  useLayoutEffect(() => {
    const list = ref.current;
    if (list === null) return;
    const measure = (): void => {
      // 留 1px：缩放不是 100% 时这些高度带小数，到头了也可能差出不到 1px。
      const above = list.scrollTop > 0;
      const below = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
      setEdges((prev) => (prev.above === above && prev.below === below ? prev : { above, below }));
    };
    measure();
    list.addEventListener('scroll', measure);
    return () => list.removeEventListener('scroll', measure);
  });
  return edges;
}

export interface TriggerMenuProps {
  /** 面板挂到哪：composer 的 overlayTop 里那个容器（编辑器上方的浮层）。 */
  container: HTMLElement;
  /** 顶部类目条上的各个 tab（现在只有 skill 一个）。 */
  categories: readonly { id: string; label: string }[];
  /** 当前类目在 `categories` 里的下标。 */
  active: number;
  skills: readonly SkillSummary[];
  /** 还没有任何 skill 可列、正在读：显示「读取中」。 */
  loading: boolean;
  /** 读失败了，而且没有 skill 可列：显示「读取失败」。 */
  failed: boolean;
  /** 高亮项在 `skills` 里的下标。 */
  highlighted: number;
  onSelectCategory: (index: number) => void;
  onHighlight: (index: number) => void;
  onSelect: (skill: SkillSummary) => void;
}

/**
 * `/` 候选面板（issue 128 2.3）。纯展示：开关、过滤、按键都在 TriggerMenuPlugin。
 * 顶上一条类目 tab，下面是当前类目的候选。选项和 tab 都用 `onMouseDown` 而不是 `onClick`，
 * 并拦掉默认行为——不然焦点会从编辑器跳到面板上。
 */
export function TriggerMenu({
  container,
  categories,
  active,
  skills,
  loading,
  failed,
  highlighted,
  onSelectCategory,
  onHighlight,
  onSelect,
}: TriggerMenuProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const edges = useScrollEdges(listRef);

  // 高亮项滚动到可见。
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const option = list.children[highlighted] as HTMLElement | undefined;
    option?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);

  let body: ReactNode;
  if (loading) {
    body = <Notice>正在读取 skill…</Notice>;
  } else if (failed) {
    body = <Notice>skill 列表读取失败</Notice>;
  } else if (skills.length === 0) {
    body = <Notice>没有匹配的 skill</Notice>;
  } else {
    body = (
      // 列表七行封顶后框内滚动。上下沿的渐变（面板底色 → 透明）盖在列表上，那一侧还有没露出来的
      // 内容时才出现，提示可以往那边滚；不接鼠标事件，点选照常。
      <div className="relative">
        <div ref={listRef} className="wayang-skill-menu-list max-h-60 overflow-y-auto py-2">
          {skills.map((skill, index) => (
            // 排布照 ZCode：加粗的名字、紧跟其后的灰色描述，左对齐一行；描述超长时截断。
            // 行四周离面板边 8px（上下是列表的留白，左右是 mx-2），和上面的 tab 对齐。
            // scroll-m：高亮行滚进可见区时停在离上下沿 16px 处，不落进渐变盖板里发虚。
            // skill 没有自己的图标，不硬凑一个。
            <div
              key={skill.name}
              role="option"
              aria-selected={index === highlighted}
              data-testid="skill-menu-option"
              data-id={skill.name}
              className={cn(
                'wayang-skill-option mx-2 flex h-8 scroll-mb-4 scroll-mt-4 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm',
                index === highlighted ? 'bg-grey-2' : undefined,
              )}
              onMouseEnter={() => onHighlight(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                onSelect(skill);
              }}
            >
              <span className="shrink-0 font-medium text-foreground">{skill.name}</span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">{skill.description}</span>
            </div>
          ))}
        </div>
        {edges.above && <div className="wayang-skill-menu-fade wayang-skill-menu-fade--top" />}
        {edges.below && <div className="wayang-skill-menu-fade wayang-skill-menu-fade--bottom" />}
      </div>
    );
  }

  // 不投影：面板贴在输入卡片上方，投影会压在卡片上，显得比卡片高出一层。靠描边和底色分开。
  return createPortal(
    <div
      data-testid="skill-menu"
      className="pointer-events-auto mb-2 flex w-full flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground"
    >
      {/* 头部和正文之间不画分隔线：面板本来就小，一条线把它切成两块。 */}
      <div role="tablist" aria-label="引用类目" className="flex items-center gap-1 px-2 py-2">
        {categories.map((category, index) => (
          <button
            key={category.id}
            type="button"
            role="tab"
            aria-selected={index === active}
            tabIndex={-1}
            data-testid="skill-menu-tab"
            data-id={category.id}
            className={cn(
              'h-6 rounded-md px-2 text-xs',
              index === active ? 'bg-grey-2 font-medium text-foreground' : 'text-muted-foreground',
            )}
            onMouseDown={(event) => {
              event.preventDefault();
              onSelectCategory(index);
            }}
          >
            {category.label}
          </button>
        ))}
      </div>
      <div role="listbox" aria-label={categories[active]?.label}>
        {body}
      </div>
    </div>,
    container,
  );
}

/** 一行提示（读取中、读取失败、没有匹配）：和选项行同一个行位、离面板边同样 8px。 */
function Notice({ children }: { children: ReactNode }) {
  return <div className="m-2 flex h-8 items-center rounded-lg px-2 text-sm text-muted-foreground">{children}</div>;
}
