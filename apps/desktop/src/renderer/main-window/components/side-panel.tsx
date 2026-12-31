import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/renderer/shared/components/ui/dropdown-menu';
import { useEffect, useState, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { PlusIcon, XIcon } from 'lucide-react';
import { Button } from '@/renderer/shared/components/ui/button';
import type { useSidePanel } from './use-side-panel';
import { IconButton } from '@/renderer/shared/components/ui/icon-button';
import { RevealColumn } from '@/renderer/shared/components/ui/reveal-column';
import { cn } from '@/renderer/shared/lib/cn';
import './side-panel.scss';

export const SIDE_MIN_WIDTH = 320;
export const SIDE_MAX_WIDTH = 680;
const CHAT_MIN_WIDTH = 420;

export function clampSideWidth(width: number, windowWidth: number): number {
  return Math.round(Math.min(SIDE_MAX_WIDTH, Math.max(SIDE_MIN_WIDTH, width), windowWidth - CHAT_MIN_WIDTH));
}

export function SideToggle({ open, toggle }: { open: boolean; toggle: () => void }) {
  return (
    <IconButton
      label={open ? '收起侧边页' : '展开侧边页'}
      preset="header"
      data-testid="side-toggle"
      aria-expanded={open}
      onClick={toggle}
    >
      <svg aria-hidden="true" className="size-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round">
        <rect x="1.5" y="1.5" width="13" height="13" rx="2.75" />
        <path d={open ? 'M10.5 1.5v13' : 'M12 4.75v6.5'} />
      </svg>
    </IconButton>
  );
}

export interface PanelTab {
  id: string;
  title: string;
  icon: ReactNode;
  running?: boolean;
  testId: string;
  content: ReactNode;
}

export interface HomeEntry {
  title: string;
  description: string;
  icon: ReactNode;
  testId: string;
  open(): void;
}

function SideHome({ entries }: { entries: HomeEntry[] }) {
  return (
    <div className="flex flex-col gap-5 overflow-y-auto px-6 py-4" data-testid="side-home">
      <h2 className="text-base font-semibold">打开</h2>
      {entries.map(entry => (
        <div key={entry.testId} className="flex items-center gap-3">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            {entry.icon}
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold">{entry.title}</h3>
            <p className="mt-1 text-xs text-muted-foreground">{entry.description}</p>
          </div>
          <Button variant="secondary" size="default" className="shrink-0 rounded-full px-4" data-testid={entry.testId} onClick={entry.open}>打开</Button>
        </div>
      ))}
    </div>
  );
}

export function SidePanel({ panel, tabs, home }: {
  panel: ReturnType<typeof useSidePanel>;
  tabs: PanelTab[];
  home: HomeEntry[];
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const drag = useRef<string | null>(null);
  const active = tabs.find(tab => tab.id === panel.side.activeTab);
  const currentTab = useRef<HTMLDivElement>(null);
  useEffect(() => {
    currentTab.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active?.id, panel.sideMounted, panel.sideWidth]);

  // 拖宽进行中时页面被卸载（换会话、路由跳走）：window 上的监听和 body 的类要有人收，
  // 否则它们会留到下一次拖动、或一直挂着。记下「怎么收」，卸载时调用。
  const endResizeRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      endResizeRef.current?.();
    },
    [],
  );

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const startX = event.clientX;
    const column = event.currentTarget.parentElement?.getBoundingClientRect().width ?? panel.sideWidth;
    panel.setResizing(true);
    document.body.classList.add('wayang-resizing');
    const move = (ev: PointerEvent): void => {
      panel.setSideWidth(clampSideWidth(column + (startX - ev.clientX), window.innerWidth));
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('wayang-resizing');
      panel.setResizing(false);
      endResizeRef.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    endResizeRef.current = up;
  };

  return (
    <RevealColumn testId="worker-side" open={panel.sideOpen} width={panel.sideWidth} instant={panel.resizing}>
      {/* 栏常驻（开合的宽度缓动靠它），内容只在展开着、或正在收起时才在 DOM 里：收起后不留一块
          看不见的 tab 栏（见 side-panel.scss 里关于拖动区的说明）。 */}
      {panel.sideMounted && (
        <div className="wayang-worker-side" onKeyDown={event => {
          if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented || menu) return;
          document.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
        }}>
          <div className="wayang-worker-side__tabs">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist" aria-label="侧边页">
              {tabs.map((tab,index) => {
                const current = tab.id === active?.id;
                return (
                  // tab 本身是导航项（同 ui/menu 的写法：原生 button 承载选中态）；关闭叉是独立按钮，
                  // 不能嵌在里面（按钮里不能再有按钮），所以外面包一层负责底色。
                  <div
                    key={tab.id}
                    draggable
                    onDragStart={event => {
                      drag.current = tab.id;
                      event.dataTransfer.setData('application/x-wayang-tab', tab.id);
                      event.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => { drag.current = null; }}
                    onDragOver={event => {
                      event.preventDefault();
                      if (!drag.current) { event.dataTransfer.dropEffect = 'none'; return; }
                      const strip = event.currentTarget.parentElement!;
                      const bounds = strip.getBoundingClientRect();
                      if (event.clientX < bounds.left + 24) strip.scrollLeft -= 16;
                      if (event.clientX > bounds.right - 24) strip.scrollLeft += 16;
                    }}
                    onDrop={event => {
                      event.preventDefault();
                      if (drag.current) panel.moveTab(drag.current, index);
                      drag.current = null;
                    }}
                    onContextMenu={event => { event.preventDefault(); setMenu(tab.id); }}
                    onKeyDown={event => {
                      if (event.key === 'F10' && event.shiftKey) {
                        event.preventDefault();
                        setMenu(tab.id);
                      }
                      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
                      event.preventDefault();
                      const step = event.key === 'ArrowLeft' ? -1 : 1;
                      const buttons = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]');
                      buttons?.[(index + step + tabs.length) % tabs.length]?.focus();
                    }}
                    ref={current ? currentTab : undefined}
                    className={cn('wayang-worker-tab', current && 'wayang-worker-tab--active')}
                    data-testid={tab.testId}
                    data-active={current ? 'true' : 'false'}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={current}
                      className="wayang-worker-tab__select"
                      onClick={() => panel.selectTab(tab.id)}
                    >
                      <span className="shrink-0">{tab.icon}</span>
                      <span className="wayang-worker-tab__title">{tab.title}</span>
                      {tab.running !== undefined && <span className={cn('wayang-worker-tab__dot', tab.running && 'wayang-worker-tab__dot--running')} />}
                    </button>
                    <DropdownMenu open={menu === tab.id} onOpenChange={open => setMenu(open ? tab.id : null)}>
                      <DropdownMenuTrigger asChild><span tabIndex={-1} aria-hidden /></DropdownMenuTrigger>
                      <DropdownMenuContent align="end" onKeyDown={event => event.stopPropagation()}>
                        <DropdownMenuItem disabled={!index} onSelect={() => panel.moveTab(tab.id,index-1)}>左移</DropdownMenuItem>
                        <DropdownMenuItem disabled={index === tabs.length-1} onSelect={() => panel.moveTab(tab.id,index+1)}>右移</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => panel.closeTab(tab.id)}>关闭</DropdownMenuItem>
                        <DropdownMenuItem disabled={tabs.length < 2} onSelect={() => panel.keepTab(tab.id)}>关闭其他</DropdownMenuItem>
                        <DropdownMenuItem onSelect={panel.resetTabs}>关闭全部</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <IconButton label="关闭标签"  size="icon-xs" className="wayang-worker-tab__close" onClick={() => panel.closeTab(tab.id)}>
                      <XIcon />
                    </IconButton>
                  </div>
                );
              })}
            </div>
            {active && (
              <IconButton label="返回侧边页首页" preset="header" data-testid="side-home-button" onClick={() => panel.selectTab(null)}>
                <PlusIcon className="size-5" strokeWidth={2.25} />
              </IconButton>
            )}
            {panel.sideOpen && <SideToggle open toggle={panel.toggleSide} />}
          </div>
          {active ? active.content : <SideHome entries={home} />}
          <div role="separator" aria-orientation="vertical" aria-label="调整侧边页宽度" className="wayang-worker-side__resizer" onDoubleClick={() => panel.setSideWidth(400)} onPointerDown={startResize} data-testid="worker-side-resizer" />
        </div>
      )}
    </RevealColumn>
  );
}
