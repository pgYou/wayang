import { isReasoningEffort } from '@wayang-ai/protocol';
import type { ReasoningEffort, WayangConfig } from '@wayang-ai/protocol';
import { boundModelId, boundReasoning } from '@/renderer/shared/lib/config-draft';
import { roleRequestParams } from '@/renderer/shared/lib/request-params';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { FormField } from './form-field';
import { SettingsRow } from './settings-section';
import { useAutoSaveAction } from './draft-section';

/**
 * 「思考强度」行（issue #153）：Controller / Puppet 两张卡各一行，紧跟模型行，
 * 选了即提交。强度是 role 级的（`controller.reasoningEffort` / `worker.reasoningEffort`），
 * 可选档位由当前绑定模型的推理档位给出：模型条目里写了的，否则按模型 ID 查内置推荐。状态：
 *
 * | 情况 | 表现 |
 * | --- | --- |
 * | 模型有档位 | 下拉：默认（不发送）+ 该模型的档位 |
 * | 没有档位 | 不可新设档位，已有值可恢复默认；hint 指向模型的高级配置或下方的「额外请求参数」 |
 * | 未绑定模型 | 禁用，hint「请先选择模型」 |
 * | 已设档位不在模型的档位内 | 保留为「保持现状」一项，不悄悄丢掉、不自动清空 |
 * | 额外请求参数写了当前档位要发的字段 | 同名时以它为准：下拉显示的不一定是实际发出的值，hint 说明「已被覆盖」 |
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
  const spec = boundReasoning(config, role);
  const registered = spec?.levels;
  const unbound = boundModelId(config, role) === undefined;
  const unregistered = registered === undefined;
  // 已设的档位不在该模型的档位内（改过绑定，或表更新后）：保留为一项。
  const stale = value !== undefined && !registered?.includes(value);
  const selected = value === undefined ? UNSET : stale ? CURRENT : value;
  // 额外请求参数与当前档位要发的字段同名时，发送时以它为准：下拉显示的不一定是实际发出去的
  // 值，得说出来，不能静默。没选档位时只看 reasoning_effort（手写它的最常见意图）。
  const extra = roleRequestParams(config, role);
  const levelFields = value === undefined ? ['reasoning_effort'] : Object.keys(spec?.map[value] ?? { reasoning_effort: value });
  const overriddenField = extra === undefined ? undefined : levelFields.find((key) => Object.hasOwn(extra, key));
  // hint 只报当前状态（没绑模型 / 被覆盖 / 档位失效）；「这是什么」放标签旁的说明入口。
  let hint: string | undefined;
  if (unbound) hint = '请先选择模型';
  else if (overriddenField === 'reasoning_effort' && value === undefined) {
    hint = `由额外请求参数设置（reasoning_effort: ${JSON.stringify(extra?.reasoning_effort)}）`;
  } else if (overriddenField !== undefined) hint = '已被额外请求参数覆盖';
  else if (unregistered) {
    hint = stale ? '该模型没有可选的思考强度档位，可恢复默认以停止发送旧值' : '该模型没有可选的思考强度档位：在模型的「高级配置」里勾选，或在下方「额外请求参数」里设置';
  } else if (stale) hint = '当前档位不在该模型的档位内';

  return (
    <SettingsRow data-testid={testId}>
      <FormField label={label} help="模型回答前思考的深度，越高越周全也越慢；可选档位由绑定的模型决定。" hint={hint}>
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
