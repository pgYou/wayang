import { FolderOpenIcon } from 'lucide-react';
import type { WayangConfig } from '@wayang-ai/protocol';
import { setPermissionList, setWorkspacePref } from '@/renderer/shared/lib/config-draft';
import { Badge } from '@/renderer/shared/components/ui/badge';
import { Button } from '@/renderer/shared/components/ui/button';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { useAutoSaveAction } from '@/renderer/main-window/components/settings/draft-section';
import { FieldLabel, SettingsRow, SettingsSection } from '@/renderer/main-window/components/settings/settings-section';
import { DirListRow, DirectorySection } from './directory-section';
import type { ConfigCommitState } from '../use-config-commit';

/**
 * 工作区分组：东西放在磁盘的哪里、谁能碰。都重启后生效——
 * - 工作区：默认工作区（任务没指定项目目录时 worker 在这里干活，desktop 偏好）与额外可用工作区；
 * - 目录：在 DirectorySection——原「权限」页的「目录」一节并进了这一页（维护者定），
 *   Skills 目录也在那一节里；「策略」一节挪去了高级页。
 */
export function WorkspaceGroup({
  config,
  desktop,
  commit,
}: {
  config: WayangConfig;
  desktop: Record<string, unknown>;
  commit: ConfigCommitState['commit'];
}) {
  const workspace = typeof desktop.defaultWorkerWorkspace === 'string' ? desktop.defaultWorkerWorkspace : null;
  const action = useAutoSaveAction();

  const pick = (): void => {
    action.run(async () => {
      const { path } = await wayang.chooseDirectory();
      if (path) await commit(config, setWorkspacePref(desktop, path));
    });
  };

  return (
    <>
      {/* 一节叫「工作区」，里面两项：默认工作区（desktop 偏好）、额外可用工作区（permission 配置）——
          工作目录默认能在哪、还能在哪，是同一件事的两半（维护者定）。 */}
      <SettingsSection title="工作区" restart cardClassName="divide-y-0">
        <SettingsRow>
          {/* 说明走 circleHelp（维护者定），文案照原文。 */}
          <FieldLabel help="无明确工作区任务的默认工作目录。">默认工作区</FieldLabel>
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{workspace ?? '~/.agents/wayang-workspace'}</span>
            {workspace !== null && <Badge>已自定义</Badge>}
            <Button size="sm" variant="secondary" disabled={action.pending} onClick={pick}>
              <FolderOpenIcon />
              选择目录
            </Button>
          </div>
        </SettingsRow>
        {action.error && <p className="px-4 pb-3 text-xs text-destructive">{action.error}</p>}
        {/* help 文案由维护者亲自定（2026-12-29），照原文，不要改写。 */}
        <DirListRow
          title="额外可用工作区"
          help="Controller 和 Worker默认只能在用户目录以及子目录下工作。"
          placeholder={'/codev\n/Volumes/data/code'}
          value={(config.permission?.extraWorkspaceRoots ?? []).join('\n')}
          onSave={(dirs) => commit(setPermissionList(config, 'extraWorkspaceRoots', dirs))}
        />
      </SettingsSection>

      <DirectorySection config={config} commit={commit} />
    </>
  );
}
