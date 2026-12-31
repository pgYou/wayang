import { useEffect, useState, type ReactNode } from 'react';
import type { WayangConfig } from '@wayang-ai/protocol';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { wayangStore } from '@/renderer/shared/lib/store';
import { pendingOutbox } from '@/renderer/shared/lib/pending-outbox';
import { router, useRoute } from '@/renderer/shared/lib/router';
import { ChatPage } from './pages/chat/chat-page';
import { Toaster } from '@/renderer/shared/components/ui/sonner';
import { OnboardFlow } from './pages/onboard/onboard-flow';
import { SettingsPage } from './pages/settings/settings-page';
import { createUiStore, StoreProvider } from './stores/ui-store';

/**
 * App root — 全局初始化与路由表（不承载页面内部逻辑）：
 * - boot：onboard state 决定初始路由（首启 → /onboard，否则留在 /chat）；
 * - store boot 序列在进入主界面路由后启动一次；
 * - 路由表是全局唯一页面分发点，页面跳转经 lib/router 单例；
 * - 主窗口 UI store（stores/）在这里建一次并经 StoreProvider 注入，换会话的身份订阅也挂在这里。
 */
export function App() {
  const route = useRoute();
  // 初始化门控：onboard state 拉取完成前显示启动态（属于全局初始化，不属于任何页面）。
  const [booted, setBooted] = useState(false);
  // 主窗口 UI store：惰性初始化建一次。App 是根、不卸载，实例全程只有这一份
  // （StrictMode 下 initializer 可能跑两遍，React 只保留其中一份结果）。
  const [uiStore] = useState(() => createUiStore());

  // 启动恢复（issue #158 审查追加，维护者简化设计）：草稿从 localStorage 回来；上次没发完的
  // 待发表按 createdAt 回填到 composer（多条以空行分隔）。两边都幂等——恢复出的待发表读出即作废——
  // StrictMode 下 effect 双调用不会回填两遍。下面的首次 enterSession 不重置，草稿不会被身份订阅清掉。
  useEffect(() => {
    uiStore.sessionView.restoreComposerDraft();
    for (const p of pendingOutbox.hydrate()) uiStore.sessionView.appendComposerText(p.text);
  }, [uiStore]);

  // 换会话的身份订阅——UI store 与 wayangStore 之间唯一的一处接线：连接状态的 sessionId
  // 交给 sessionView.enterSession，身份与上次不同才整组重置（undefined 表示切换中，不算身份）。
  // 订阅挂在 App 而不是 ChatPage：ChatPage 自己会被卸载，而这里全程在。
  useEffect(
    () =>
      wayangStore.subscribeStatus(() => {
        uiStore.sessionView.enterSession(wayangStore.getStatus().sessionId, wayangStore.localView);
      }),
    [uiStore],
  );

  useEffect(() => {
    void wayang
      .getOnboardState()
      .then((state) => {
        // main.log 据此看得出这次启动落在哪一页（主界面那条路径对应
        // 「renderer store hydrated」）。
        void wayang
          .rendererLog({ level: 'info', message: `onboard state checked: onboarded=${state.onboarded === true}` })
          .catch(() => undefined);
        // 磁盘上有「结构合法但必要核心不完整」的配置时一并带过去，欢迎页
        // 据此提供「修改现有配置」。
        if (!state.onboarded) router.replace('/onboard', { problem: state.problem, config: state.config, hasCliConfig: state.hasCliConfig === true });
      })
      .catch((err: unknown) => {
        // The state channel itself failed (not the envelope). Should not
        // happen — the IPC surface goes up before the first window exists
        // (Application.start) — but if it does, the main UI's own boot
        // retries and surfaces the real status.
        void wayang.rendererLog({
          level: 'warn',
          message: `onboard state check failed: ${err instanceof Error ? err.message : String(err)}`,
        }).catch(() => undefined);
      })
      .finally(() => setBooted(true));
  }, []);

  // Fixed boot sequence: snapshot first, then incremental subscription —
  // started once the main UI is reachable; after onboarding finishes, the save
  // already booted the server, so the retry loop converges on ready.
  useEffect(() => {
    if (route.path === '/onboard' || !booted) return;
    void wayangStore.boot().then(() => {
      void wayang.rendererLog({ level: 'info', message: 'renderer store hydrated' }).catch(() => undefined);
    });
  }, [route.path, booted]);

  if (!booted) {
    return (
      <div className="flex h-full items-center justify-center bg-background text-sm text-muted-foreground">
        启动中…
      </div>
    );
  }

  let page: ReactNode;
  switch (route.path) {
    case '/onboard': {
      // 路由 params 是 unknown：只认「看起来像配置对象」的值。
      const raw = route.params.config;
      const existingConfig = typeof raw === 'object' && raw !== null ? (raw as WayangConfig) : undefined;
      page = (
        <OnboardFlow
          problem={typeof route.params.problem === 'string' ? route.params.problem : undefined}
          existingConfig={existingConfig}
          hasCliConfig={route.params.hasCliConfig === true}
          onFinished={() => router.replace('/chat')}
        />
      );
      break;
    }
    case '/settings':
      page = <SettingsPage onClose={() => router.back()} />;
      break;
    default:
      page = <ChatPage key={route.key} />;
  }

  return (
    <>
      {/* UI store 注入整棵页面树：页面里的组件经 useUiStore / 取值 accessor 拿到同一份。 */}
      <StoreProvider store={uiStore}>{page}</StoreProvider>
      {/* 全应用的 toast 宿主：挂在根上一次，各页面只管调 toast()。 */}
      <Toaster />
    </>
  );
}
