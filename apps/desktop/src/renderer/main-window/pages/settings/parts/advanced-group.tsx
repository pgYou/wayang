import type { ReactNode } from 'react';
import type { LoggingConfig, WayangConfig } from '@wayang-ai/protocol';
import {
  setApprovalMemory,
  setIdleTimeoutMs,
  setLogging,
  setSignalWindowSize,
  setTavilyApiKey,
  setWorkerMaxConcurrency,
} from '@/renderer/shared/lib/config-draft';
import { Input } from '@/renderer/shared/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { FormField, parsePositiveInt } from '@/renderer/main-window/components/settings';
import { useAutoSaveAction } from '@/renderer/main-window/components/settings/draft-section';
import { DraftRow } from './draft-row';
import { FieldLabel, SettingsRow, SettingsSection } from '@/renderer/main-window/components/settings/settings-section';
import type { ConfigCommitState } from '../use-config-commit';

type CommitFn = ConfigCommitState['commit'];

/**
 * 「留空 = 用默认值，否则必须是正整数」的输入框：草稿里是文本，校验交给
 * DraftRow 就近显示，保存时才转成数字（留空即 undefined）。`name` 是给用户
 * 看的设置名（problem 文案用）；代码字段名只出现在 toast 里。
 */
function positiveIntField(name: string): {
  problem: (text: string) => string | null;
  parse: (text: string) => number | undefined;
} {
  return {
    problem: (text) => (parsePositiveInt(text).invalid ? `${name} 必须是正整数，留空表示使用默认值` : null),
    parse: (text) => parsePositiveInt(text).value,
  };
}

/** 必填的正整数：留空和非法一样报错，保存不点亮。 */
function requiredIntField(name: string): {
  problem: (text: string) => string | null;
  parse: (text: string) => number;
} {
  return {
    problem: (text) => {
      const parsed = parsePositiveInt(text);
      return parsed.empty || parsed.invalid ? `${name}需为正整数` : null;
    },
    parse: (text) => parsePositiveInt(text).value as number,
  };
}

/** 说明浮层的内容：一句是干什么的，可选的第二行是单位 / 默认值 / 怎么生效。 */
function helpText(main: string, note?: string): ReactNode {
  return (
    <>
      <span className="block">{main}</span>
      {note && <span className="mt-1 block text-muted-foreground">{note}</span>}
    </>
  );
}

/** 日志滚动两项的草稿（都是文本）。 */
interface LoggingForm {
  maxFileSizeBytes: string;
  maxFiles: string;
}

/**
 * 高级分组：低频字段。「集成」「日志滚动」整区重启生效；「运行参数」是混合分区——
 * 最大并发热生效（所有 worker 类型共用的全局槽位，issue #163 从 Puppet 卡移到这里），
 * 空闲超时 / 信号窗口重启生效，徽标下沉到行。看不懂的字段都带问号说明。
 */
