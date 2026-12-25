import { useEffect, useState } from 'react';
import { PencilIcon, PlusIcon } from 'lucide-react';
import type { ModelRef, WayangConfig } from '@wayang-ai/protocol';
import type { PromptAgent } from '@/renderer/shared/lib/config-draft';
import { agentPrompt, setAgentPrompt, setControllerModel, setReasoningEffort, setWorkerModel } from '@/renderer/shared/lib/config-draft';
import { Button } from '@/renderer/shared/components/ui/button';
import { IconButton } from '@/renderer/shared/components/ui/icon-button';
import {
  FormField,
  ModelBindingSelect,
  PuppetDefaultsForm,
  applyPuppetDefaultsForm,
  puppetDefaultsForm,
  puppetDefaultsFormProblem,
  type PuppetDefaultsFormValues,
} from '@/renderer/main-window/components/settings';
import { cn } from '@/renderer/shared/lib/cn';
import { useAutoSaveAction, useDraftSection } from './draft-section';
import { FormDialog } from './form-dialog';
import { RestartBadge, SaveCancelBar } from './field-controls';
import { PromptField } from './prompt-field';
import { promptBytesProblem } from './prompt-text';
import { ReasoningEffortRow } from './reasoning-effort-row';
import { FieldLabel, SectionTitle, SettingsRow, SettingsSection } from './settings-section';
import { NewWorkerCard, WorkerCard } from './worker-card';
import type { ConfigCommit } from './commit';

/**
 * Agent 分组：谁在干活、用什么模型、照着什么提示词。两张卡——Controller 与
 * Puppet，各自的卡里是模型、提示词（Puppet 的默认参数也在它那张卡里），其下是
 * 第三方 worker 列表（每个 worker 的提示词在它自己的表单里）。
 *
 * 设置页整组展示；onboard 向导的「Agent」一步也是这一组，只是不摆第三方
 * worker（thirdPartyWorkers={false}）、不摆提示词行（showPrompts={false}）。
 */
export interface AgentGroupProps {
  config: WayangConfig;
  commit: ConfigCommit;
  /** 是否摆第三方 worker 列表。默认摆；onboard 向导不摆。 */
  thirdPartyWorkers?: boolean;
  /** 是否摆「提示词」行。默认摆；onboard 向导不摆。 */
  showPrompts?: boolean;
  /**
   * 追加到每张卡片上的类。卡片的边框 / 投影默认按灰底的设置页调，放在白底
   * 页面上（onboard 向导）时传 `border-border` 补一个边框。
   */
  cardClassName?: string;
}

export function AgentGroup({ config, commit, thirdPartyWorkers = true, showPrompts = true, cardClassName }: AgentGroupProps) {
  return (
    <>
      <ControllerSection config={config} commit={commit} showPrompts={showPrompts} cardClassName={cardClassName} />
      <PuppetSection config={config} commit={commit} showPrompts={showPrompts} cardClassName={cardClassName} />
      {thirdPartyWorkers && <ThirdPartyWorkersSection config={config} commit={commit} cardClassName={cardClassName} />}
    </>
  );
}

function ControllerSection({ config, commit, showPrompts, cardClassName }: { config: WayangConfig; commit: ConfigCommit; showPrompts: boolean; cardClassName?: string }) {
  return (
    <SettingsSection title="Controller" cardClassName={cardClassName} testId="agent-controller">
      <ModelRow
        label="Controller 模型"
        config={config}
        value={config.controller?.model}
        onCommit={(model) => commit(setControllerModel(config, model))}
      />
      {/* 思考强度（#153）：紧跟模型行，与 Puppet 那行互相独立。 */}
      <ReasoningEffortRow
        label="思考强度"
        config={config}
        role="controller"
        value={config.controller?.reasoningEffort}
        onCommit={(effort) => commit(setReasoningEffort(config, 'controller', effort))}
        testId="agent-reasoning-effort-controller"
      />
      {showPrompts && <PromptAppendRow config={config} commit={commit} role="controller" title="Controller" />}
    </SettingsSection>
  );
}

