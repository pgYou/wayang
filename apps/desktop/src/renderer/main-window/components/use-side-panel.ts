import { useEffect, useState } from 'react';
import { useUiStore } from '@/renderer/main-window/stores/ui-store';
import type { SidePage } from '@/renderer/main-window/stores/side-pages';

/** 收起后等宽度过渡走完再卸载。 */
const SIDE_EXIT_MS = 320;

/** 在 observer 内调用。窗口保留布局，当前会话持有页签。 */
export function useSidePanel(beforeNavigate: () => void) {
  const { sideLayout, sessionView: { sideTabs } } = useUiStore();
  const [viewport, setViewport] = useState(window.innerWidth);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const sideOpen = sideLayout.open;
  const [resizing, setResizing] = useState(false);

  // 侧边页合上后等内容收完再卸载。
  const [sideMounted, setSideMounted] = useState(false);
  useEffect(() => {
    if (sideOpen) {
      setSideMounted(true);
      return;
    }
    const id = window.setTimeout(() => setSideMounted(false), SIDE_EXIT_MS);
    return () => window.clearTimeout(id);
  }, [sideOpen]);

  const openPage = (page: SidePage) => {
    beforeNavigate();
    sideTabs.open(page);
    sideLayout.setOpen(true);
  };
  return {
    openPage,
    side: { tabs: sideTabs.tabs, activeTab: sideTabs.activeTab },
    sideOpen,
    sideMounted,
    sideWidth: Math.min(sideLayout.width, viewport - 420),
    moveTab: sideTabs.move,
    keepTab: sideTabs.keep,
    resetTabs: () => sideTabs.reset(),
    resizing,
    selectTab: sideTabs.select,
    closeTab: sideTabs.close,
    setSideWidth: sideLayout.setWidth,
    toggleSide: () => {
      beforeNavigate();
      sideLayout.setOpen(!sideOpen);
    },
    setResizing,
  };
}
