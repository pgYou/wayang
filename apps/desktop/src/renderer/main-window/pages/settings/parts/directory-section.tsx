import type { WayangConfig } from '@wayang-ai/protocol';
import { parseDirList, setPermissionList, setSensitiveMode, setSkillsDirs } from '@/renderer/shared/lib/config-draft';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { Textarea } from '@/renderer/shared/components/ui/textarea';
import { useAutoSaveAction } from '@/renderer/main-window/components/settings/draft-section';
import { DraftRow } from './draft-row';
import { FieldLabel, SettingsRow, SettingsSection } from '@/renderer/main-window/components/settings/settings-section';
import type { ConfigCommitState } from '../use-config-commit';

type CommitFn = ConfigCommitState['commit'];

/**
 * 「目录」一节：谁能碰哪些目录。挂在「工作区」页里（原「权限」页整个并了进去，维护者定），重启生效。
 * 标签只写人话，不缀配置字段名（issue 163）；光看名字看不出的字段带问号说明。
 * 「敏感目录策略」紧跟「敏感目录」——两项挨着就自解释，都不加说明入口（维护者定）。
 */
export function DirectorySection({ config, commit }: { config: WayangConfig; commit: CommitFn }) {
  const modeAction = useAutoSaveAction();
  return (
    <SettingsSection title="目录" restart>
      {/* 共享访问目录：所有 worker、所有任务的全局授权（issue 163 把等价的 allowedDirs / autoAllowRoots 合成了一个）。
          help 文案由维护者亲自定（2026-12-29），照原文，不要改写。 */}
      <DirListRow
        title="共享访问目录"
        help="所有worker在工作区外，额外可以读写的目录（读写触发自动审计）。"
        value={(config.permission?.globalAllowedDirs ?? []).join('\n')}
        onSave={(dirs) => commit(setPermissionList(config, 'globalAllowedDirs', dirs))}
      />
      {/* 敏感目录 + 它的策略是一组：卡片的 divide-y 只落在直接子元素之间，包一层，两项之间就没有分割线（维护者定）。 */}
      <div>
        <DirListRow
          title="敏感目录"
          placeholder="/Users/me/src/myapp/secrets"
          value={(config.permission?.sensitiveDirs ?? []).join('\n')}
          onSave={(dirs) => commit(setPermissionList(config, 'sensitiveDirs', dirs))}
        />
        <SettingsRow>
          <FieldLabel>敏感目录策略</FieldLabel>
          <Select
            value={config.permission?.sensitiveMode ?? 'ask'}
            onValueChange={(v) => modeAction.run(() => commit(setSensitiveMode(config, v as 'ask' | 'deny')))}
          >
            <SelectTrigger fieldSize="md">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ask">询问</SelectItem>
              <SelectItem value="deny">直接拒绝</SelectItem>
            </SelectContent>
          </Select>
          {modeAction.error && <p className="text-xs text-destructive">{modeAction.error}</p>}
        </SettingsRow>
      </div>
      {/* 原「Skills 目录」一节并进这一节（维护者定）：除了数据目录和项目里自带的，额外到哪里找 skill。 */}
      <DraftRow
        label="Skills 目录"
        committed={(config.skillsDirs ?? []).join('\n')}
        onSave={(text) => commit(setSkillsDirs(config, parseDirList(text)))}
      >
        {(text, set) => (
          <Textarea placeholder={'一行一个：\n/Users/me/skills'} value={text} onChange={(e) => set(e.target.value)} aria-label="Skills 目录" />
        )}
      </DraftRow>
    </SettingsSection>
  );
}

/** 「一行一个目录」的文本域行。 */
export function DirListRow({
  title,
  help,
  placeholder = '/Users/me/projects\n/Users/me/work',
  value,
  onSave,
}: {
  title: string;
  /** 说明入口；两项挨着就自解释的（敏感目录 + 敏感目录策略）不给。 */
  help?: string;
  /** 占位示例按这一行的用途给：放什么路径进去一眼就知道。 */
  placeholder?: string;
  value: string;
  onSave: (dirs: string[]) => Promise<void>;
}) {
  return (
    <DraftRow label={title} help={help} committed={value} onSave={(text) => onSave(parseDirList(text))}>
      {(text, set) => <Textarea placeholder={placeholder} value={text} onChange={(e) => set(e.target.value)} />}
    </DraftRow>
  );
}