function PuppetSection({ config, commit, showPrompts, cardClassName }: { config: WayangConfig; commit: ConfigCommit; showPrompts: boolean; cardClassName?: string }) {
  const [editValues, setEditValues] = useState<PuppetDefaultsFormValues | null>(null);
  const action = useAutoSaveAction();
  const worker = config.worker;
  const committed = puppetDefaultsForm(worker);
  const dirty = editValues !== null && JSON.stringify(editValues) !== JSON.stringify(committed);
  const problem = editValues ? puppetDefaultsFormProblem(editValues) : null;

  const save = (): void => {
    if (!editValues || !dirty || problem) return;
    action.run(async () => {
      await commit(applyPuppetDefaultsForm(config, editValues));
      setEditValues(null);
    });
  };
  const close = (): void => {
    setEditValues(null);
    action.clearError();
  };

  return (
    <>
      <SettingsSection
        title="Puppet"
        cardClassName={cardClassName}
        testId="agent-puppet"
        action={
          <IconButton
            data-testid="puppet-defaults-edit"
            label="编辑 Puppet 默认参数"
            onClick={() => {
              setEditValues(committed);
              action.clearError();
            }}
          >
            <PencilIcon />
          </IconButton>
        }
      >
        <ModelRow
          label="Worker 模型"
          config={config}
          value={config.worker?.model}
          onCommit={(model) => commit(setWorkerModel(config, model))}
        />
        <ReasoningEffortRow
          label="思考强度"
          config={config}
          role="puppet"
          value={worker?.reasoningEffort}
          onCommit={(effort) => commit(setReasoningEffort(config, 'puppet', effort))}
          testId="agent-reasoning-effort-puppet"
        />
        {/*
          默认参数三项是只读的：标题行右侧的「编辑」打开弹窗改，卡片本身不展开
          表单（与 provider / 模型一致）。
        */}
        <PuppetRow
          testId="puppet-max-concurrency"
          label="最大并发"
          value={worker?.maxConcurrency !== undefined ? String(worker.maxConcurrency) : undefined}
        />
        <PuppetRow
          testId="puppet-max-turns"
          label="最大轮数"
          restart
          value={worker?.maxTurns !== undefined ? String(worker.maxTurns) : undefined}
          unset="不限"
        />
        <PuppetRow testId="puppet-tool-choice" label="工具选择" value={worker?.toolChoice} unset="未设置" />
        {showPrompts && <PromptAppendRow config={config} commit={commit} role="puppet" title="Puppet" />}
      </SettingsSection>

      <FormDialog
        testId="puppet-defaults-dialog"
        open={editValues !== null}
        onClose={close}
        title="编辑 Puppet 默认参数"
        description="puppet worker 的并发数、轮数上限与工具调用模式。"
        submitLabel="保存"
        onSubmit={save}
        submitDisabled={!dirty || problem !== null}
        problem={action.error ?? (dirty ? problem : null)}
        saving={action.pending}
      >
        {editValues && <PuppetDefaultsForm value={editValues} onChange={setEditValues} />}
      </FormDialog>
    </>
  );
}

/** 一行「模型」：选了即提交（热更），失败的原因就近显示在下面。 */
function ModelRow({
  label,
  value,
  config,
  onCommit,
}: {
  label: string;
  value: ModelRef | undefined;
  config: WayangConfig;
  onCommit: (model: ModelRef | undefined) => Promise<void>;
}) {
  const action = useAutoSaveAction();
  return (
    <SettingsRow>
      {/* 字段下面不挂说明文字：标签本身已经说清楚是给谁选模型。 */}
      <FormField label={label}>
        {(id) => (
          <ModelBindingSelect id={id} config={config} value={value} disabled={action.pending} onChange={(model) => action.run(() => onCommit(model))} />
        )}
      </FormField>
      {action.error && <p className="text-xs text-destructive">{action.error}</p>}
    </SettingsRow>
  );
}