export function AdvancedGroup({ config, commit }: { config: WayangConfig; commit: CommitFn }) {
  const maxConcurrency = requiredIntField('最大并发');
  const idleTimeout = positiveIntField('空闲超时');
  const signalWindow = positiveIntField('信号窗口大小');
  const logSize = positiveIntField('单文件上限');
  const logFiles = positiveIntField('保留文件数');

  const loggingCommitted: LoggingForm = {
    maxFileSizeBytes: config.logging?.maxFileSizeBytes !== undefined ? String(config.logging.maxFileSizeBytes) : '',
    maxFiles: config.logging?.maxFiles !== undefined ? String(config.logging.maxFiles) : '',
  };
  const saveLogging = (form: LoggingForm): Promise<void> => {
    // 两项都留空即整个 logging 段落清掉。
    const logging: LoggingConfig = {};
    const size = logSize.parse(form.maxFileSizeBytes);
    const files = logFiles.parse(form.maxFiles);
    if (size !== undefined) logging.maxFileSizeBytes = size;
    if (files !== undefined) logging.maxFiles = files;
    return commit(setLogging(config, logging));
  };

  return (
    <>
      {/* 策略（原在「权限」页，维护者定挪到这里、放最上）：审批记忆。整节重启生效。 */}
      <SettingsSection title="策略" restart>
        <SettingsRow>
          <FieldLabel help="批准过的读操作在同一任务里不再重复询问；写操作和敏感目录仍每次都问。">审批记忆</FieldLabel>
          <ApprovalMemorySelect config={config} commit={commit} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="集成" restart>
        <DraftRow testId="advanced-tavily" label="网页搜索 API Key" committed={config.tavilyApiKey ?? ''} onSave={(value) => commit(setTavilyApiKey(config, value))}>
          {(value, set) => (
            <Input type="password" placeholder="请输入 Tavily API Key" autoComplete="off" value={value} onChange={(e) => set(e.target.value)} />
          )}
        </DraftRow>
      </SettingsSection>

      {/* 分区标题不加说明入口（维护者定）：标题自己要说清是什么，说不清就改文案。说明只给字段。 */}
      <SettingsSection title="运行参数" cardClassName="divide-y-0">
        <DraftRow
          testId="advanced-max-concurrency"
          label="最大并发"
          help={helpText('同一时刻并发的 worker 数，包括所有种类和等待中的 worker。', '保存后立即生效，运行中的 worker 不受影响。')}
          committed={config.worker?.maxConcurrency !== undefined ? String(config.worker.maxConcurrency) : ''}
          onSave={(text) => commit(setWorkerMaxConcurrency(config, maxConcurrency.parse(text)))}
          problem={maxConcurrency.problem}
        >
          {(value, set) => <Input inputMode="numeric" fieldSize="md" placeholder="如 3" value={value} onChange={(e) => set(e.target.value)} />}
        </DraftRow>
        <DraftRow
          testId="advanced-idle-timeout"
          label="空闲超时"
          restart
          help={helpText('worker 空闲超过这个时长就被回收，需要时再重新拉起。', '单位毫秒，默认 30 分钟（1800000）。')}
          committed={config.idleTimeoutMs !== undefined ? String(config.idleTimeoutMs) : ''}
          onSave={(text) => commit(setIdleTimeoutMs(config, idleTimeout.parse(text)))}
          problem={idleTimeout.problem}
        >
          {/* 占位文字有九个字，数字惯用的 sm 档（96px）放不下会截断——按 field-size.ts
              「按内容长度选档」用 md；数字框仍不拉满整行。 */}
          {(value, set) => <Input inputMode="numeric" fieldSize="md" placeholder="留空表示使用默认值" value={value} onChange={(e) => set(e.target.value)} />}
        </DraftRow>
        <DraftRow
          testId="advanced-signal-window"
          label="信号窗口大小"
          restart
          help={helpText('已处理的信号最多在内存里保留多少条，超出后清理最旧的。', '默认 2000。')}
          committed={config.signalWindowSize !== undefined ? String(config.signalWindowSize) : ''}
          onSave={(text) => commit(setSignalWindowSize(config, signalWindow.parse(text)))}
          problem={signalWindow.problem}
        >
          {(value, set) => <Input inputMode="numeric" fieldSize="md" placeholder="留空表示使用默认值" value={value} onChange={(e) => set(e.target.value)} />}
        </DraftRow>
      </SettingsSection>

      <SettingsSection title="日志滚动" restart>
        <DraftRow testId="advanced-logging" committed={loggingCommitted} onSave={saveLogging} problem={(form) => logSize.problem(form.maxFileSizeBytes) ?? logFiles.problem(form.maxFiles)}>
          {(form, set) => (
            // 两个字段各占一列，输入框撑满所在列（默认档），和卡片右缘对齐。
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="单文件上限" help={helpText('单个日志文件写到多大就转存。', '单位字节，默认 10 MiB（10485760）。')}>
                {(id) => (
                  <Input
                    id={id}
                    inputMode="numeric"
                    placeholder="默认 10MiB"
                    value={form.maxFileSizeBytes}
                    onChange={(e) => set({ ...form, maxFileSizeBytes: e.target.value })}
                  />
                )}
              </FormField>
              <FormField label="保留文件数" help={helpText('转存后保留多少个旧日志文件。', '默认 3。')}>
                {(id) => (
                  <Input
                    id={id}
                    inputMode="numeric"
                    placeholder="默认 3"
                    value={form.maxFiles}
                    onChange={(e) => set({ ...form, maxFiles: e.target.value })}
                  />
                )}
              </FormField>
            </div>
          )}
        </DraftRow>
      </SettingsSection>
    </>
  );
}

/** 「审批记忆」下拉：选了即提交（整节重启生效，徽标在标题上）。 */
function ApprovalMemorySelect({ config, commit }: { config: WayangConfig; commit: CommitFn }) {
  const action = useAutoSaveAction();
  return (
    <>
      <Select
        value={config.permission?.approvalMemory ?? 'task'}
        onValueChange={(v) => action.run(() => commit(setApprovalMemory(config, v as 'task' | 'off')))}
      >
        <SelectTrigger fieldSize="md">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="task">同任务内记住</SelectItem>
          <SelectItem value="off">每次都问</SelectItem>
        </SelectContent>
      </Select>
      {action.error && <p className="text-xs text-destructive">{action.error}</p>}
    </>
  );
}
