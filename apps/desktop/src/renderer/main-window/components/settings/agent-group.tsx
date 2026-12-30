import { useState } from 'react';
import { PencilIcon, PlusIcon } from 'lucide-react';
import type { ModelRef, WayangConfig } from '@wayang-ai/protocol';
import type { PromptAgent } from '@/renderer/shared/lib/config-draft';
import { agentPrompt, planModelChange, setAgentPrompt, setControllerModel, setReasoningEffort, setWorkerModel } from '@/renderer/shared/lib/config-draft';
import { roleModelMemory, saveRoleModelMemory } from '@/renderer/shared/lib/role-model-memory';
import { Button } from '@/renderer/shared/components/ui/button';
import { IconButton } from '@/renderer/shared/components/ui/icon-button';
import {
  FormField,
  ModelBindingSelect,
  PuppetDefaultsForm,
  TOOL_CHOICE_LABELS,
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
import { RequestParamsRow } from './request-params-row';
import { FieldLabel, SectionTitle, SettingsRow, SettingsSection } from './settings-section';
import { NewWorkerCard, WorkerCard } from './worker-card';
import type { ConfigCommit } from './commit';

/**
 * Agent 分组：谁在干活、用什么模型、照着什么提示词。两张卡——Controller 与
 * Puppet，各自的卡里是模型、思考强度、额外请求参数、提示词（Puppet 的默认参数
 * 也在它那张卡里），其下是第三方 worker 列表（每个 worker 的提示词在它自己的
 * 表单里）。
 *
 * 设置页整组展示；onboard 向导的「Agent」一步也是这一组，只是不摆第三方
 * worker（thirdPartyWorkers={false}）、不摆提示词行（showPrompts={false}）、不摆
 * 额外请求参数行（showRequestParams={false}）。
 */
export interface AgentGroupProps {
  config: WayangConfig;
  commit: ConfigCommit;
  /** 是否摆第三方 worker 列表。默认摆；onboard 向导不摆。 */
  thirdPartyWorkers?: boolean;
  /** 是否摆「提示词」行。默认摆；onboard 向导不摆。 */
  showPrompts?: boolean;
  /** 是否摆「额外请求参数」行。默认摆；onboard 向导不摆（首次配置用不到这个兜底）。 */
  showRequestParams?: boolean;
  /**
   * 追加到每张卡片上的类。卡片的边框 / 投影默认按灰底的设置页调，放在白底
   * 页面上（onboard 向导）时传 `border-border` 补一个边框。
   */
  cardClassName?: string;
}

export function AgentGroup({
  config,
  commit,
  thirdPartyWorkers = true,
  showPrompts = true,
  showRequestParams = true,
  cardClassName,
}: AgentGroupProps) {
  return (
    <>
      <ControllerSection config={config} commit={commit} showPrompts={showPrompts} showRequestParams={showRequestParams} cardClassName={cardClassName} />
      <PuppetSection config={config} commit={commit} showPrompts={showPrompts} showRequestParams={showRequestParams} cardClassName={cardClassName} />
      {thirdPartyWorkers && <ThirdPartyWorkersSection config={config} commit={commit} cardClassName={cardClassName} />}
    </>
  );
}

function ControllerSection({
  config,
  commit,
  showPrompts,
  showRequestParams,
  cardClassName,
}: {
  config: WayangConfig;
  commit: ConfigCommit;
  showPrompts: boolean;
  showRequestParams: boolean;
  cardClassName?: string;
}) {
  return (
    <SettingsSection title="Controller" cardClassName={cn(cardClassName, 'divide-y-0')} testId="agent-controller">
      <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 [&>div]:min-w-0 [&>div]:p-0">
        <ModelRow label="Controller 模型" role="controller" config={config} commit={commit} />
        {/* 思考强度（#153）与额外请求参数：紧跟模型行，与 Puppet 那两行互相独立。 */}
        <ReasoningEffortRow
          label="思考强度"
          config={config}
          role="controller"
          value={config.controller?.reasoningEffort}
          onCommit={(effort) => commit(setReasoningEffort(config, 'controller', effort))}
          testId="agent-reasoning-effort-controller"
        />
      </div>
      {showRequestParams && <RequestParamsRow config={config} commit={commit} role="controller" testId="agent-request-params-controller" />}
      {showPrompts && <PromptAppendRow config={config} commit={commit} role="controller" title="Controller" />}
    </SettingsSection>
  );
}

function PuppetSection({
  config,
  commit,
  showPrompts,
  showRequestParams,
  cardClassName,
}: {
  config: WayangConfig;
  commit: ConfigCommit;
  showPrompts: boolean;
  showRequestParams: boolean;
  cardClassName?: string;
}) {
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
        cardClassName={cn(cardClassName, 'divide-y-0')}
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
        <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 [&>div]:min-w-0 [&>div]:p-0">
          <ModelRow label="Worker 模型" role="puppet" config={config} commit={commit} />
          <ReasoningEffortRow
            label="思考强度"
            config={config}
            role="puppet"
            value={worker?.reasoningEffort}
            onCommit={(effort) => commit(setReasoningEffort(config, 'puppet', effort))}
            testId="agent-reasoning-effort-puppet"
          />
        </div>
        {showRequestParams && <RequestParamsRow config={config} commit={commit} role="puppet" testId="agent-request-params-puppet" />}
        {/*
          默认参数两项是只读的：标题行右侧的「编辑」打开弹窗改，卡片本身不展开
          表单（与 provider / 模型一致）。最大并发是全局槽位，在高级页「运行参数」（issue #163）。
        */}
        <PuppetRow
          testId="puppet-max-turns"
          label="最大轮数"
          restart
          help="单个任务最多跑多少轮，留空不限。"
          value={worker?.maxTurns !== undefined ? String(worker.maxTurns) : undefined}
          unset="不限"
        />
        <PuppetRow
          testId="puppet-tool-choice"
          label="工具选择"
          help="puppet 每一步是否必须调用工具。"
          value={worker?.toolChoice !== undefined ? TOOL_CHOICE_LABELS[worker.toolChoice] : undefined}
          unset="未设置"
        />
        {showPrompts && <PromptAppendRow config={config} commit={commit} role="puppet" title="Puppet" />}
      </SettingsSection>

      <FormDialog
        testId="puppet-defaults-dialog"
        open={editValues !== null}
        onClose={close}
        title="编辑 Puppet 默认参数"
        description="puppet worker 的轮数上限与工具调用模式。"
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

/**
 * 模型行：选了即提交。换型号时这个角色的思考强度与额外请求参数按型号记忆走
 * （`planModelChange`）：换成新型号上次的设置、没有就清空，切回来还原。设置不会丢，
 * 结果就在同一张卡紧挨着的下面两行，所以不弹确认。
 */
function ModelRow({ label, role, config, commit }: {
  label: string;
  role: PromptAgent;
  config: WayangConfig;
  commit: ConfigCommit;
}) {
  const action = useAutoSaveAction();
  const value = role === 'controller' ? config.controller?.model : config.worker?.model;
  const removed = typeof value === 'object' ? value.removedModelKey : undefined;
  const bind = role === 'controller' ? setControllerModel : setWorkerModel;

  const choose = (model: ModelRef | undefined): void => {
    const plan = planModelChange(config, bind(config, model), roleModelMemory());
    action.run(async () => {
      await commit(plan.config);
      saveRoleModelMemory(plan.memory);
    });
  };

  return (
    <SettingsRow>
      <FormField label={label}>
        {(id) => <ModelBindingSelect id={id} config={config} value={removed ? undefined : value} disabled={action.pending} onChange={choose} />}
      </FormField>
      {removed && <p className="text-xs text-destructive">模型「{removed}」已删除，请重新选择模型。</p>}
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
    const next = setAgentPrompt(config, role, text);
    await commit(next);
    // 只含空白的草稿保存等于清空（键被删，已提交值是 ''），与草稿不严格相等：提交成功后把
    // 草稿对齐成已提交值，保存条才收得起来。非空白草稿原样写入（issue #161），保存前后严格
    // 相等，不走这里。
    const saved = agentPrompt(next, role);
    if (saved !== text) section.setValue(saved);
  });
  // 有改动但不合法时就近说明原因（保存条同时不出现为可点）。
  const liveProblem = section.dirty ? promptBytesProblem(section.value) : null;
  const error = section.error ?? liveProblem;

  return (
    <SettingsRow data-testid={`agent-prompt-${role}`}>
      {/* 不加说明入口：文本域的 placeholder 已经说清了它是干什么的。 */}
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

/** 只读的一行：左边标签（可带说明入口与重启徽标），右边值；没设置的值显示 `unset`（灰色）。 */
function PuppetRow({
  testId,
  label,
  restart = false,
  help,
  value,
  unset,
}: {
  testId: string;
  label: string;
  restart?: boolean;
  help?: string;
  value: string | undefined;
  unset?: string;
}) {
  return (
    <SettingsRow data-testid={testId} className="flex-row flex-wrap items-center gap-3">
      <FieldLabel restart={restart} help={help} className="w-40 shrink-0">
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