/**
 * 一个内置 agent 的「提示词」行（issue #120）：写的是它配置里的 `prompt`
 * （`controller.prompt` / `worker.prompt`），core 把这段文本追加在内置提示词之后。
 * 保存走设置页对输入类字段的既有做法——草稿加有改动才出现的保存 / 取消；清空
 * 后保存就是恢复默认。
 */
function PromptAppendRow({
  config,
  commit,
  role,
  title,
}: {
  config: WayangConfig;
  commit: ConfigCommit;
  role: PromptAgent;
  title: string;
}) {
  const section = useDraftSection(agentPrompt(config, role), async (text) => {
    await commit(setAgentPrompt(config, role, text));
  });
  // 保存会去掉首尾空白；草稿若还带着空白，保存成功后仍算「有改动」，保存条不消失。
  // 所以已提交值一到，就把只差首尾空白的草稿对齐过去。
  const committed = agentPrompt(config, role);
  const { value: draft, setValue: setDraft } = section;
  useEffect(() => {
    if (draft !== committed && draft.trim() === committed) setDraft(committed);
  }, [draft, committed, setDraft]);
  // 有改动但不合法时就近说明原因（保存条同时不出现为可点）。
  const liveProblem = section.dirty ? promptBytesProblem(section.value) : null;
  const error = section.error ?? liveProblem;

  return (
    <SettingsRow data-testid={`agent-prompt-${role}`}>
      <FieldLabel restart>提示词</FieldLabel>
      <PromptField
        value={section.value}
        onChange={section.setValue}
        onSave={section.save}
        dirty={section.dirty}
        saving={section.saving}
        error={error}
        disabled={section.saving}
        dialogTitle={`编辑 ${title} 提示词`}
        testId={`prompt-${role}`}
      />
      <SaveCancelBar
        dirty={section.dirty && liveProblem === null}
        saving={section.saving}
        error={error}
        onSave={section.save}
        onCancel={section.cancel}
      />
    </SettingsRow>
  );
}

/** 只读的一行：左边标签（可带重启徽标），右边值；没设置的值显示 `unset`（灰色）。 */
function PuppetRow({
  testId,
  label,
  restart = false,
  value,
  unset,
}: {
  testId: string;
  label: string;
  restart?: boolean;
  value: string | undefined;
  unset?: string;
}) {
  return (
    <SettingsRow data-testid={testId} className="flex-row flex-wrap items-center gap-3">
      <FieldLabel restart={restart} className="w-36 shrink-0">
        {label}
      </FieldLabel>
      <span className={cn('text-base', value === undefined && 'text-muted-foreground')}>{value ?? unset ?? '—'}</span>
    </SettingsRow>
  );
}

function ThirdPartyWorkersSection({
  config,
  commit,
  cardClassName,
}: {
  config: WayangConfig;
  commit: ConfigCommit;
  cardClassName?: string;
}) {
  const rows = Object.entries(config.workers ?? {});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [creating, setCreating] = useState(false);

  return (
    <section data-testid="agent-workers" className="flex flex-col gap-2">
      <SectionTitle>
        第三方 Worker
        <RestartBadge />
      </SectionTitle>
      {rows.map(([id, worker]) => (
        <WorkerCard
          key={id}
          config={config}
          commit={commit}
          workerId={id}
          worker={worker}
          open={!collapsed[id]}
          onToggle={() => setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }))}
          cardClassName={cardClassName}
        />
      ))}
      {creating && <NewWorkerCard config={config} commit={commit} onDone={() => setCreating(false)} cardClassName={cardClassName} />}
      {!creating && (
        <Button size="sm" variant="dashed" className="self-start" data-testid="worker-add" onClick={() => setCreating(true)}>
          <PlusIcon />
          添加 worker
        </Button>
      )}
    </section>
  );
}
