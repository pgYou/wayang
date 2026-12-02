import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * worker 卡片面板 + 侧边页的开关状态（卡片面板的壳在 workers/worker-panel，侧边页在
 * workers/worker-side-page；chat-page 只负责把它们摆到页面上）。
 *
 * 卡片面板三态：
 * - hidden   默认。hover header 的指示器才出悬浮面板；
 * - floating 液态玻璃片浮在对话区上，不占宽度；鼠标离开指示器和面板后延迟收起；
 * - pinned   占宽度的一栏，紧贴对话区右侧。点悬浮面板的图钉、或直接点指示器进入；
 *            点 ×（或固定态下再点指示器）收起。
 * 侧边页：一个 worker 一个 tab；tab 全关掉时侧边页收起。
 */

export type WorkerPanelMode = 'hidden' | 'floating' | 'pinned';

/**
 * 固定态展开后的宽度所在的 CSS 变量（值在 worker-panel.scss：卡片宽 + 左 12 / 右 24 的留白，
 * 随窗口宽度分档）。悬浮态的玻璃片和它用同一个卡片宽，两种形态的卡片才落在同一位置。
 */
export const PINNED_WIDTH_VAR = '--worker-panel-width';
export const SIDE_DEFAULT_WIDTH = 400;
export const SIDE_MIN_WIDTH = 320;
export const SIDE_MAX_WIDTH = 680;
/** 对话区至少留这么宽，侧边页再宽也不能挤掉它。 */
const CHAT_MIN_WIDTH = 420;
/** 鼠标离开后多久收起悬浮面板——留出从指示器移进面板的时间。 */
const HIDE_DELAY_MS = 180;
/** 悬浮面板淡出多久后卸载。 */
const FLOATING_EXIT_MS = 180;
/** 侧边页收起后等宽度过渡走完再卸载。 */
const SIDE_EXIT_MS = 320;

/** 侧边页宽度的夹取：在 [最小, 最大] 之间，且不给对话区留得比 CHAT_MIN_WIDTH 少。 */
export function clampSideWidth(width: number, windowWidth: number): number {
  return Math.round(Math.min(SIDE_MAX_WIDTH, Math.max(SIDE_MIN_WIDTH, width), windowWidth - CHAT_MIN_WIDTH));
}

export interface WorkerSideState {
  /** 开着的 tab（workerId），按打开顺序。 */
  tabs: string[];
  activeTab: string | null;
}

const SIDE_CLOSED: WorkerSideState = { tabs: [], activeTab: null };

export function useWorkerPanel() {
  const [mode, setMode] = useState<WorkerPanelMode>('hidden');
  const [side, setSide] = useState<WorkerSideState>(SIDE_CLOSED);
  const [sideWidth, setSideWidth] = useState(SIDE_DEFAULT_WIDTH);
  const [resizing, setResizing] = useState(false);

  // hover 意图：离开指示器 / 面板后延迟一会儿再收，中途移进来就取消。
  const hideTimer = useRef<number | undefined>(undefined);
  const cancelHide = useCallback((): void => window.clearTimeout(hideTimer.current), []);
  const scheduleHide = useCallback((): void => {
    cancelHide();
    hideTimer.current = window.setTimeout(() => setMode((prev) => (prev === 'floating' ? 'hidden' : prev)), HIDE_DELAY_MS);
  }, [cancelHide]);
  useEffect(() => cancelHide, [cancelHide]);

  const hoverIndicator = useCallback((): void => {
    cancelHide();
    setMode((prev) => (prev === 'hidden' ? 'floating' : prev));
  }, [cancelHide]);
  const clickIndicator = useCallback((): void => {
    cancelHide();
    setMode((prev) => (prev === 'pinned' ? 'hidden' : 'pinned'));
  }, [cancelHide]);
  const pin = useCallback((): void => {
    cancelHide();
    setMode('pinned');
  }, [cancelHide]);
  const close = useCallback((): void => {
    cancelHide();
    setMode('hidden');
  }, [cancelHide]);

  // 悬浮面板退场：从悬浮切到别的状态时先淡出，再卸载。
  const [floatingMounted, setFloatingMounted] = useState(false);
  const [floatingClosing, setFloatingClosing] = useState(false);
  useEffect(() => {
    if (mode === 'floating') {
      setFloatingMounted(true);
      setFloatingClosing(false);
      return;
    }
    setFloatingClosing(true);
    const id = window.setTimeout(() => {
      setFloatingMounted(false);
      setFloatingClosing(false);
    }, FLOATING_EXIT_MS);
    return () => window.clearTimeout(id);
  }, [mode]);

  // 侧边页合上后等内容收完再卸载。
  const sideOpen = side.tabs.length > 0;
  const [sideMounted, setSideMounted] = useState(false);
  useEffect(() => {
    if (sideOpen) {
      setSideMounted(true);
      return;
    }
    const id = window.setTimeout(() => setSideMounted(false), SIDE_EXIT_MS);
    return () => window.clearTimeout(id);
  }, [sideOpen]);

  const openWorker = useCallback((workerId: string): void => {
    setSide((prev) => ({ tabs: prev.tabs.includes(workerId) ? prev.tabs : [...prev.tabs, workerId], activeTab: workerId }));
  }, []);
  const selectTab = useCallback((workerId: string): void => {
    setSide((prev) => (prev.activeTab === workerId ? prev : { ...prev, activeTab: workerId }));
  }, []);
  const closeTab = useCallback((workerId: string): void => {
    setSide((prev) => {
      const index = prev.tabs.indexOf(workerId);
      if (index === -1) return prev;
      const tabs = prev.tabs.filter((id) => id !== workerId);
      // 关掉的是当前 tab：切到它左边那个（没有就右边），最后一个关掉就没有了。
      const activeTab = prev.activeTab !== workerId ? prev.activeTab : (tabs[Math.max(0, index - 1)] ?? null);
      return { tabs, activeTab };
    });
  }, []);
  /** 换会话：上一场的 worker 都不在了，面板和 tab 一起收掉。 */
  const reset = useCallback((): void => {
    cancelHide();
    setMode('hidden');
    setSide(SIDE_CLOSED);
  }, [cancelHide]);

  return {
    mode,
    floatingMounted,
    floatingClosing,
    side,
    sideOpen,
    sideMounted,
    sideWidth,
    resizing,
    indicatorProps: { onMouseEnter: hoverIndicator, onMouseLeave: scheduleHide, onClick: clickIndicator },
    floatingProps: { onMouseEnter: cancelHide, onMouseLeave: scheduleHide },
    pin,
    close,
    openWorker,
    selectTab,
    closeTab,
    setSideWidth,
    setResizing,
    reset,
  };
}

export type WorkerPanelController = ReturnType<typeof useWorkerPanel>;
