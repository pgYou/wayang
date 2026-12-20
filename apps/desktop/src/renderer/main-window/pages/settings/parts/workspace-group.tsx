import { FolderOpenIcon } from 'lucide-react';
import type { WayangConfig } from '@wayang-ai/protocol';
import { parseDirList, setSkillsDirs, setWorkspacePref } from '@/renderer/shared/lib/config-draft';
import { Badge } from '@/renderer/shared/components/ui/badge';
import { Button } from '@/renderer/shared/components/ui/button';
import { Textarea } from '@/renderer/shared/components/ui/textarea';
import { wayang } from '@/renderer/shared/lib/wayang-api';
import { useAutoSaveAction } from '@/renderer/main-window/components/settings/draft-section';
import { SettingsRow, SettingsSection } from '@/renderer/main-window/components/settings/settings-section';
import { DraftRow } from './draft-row';
import type { ConfigCommitState } from '../use-config-commit';

type CommitFn = ConfigCommitState['commit'];

/**
 * 工作区分组：东西放在磁盘的哪里。两节，都重启后生效——
 * - 默认工作区：任务没指定项目目录时 worker 在这里干活（desktop 偏好）；
 * - Skills 目录：除了数据目录和项目里自带的，额外到哪里找 skill（config 的 skillsDirs）。
 */
export function WorkspaceGroup({
  config,
  desktop,
  commit,
}: {
  config: WayangConfig;
  desktop: Record<string, unknown>;
  commit: CommitFn;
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
      <SettingsSection title="默认工作区" restart>
        <SettingsRow className="flex-row items-center gap-3">
          <div className="min-w-0 flex-1">
            <span className="block truncate font-mono text-xs text-muted-foreground">{workspace ?? '~/.agents/wayang-workspace'}</span>
            <span className="mt-1 block text-xs text-muted-foreground">任务没有指定目录时，worker 在这里干活。</span>
          </div>
          {workspace !== null && <Badge>已自定义</Badge>}
          <Button size="sm" variant="secondary" disabled={action.pending} onClick={pick}>
            <FolderOpenIcon />
            选择目录
          </Button>
        </SettingsRow>
        {action.error && <p className="px-4 pb-3 text-xs text-destructive">{action.error}</p>}
      </SettingsSection>

      <SettingsSection title="Skills 目录" restart>
        <DraftRow
          label="额外到这些目录里找 skill"
          committed={(config.skillsDirs ?? []).join('\n')}
          onSave={(text) => commit(setSkillsDirs(config, parseDirList(text)))}
        >
          {(text, set) => (
            <Textarea
              placeholder={'一行一个：\n/Users/me/skills'}
              value={text}
              onChange={(e) => set(e.target.value)}
              aria-label="Skills 目录"
            />
          )}
        </DraftRow>
      </SettingsSection>
    </>
  );
}
