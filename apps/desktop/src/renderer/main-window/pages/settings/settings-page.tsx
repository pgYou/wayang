import { useLayoutEffect, useRef, useState } from 'react';
import { AppHeader } from '@/renderer/shared/components/shared/app-header';
import { Button } from '@/renderer/shared/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/renderer/shared/components/ui/dialog';
import { Skeleton } from '@/renderer/shared/components/ui/skeleton';
import { DraftDirtyProvider } from '@/renderer/main-window/components/settings/draft-dirty';
import { AboutGroup } from './parts/about-group';
import { AdvancedGroup } from './parts/advanced-group';
import { ModelsGroup } from '@/renderer/main-window/components/settings/models-group';
import { PermissionGroup } from './parts/permission-group';
import { AgentGroup } from '@/renderer/main-window/components/settings/agent-group';
import { WorkspaceGroup } from './parts/workspace-group';
import { SettingsNav, type SettingsGroup } from './settings-nav';
import { useConfigCommit } from './use-config-commit';

interface SettingsPageProps {
  onClose: () => void;
}

/**
 * 设置页——左栏分组导航 + 右栏当前分组内容的两栏布局。保存策略（卡片级）：
 * 选项/开关类字段即时生效，输入类字段走草稿+显式保存（见 parts/draft-section）。
 * 唯一 config 读写落点是 useConfigCommit；没有页面级整体保存按钮。保存后的
 * 反馈（已生效 / 需重启）是 toast（config-save-notice），页面本身不放提示条。
 * 「关于」不读配置，所以不在配置就绪的门槛之内：配置还在读、或者读失败了，它照常显示。
 *
 * 离开（返回）时如果还有没保存的草稿，先问一句：草稿只活在页面上，走了就没了。
 */
export function SettingsPage({ onClose }: SettingsPageProps) {
  const [active, setActive] = useState<SettingsGroup>('models');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const { load, config, desktop, commit } = useConfigCommit();

  // 滚动容器是整页共用的：切分组时回到顶部，不然上一个分组滚到底的位置会带过来，
  // 新分组一打开顶部就被切掉。
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [active]);

  const back = (dirtyCount: number): void => {
    if (dirtyCount > 0) setConfirmLeave(true);
    else onClose();
  };

  return (
    <DraftDirtyProvider>
      {(dirtyCount) => (
        <div className="flex h-full flex-col bg-grey-1">
          <AppHeader className="bg-grey-1" left={<span className="text-sm font-semibold">设置</span>} />
          <div ref={scroller} className="flex-1 overflow-y-auto">
            {/* 底部留得比顶部多：滚到头时，最后一排的按钮不要贴着窗口下沿——贴边的交互区不好点。 */}
            <div className="mx-auto flex w-full max-w-4xl gap-6 px-6 pt-8 pb-24">
              <SettingsNav active={active} onSelect={setActive} onBack={() => back(dirtyCount)} />
              <div className="flex min-w-0 flex-1 flex-col gap-8">
                {load.kind === 'loading' && (
                  <div className="flex flex-col gap-4">
                    <Skeleton className="h-24 w-full" />
                    <Skeleton className="h-24 w-full" />
                  </div>
                )}
                {load.kind === 'error' && (
                  <p className="rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-sm text-destructive">{load.message}</p>
                )}
                {load.kind === 'ready' && config && (
                  <>
                    {active === 'models' && <ModelsGroup config={config} commit={commit} />}
                    {active === 'agent' && <AgentGroup config={config} commit={commit} />}
                    {active === 'permission' && <PermissionGroup config={config} commit={commit} />}
                    {active === 'workspace' && <WorkspaceGroup config={config} desktop={desktop} commit={commit} />}
                    {active === 'advanced' && <AdvancedGroup config={config} commit={commit} />}
                  </>
                )}
                {active === 'about' && <AboutGroup />}
              </div>
            </div>
          </div>

          <Dialog open={confirmLeave} onOpenChange={setConfirmLeave}>
            <DialogContent className="max-w-md" data-testid="settings-leave-dialog">
              <DialogHeader>
                <DialogTitle>有未保存的修改</DialogTitle>
                <DialogDescription>离开设置会丢掉还没保存的改动。要留下来继续编辑，还是放弃并返回？</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="ghost" data-testid="settings-leave-cancel" onClick={() => setConfirmLeave(false)}>
                  继续编辑
                </Button>
                <Button variant="destructive" data-testid="settings-leave-confirm" onClick={onClose}>
                  放弃并返回
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      )}
    </DraftDirtyProvider>
  );
}
