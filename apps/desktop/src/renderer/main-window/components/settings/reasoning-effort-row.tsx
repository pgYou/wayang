import { isReasoningEffort, reasoningEffortsFor } from '@wayang-ai/protocol';
import type { ReasoningEffort, WayangConfig } from '@wayang-ai/protocol';
import { boundModelId } from '@/renderer/shared/lib/config-draft';
import { roleRequestParams } from '@/renderer/shared/lib/request-params';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { FormField } from './form-field';
import { SettingsRow } from './settings-section';
import { useAutoSaveAction } from './draft-section';

/**
 * 「思考强度」行（issue #153）：Controller / Puppet 两张卡各一行，紧跟模型行，
 * 选了即提交。强度是 role 级的（`controller.reasoningEffort` / `worker.reasoningEffort`），
 * 可选档位由协议层的内置型号表按当前绑定的模型 ID 给出。状态：
 *
 * | 情况 | 表现 |
 * | --- | --- |
 * | 型号已登记 | 下拉：默认（不发送）+ 该型号的档位 |
 * | 未登记 | 不可新设档位，已有值可恢复默认；hint 指向下方的「额外请求参数」 |
 * | 未绑定模型 | 禁用，hint「请先选择模型」 |
 * | 已设档位不在登记档位内 | 保留为「保持现状」一项，不悄悄丢掉、不自动清空 |
 * | 额外请求参数里写了 `reasoning_effort` | 同名时以它为准：下拉显示的不一定是实际发出的值，hint 说明「已被覆盖」 |
 *
 * 选「默认（不发送）」会清空已有值，和发送字面量 none 分开。
 */

/** Radix Select 不接受空串选项：未设置与「保持现状」各用一个哨兵值。 */
const UNSET = '__unset__';
const CURRENT = '__current__';

export interface ReasoningEffortRowProps {
  label: string;
  config: WayangConfig;
  role: 'controller' | 'puppet';
  value: ReasoningEffort | undefined;
  /** `undefined` = 清空（恢复「默认（不发送）」）。 */
  onCommit: (effort: ReasoningEffort | undefined) => Promise<void>;
  testId: string;
}

export function ReasoningEffortRow({ label, config, role, value, onCommit, testId }: ReasoningEffortRowProps) {
  const action = useAutoSaveAction();
  const modelId = boundModelId(config, role);
  const registered = modelId === undefined ? undefined : reasoningEffortsFor(modelId);
  const unbound = modelId === undefined;
  const unregistered = registered === undefined;
  // 已设的档位不在该型号的登记档位内（改过绑定，或表更新后）：保留为一项。
  const stale = value !== undefined && !registered?.includes(value);
  const selected = value === undefined ? UNSET : stale ? CURRENT : value;
  // 额外请求参数里的 reasoning_effort 与下拉同名，发送时以它为准：下拉显示的不一定是
  // 实际发出去的值，得说出来，不能静默。
  const overridden = roleRequestParams(config, role)?.reasoning_effort;
  let hint: string | undefined;
  if (unbound) hint = '请先选择模型';
  else if (overridden !== undefined) {
    hint = value === undefined ? `由额外请求参数设置（reasoning_effort: ${JSON.stringify(overridden)}）` : '已被额外请求参数覆盖';
  } else if (unregistered) {
    hint = stale ? '该模型未登记思考强度档位，可恢复默认以停止发送旧值' : '该模型未登记思考强度档位，可在下方「额外请求参数」里设置';
  } else if (stale) hint = '当前档位不在该模型的登记档位内';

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
              <SelectValue className="min-w-0" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={UNSET}>默认（不发送）</SelectItem>
              {(registered ?? []).map((effort) => (
                <SelectItem key={effort} value={effort}>
                  {effort}
                </SelectItem>
              ))}
              {stale && <SelectItem value={CURRENT}>{value}（保持现状）</SelectItem>}
            </SelectContent>
          </Select>
        )}
      </FormField>
      {action.error && <p className="text-xs text-destructive">{action.error}</p>}
    </SettingsRow>
  );
}
