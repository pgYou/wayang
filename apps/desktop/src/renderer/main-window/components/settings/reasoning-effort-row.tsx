import { isReasoningEffort } from '@wayang-ai/protocol';
import type { ReasoningEffort, WayangConfig } from '@wayang-ai/protocol';
import { boundModelId, boundReasoning } from '@/renderer/shared/lib/config-draft';
import { roleRequestParams } from '@/renderer/shared/lib/request-params';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { FormField } from './form-field';
import { SettingsRow } from './settings-section';
import { useAutoSaveAction } from './draft-section';

// 空串表示失效的选择，带空格的哨兵不会与合法的自定义档位冲突。
const UNSET = ' ';

export interface ReasoningEffortRowProps {
  label: string;
  config: WayangConfig;
  role: 'controller' | 'puppet';
  value: ReasoningEffort | undefined;
  /** `undefined` = 清空（恢复「模型厂商默认」）。 */
  onCommit: (effort: ReasoningEffort | undefined) => Promise<void>;
  testId: string;
}

export function ReasoningEffortRow({ label, config, role, value, onCommit, testId }: ReasoningEffortRowProps) {
  const action = useAutoSaveAction();
  const spec = boundReasoning(config, role);
  const registered = spec?.levels;
  const ref = role === 'controller' ? config.controller.model : config.worker.model;
  const unbound = boundModelId(config, role) === undefined || !!(typeof ref === 'object' && ref.removedModelKey);
  const unregistered = registered === undefined;
  // 已设的档位不在该模型的档位内（改过绑定，或表更新后）：保留原值等待修复。
  const stale = value !== undefined && !registered?.includes(value);
  const selected = stale || unbound ? '' : value ?? UNSET;
  // 额外请求参数与当前档位要发的字段同名时，发送时以它为准：下拉显示的不一定是实际发出去的
  // 值，得说出来，不能静默。没选档位时只看 reasoning_effort（手写它的最常见意图）。
  const extra = roleRequestParams(config, role);
  const levelFields = value === undefined ? ['reasoning_effort'] : Object.keys(spec?.map[value] ?? { reasoning_effort: value });
  const overriddenField = extra === undefined ? undefined : levelFields.find((key) => Object.hasOwn(extra, key));
  // hint 只报当前状态（没绑模型 / 被覆盖 / 档位失效）；「这是什么」放标签旁的说明入口。
  let hint: string | undefined;
  if (unbound) hint = '请先选择模型';
  else if (stale) hint = undefined;
  else if (overriddenField === 'reasoning_effort' && value === undefined) {
    hint = `由额外请求参数设置（reasoning_effort: ${JSON.stringify(extra?.reasoning_effort)}）`;
  } else if (overriddenField !== undefined) hint = '已被额外请求参数覆盖';
  else if (unregistered) {
    hint = '该模型无可选思考强度，可在模型高级配置中配置';
  }

  return (
    <SettingsRow data-testid={testId}>
      <FormField label={label} hint={hint}>
        {(id) => (
          <Select
            value={selected}
            disabled={action.pending || unbound || (unregistered && !stale)}
            onValueChange={(next) => {
              if (next === selected) return;
              if (next === UNSET) action.run(() => onCommit(undefined));
              else if (isReasoningEffort(next) && registered?.includes(next)) action.run(() => onCommit(next));
            }}
          >
            <SelectTrigger id={id} fieldSize="md" className="w-full">
              <SelectValue className="min-w-0" placeholder="请选择思考强度" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNSET}>模型厂商默认</SelectItem>
              {(registered ?? []).map((effort) => (
                <SelectItem key={effort} value={effort}>
                  {effort}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </FormField>
      {stale && !unbound && <p className="text-xs text-destructive">当前模型没有「{value}」档位，请重新选择思考强度。</p>}
      {action.error && <p className="text-xs text-destructive">{action.error}</p>}
    </SettingsRow>
  );
}
