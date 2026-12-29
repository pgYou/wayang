import type { ToolChoice, WayangConfig } from '@wayang-ai/protocol';
import { Input } from '@/renderer/shared/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { FormField } from './form-field';
import { parsePositiveInt } from './form-values';

/**
 * puppet worker 默认参数（`worker.maxTurns` / `toolChoice`）的表单——设置页与
 * onboard 向导共用。受控组件，值是输入框里的原始文本；写回配置与校验是同一份。
 * 最大并发不在这里：它是所有 worker 类型共用的全局槽位，在高级页「运行参数」改（issue 163）。
 */
const TOOL_CHOICE_UNSET = '__unset__';

/** `worker.toolChoice` 的人话写法：弹窗的下拉项与 Puppet 卡的只读行共用，不把代码值摆给用户看。 */
export const TOOL_CHOICE_LABELS: Record<ToolChoice, string> = {
  auto: '模型自行决定',
  required: '必须调用工具',
  none: '不调用工具',
};

export interface PuppetDefaultsFormValues {
  maxTurns: string;
  toolChoice: typeof TOOL_CHOICE_UNSET | ToolChoice;
}

export function puppetDefaultsForm(worker: WayangConfig['worker'] | undefined): PuppetDefaultsFormValues {
  return {
    maxTurns: worker?.maxTurns !== undefined ? String(worker.maxTurns) : '',
    toolChoice: worker?.toolChoice ?? TOOL_CHOICE_UNSET,
  };
}

/** 保存前的校验：返回第一条问题，null 表示可以保存。 */
export function puppetDefaultsFormProblem(values: PuppetDefaultsFormValues): string | null {
  if (parsePositiveInt(values.maxTurns).invalid) return '最大轮数需为正整数，留空表示不限';
  return null;
}

/** 表单值写回配置（不合法时抛错，不写出半截配置）。以现有 `worker` 段为底，不动最大并发。 */
export function applyPuppetDefaultsForm(config: WayangConfig, values: PuppetDefaultsFormValues): WayangConfig {
  const problem = puppetDefaultsFormProblem(values);
  if (problem) throw new Error(problem);
  const worker: WayangConfig['worker'] = { ...config.worker };
  const maxTurns = parsePositiveInt(values.maxTurns).value;
  if (maxTurns === undefined) delete worker.maxTurns;
  else worker.maxTurns = maxTurns;
  if (values.toolChoice === TOOL_CHOICE_UNSET) delete worker.toolChoice;
  else worker.toolChoice = values.toolChoice;
  return { ...config, worker };
}

export interface PuppetDefaultsFormProps {
  value: PuppetDefaultsFormValues;
  onChange: (next: PuppetDefaultsFormValues) => void;
  disabled?: boolean;
}

export function PuppetDefaultsForm({ value, onChange, disabled = false }: PuppetDefaultsFormProps) {
  const set = (patch: Partial<PuppetDefaultsFormValues>): void => onChange({ ...value, ...patch });
  return (
    <div className="flex flex-col gap-3">
      <FormField label="最大轮数" hint="留空不限">
        {(id) => <Input id={id} fieldSize="sm" inputMode="numeric" value={value.maxTurns} disabled={disabled} onChange={(e) => set({ maxTurns: e.target.value })} />}
      </FormField>
      <FormField label="工具选择" className="w-56" help="puppet 每一步是否必须调用工具。">
        {(id) => (
          <Select
            value={value.toolChoice}
            disabled={disabled}
            onValueChange={(toolChoice) => set({ toolChoice: toolChoice as PuppetDefaultsFormValues['toolChoice'] })}
          >
            <SelectTrigger id={id} fieldSize="md" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={TOOL_CHOICE_UNSET}>默认（{TOOL_CHOICE_LABELS.auto}）</SelectItem>
              <SelectItem value="auto">{TOOL_CHOICE_LABELS.auto}</SelectItem>
              <SelectItem value="required">{TOOL_CHOICE_LABELS.required}</SelectItem>
              <SelectItem value="none">{TOOL_CHOICE_LABELS.none}</SelectItem>
            </SelectContent>
          </Select>
        )}
      </FormField>
    </div>
  );
}
