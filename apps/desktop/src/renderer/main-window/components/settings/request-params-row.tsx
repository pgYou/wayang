import type { WayangConfig } from '@wayang-ai/protocol';
import { Textarea } from '@/renderer/shared/components/ui/textarea';
import type { PromptAgent } from '@/renderer/shared/lib/config-draft';
import { parseRequestParamsText, requestParamsOverrides, requestParamsText, roleRequestParams, setRequestParams } from '@/renderer/shared/lib/request-params';
import { useDraftSection } from './draft-section';
import { SaveCancelBar } from './field-controls';
import { FormField } from './form-field';
import { SettingsRow } from './settings-section';
import type { ConfigCommit } from './commit';

/**
 * 「额外请求参数」行：Controller / Puppet 两张卡各一行，紧跟思考强度。一个 JSON 文本框，
 * 内容原样并入发给厂商的请求体——没登记进思考强度型号表的模型靠它自己写
 * `enable_thinking`、`reasoning_effort` 之类。始终显示，是兜底，不按型号出没。
 *
 * 输入类字段的做法（设置页保存策略）：草稿加有改动才出现的保存 / 取消。不是合法的
 * JSON 对象、或想覆盖 Wayang 自己要发的请求结构字段时，就近报错、「保存」不可点
 * （「取消」照常可用，一键还原）；清空后保存等于删除这个键。同名时以这里为准，所以
 * 会盖掉思考强度 / 温度 / 最大输出的键列在下面（「将覆盖：…」）。
 */

export interface RequestParamsRowProps {
  config: WayangConfig;
  commit: ConfigCommit;
  role: PromptAgent;
  label?: string;
  testId: string;
}

export function RequestParamsRow({ config, commit, role, label = '额外请求参数', testId }: RequestParamsRowProps) {
  const committed = roleRequestParams(config, role);
  const section = useDraftSection(requestParamsText(committed), async (text) => {
    const parsed = parseRequestParamsText(text);
    if ('problem' in parsed) throw new Error(parsed.problem);
    const next = setRequestParams(config, role, parsed.params);
    await commit(next);
    // 保存成功后把草稿对齐成规范写法（两空格缩进；清空后是空串）——用户自己的排版与它
    // 不严格相等，不对齐保存条就收不起来。
    section.setValue(requestParamsText(roleRequestParams(next, role)));
  });
  // 有改动但不合法时：就近说明原因，「保存」不可点（「取消」不受影响）。
  const live = section.dirty ? parseRequestParamsText(section.value) : null;
  const liveProblem = live && 'problem' in live ? live.problem : null;
  const error = section.error ?? liveProblem;
  const overrides = requestParamsOverrides(committed);

  return (
    <SettingsRow data-testid={testId}>
      <FormField label={label} hint="原样发给厂商的 JSON 对象，留空不发送。各家思考开关的写法见配置指南。">
        {(id) => (
          <Textarea
            id={id}
            data-testid={`${testId}-input`}
            value={section.value}
            disabled={section.saving}
            placeholder='{"enable_thinking": false}'
            aria-invalid={error !== null || undefined}
            onChange={(e) => section.setValue(e.target.value)}
            className="min-h-[58px] font-mono text-xs"
          />
        )}
      </FormField>
      {overrides.length > 0 && <p className="text-xs text-muted-foreground">将覆盖：{overrides.join('、')}</p>}
      <SaveCancelBar
        dirty={section.dirty}
        saveDisabled={liveProblem !== null}
        saving={section.saving}
        error={error}
        onSave={section.save}
        onCancel={section.cancel}
      />
    </SettingsRow>
  );
}
