import { useCallback, useEffect, useRef, useState } from 'react';

import { useSidePanel } from '@/renderer/main-window/components/use-side-panel';

export type WorkerPanelMode = 'hidden' | 'floating';
/** 鼠标离开后多久收起悬浮面板——留出从指示器移进面板的时间。 */
const HIDE_DELAY_MS = 180;
/** 悬浮面板淡出多久后卸载。 */
const FLOATING_EXIT_MS = 180;
export function useWorkerPanel() {
  const [mode, setMode] = useState<WorkerPanelMode>('hidden');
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

  const side = useSidePanel(close);
  const openWorker = (workerId: string, taskId?: string) => side.openPage({ kind: 'worker', workerId, taskId });
  const clickIndicator = () => side.openPage({ kind: 'workers', segment: 'active' });

  return {
    ...side,
    openWorker,
    mode,
    floatingMounted,
    floatingClosing,
    indicatorProps: { onMouseEnter: side.sideOpen && side.side.activeTab === 'workers' ? cancelHide : hoverIndicator, onMouseLeave: scheduleHide, onClick: clickIndicator },
    floatingProps: { onMouseEnter: cancelHide, onMouseLeave: scheduleHide },
  };
}

export type WorkerPanelController = ReturnType<typeof useWorkerPanel>;
