import { reasoningEffortsFor } from '@wayang-ai/protocol';
import type { ModelRef, ReasoningEffort, WayangConfig } from '@wayang-ai/protocol';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/renderer/shared/components/ui/select';
import { FormField } from './form-field';
import { SettingsRow } from './settings-section';
import { useAutoSaveAction } from './draft-section';

/**
 * 「思考强度」行（issue #153）：Controller / Puppet 两张卡各一行，紧跟模型行，
 * 选了即提交。强度是 role 级的（`controller.reasoningEffort` / `worker.reasoningEffort`），
 * 可选档位由协议层的内置型号表按当前绑定的模型 ID 给出。四种状态：
 *
 * | 情况 | 表现 |
 * | --- | --- |
 * | 型号已登记 | 下拉：默认（不发送）+ 该型号的档位 |
 * | 未登记 | 下拉禁用，hint「该模型未登记思考强度档位」；配置里已有值照样显示 |
 * | 未绑定模型 | 禁用，hint「请先选择模型」 |
 * | 已设档位不在登记档位内 | 保留为「保持现状」一项，不悄悄丢掉、不自动清空 |
 *
 * 选「默认（不发送）」且原来有值 → 清空 → 走现有的「需重启生效」提示。
 */

/** Radix Select 不接受空串选项：未设置与「保持现状」各用一个哨兵值。 */
const UNSET = '__unset__';
const CURRENT = '__current__';

/** 从 role 的模型绑定取模型 ID：models 条目 → `models.<key>.name`；组合引用 → 第一个 `/` 之后；内联对象 → `.name`。 */
export function boundModelId(config: WayangConfig, role: 'controller' | 'puppet'): string | undefined {
  const ref: ModelRef | undefined = role === 'puppet' ? config.worker?.model : config.controller?.model;
  if (ref === undefined) return undefined;
  if (typeof ref === 'string') {
    const entry = config.models?.[ref];
    if (entry !== undefined) return entry.name;
    // 模型名本身可以含 `/`，只切第一个。
    return ref.slice(ref.indexOf('/') + 1);
  }
  return ref.name;
}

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
  const stale = value !== undefined && registered !== undefined && !registered.includes(value);
  const selected = value === undefined ? UNSET : stale ? CURRENT : (value as string);
  const hint = unbound
    ? '请先选择模型'
    : unregistered
      ? '该模型未登记思考强度档位'
      : stale
        ? '当前档位不在该模型的登记档位内'
        : undefined;

  return (
    <SettingsRow data-testid={testId}>
      <FormField label={label} hint={hint}>
        {(id) => (
          <Select
            value={selected}
            disabled={action.pending || unbound || unregistered}
            onValueChange={(next) => {
              if (next === CURRENT) return;
              action.run(() => onCommit(next === UNSET ? undefined : (next as ReasoningEffort)));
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
              {/* 未登记的型号若配置里已有值：原样显示，不下拉里悄悄丢掉。 */}
              {value !== undefined && unregistered && <SelectItem value={value as string}>{value}</SelectItem>}
              {stale && <SelectItem value={CURRENT}>{value}（保持现状）</SelectItem>}
            </SelectContent>
          </Select>
        )}
      </FormField>
      {action.error && <p className="text-xs text-destructive">{action.error}</p>}
    </SettingsRow>
  );
}
