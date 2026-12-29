import { useState } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { REASONING_EFFORTS, type ReasoningEffort } from '@wayang-ai/protocol';
import { Button } from '@/renderer/shared/components/ui/button';
import { Textarea } from '@/renderer/shared/components/ui/textarea';
import { cn } from '@/renderer/shared/lib/cn';
import { effectiveLevels, reasoningFormProblem, reasoningMapPlaceholder, syncReasoningMapText, toggleLevel } from '@/renderer/shared/lib/reasoning-form';
import { FormField } from './form-field';

/**
 * 模型表单的「高级配置」（issue #153 续篇）：推理档位 + 推理参数映射，模型弹窗里默认收起，
 * 手动设置过的条目打开时自动展开。两项都是「留空沿用内置推荐、写了即覆盖」：
 *
 * - 推理档位是词表九个值的开关按钮，勾选的是当前生效的档位（推荐或手动），旁边注明来源；
 *   手动时可一键恢复推荐。
 * - 推理参数映射是 JSON 文本框，推荐映射做占位符；勾选档位时已写的映射自动跟着增减键。
 *
 * 有问题时不会收起——否则报错指向的是看不见的字段。受控组件，不管持久化。
 */
export interface ModelReasoningFieldsProps {
  /** 模型 ID 输入框当前的值：内置推荐按它查。 */
  modelId: string;
  /** 手动勾选的档位；`undefined` = 沿用推荐。 */
  picked: readonly ReasoningEffort[] | undefined;
  /** 映射文本框的内容；空串 = 沿用推荐。 */
  mapText: string;
  disabled?: boolean;
  onChange: (next: { reasoningLevels: ReasoningEffort[] | undefined; reasoningMap: string }) => void;
}

export function ModelReasoningFields({ modelId, picked, mapText, disabled = false, onChange }: ModelReasoningFieldsProps) {
  const [open, setOpen] = useState(() => picked !== undefined || mapText.trim().length > 0);
  const problem = reasoningFormProblem(modelId, picked, mapText);
  const shown = open || problem !== null;
  const selected = new Set(effectiveLevels(modelId, picked));
  const recommended = effectiveLevels(modelId, undefined);
  const manual = picked !== undefined;

  const choose = (level: ReasoningEffort, on: boolean): void => {
    onChange({ reasoningLevels: toggleLevel(modelId, picked, level, on), reasoningMap: syncReasoningMapText(mapText, level, on) });
  };
  const setMap = (reasoningMap: string): void => onChange({ reasoningLevels: picked === undefined ? undefined : [...picked], reasoningMap });

  return (
    <div className="flex flex-col gap-2" data-testid="model-reasoning">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-2 self-start"
        data-testid="model-reasoning-toggle"
        aria-expanded={shown}
        disabled={disabled}
        onClick={() => setOpen(!shown)}
      >
        <ChevronRightIcon className={cn('size-3 text-muted-foreground transition-transform', shown && 'rotate-90')} />
        高级配置
      </Button>
      {shown && (
        <div className="flex flex-col gap-3 rounded-lg border border-border p-3" data-testid="model-reasoning-body">
          <FormField label="推理档位" help="这个模型可选的思考强度，勾选后 Controller / Puppet 才能选；不勾沿用内置推荐。">
            {(id) => (
              <div className="flex flex-col gap-2">
                <div id={id} className="flex flex-wrap gap-2" data-testid="model-reasoning-levels">
                  {REASONING_EFFORTS.map((level) => {
                    const on = selected.has(level);
                    return (
                      <Button
                        key={level}
                        type="button"
                        size="xs"
                        variant={on ? 'secondary' : 'outline'}
                        aria-pressed={on}
                        disabled={disabled}
                        data-testid={`model-reasoning-level-${level}`}
                        onClick={() => choose(level, !on)}
                      >
                        {level}
                      </Button>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground" data-testid="model-reasoning-levels-source">
                  {manual ? '手动设置' : recommended.length > 0 ? `来自内置推荐：${recommended.join(' / ')}` : '未设置：这个模型 ID 没有内置推荐，勾选档位后才能选思考强度'}
                  {manual && recommended.length > 0 && (
                    <>
                      {' · '}
                      <Button type="button" size="xs" variant="link" className="h-auto p-0" disabled={disabled} data-testid="model-reasoning-reset-levels" onClick={() => onChange({ reasoningLevels: undefined, reasoningMap: mapText })}>
                        恢复推荐
                      </Button>
                    </>
                  )}
                </p>
              </div>
            )}
          </FormField>
          <FormField label="推理参数映射" help="每个档位发给模型服务的请求字段；留空用推荐映射，没有推荐时发 reasoning_effort = 档位。">
            {(id) => (
              <Textarea
                id={id}
                data-testid="model-reasoning-map"
                value={mapText}
                disabled={disabled}
                spellCheck={false}
                placeholder={reasoningMapPlaceholder(modelId, picked)}
                aria-invalid={(problem !== null && mapText.trim().length > 0) || undefined}
                onChange={(e) => setMap(e.target.value)}
                className="min-h-[86px] font-mono text-xs"
              />
            )}
          </FormField>
          {mapText.trim().length > 0 && (
            <Button type="button" size="xs" variant="link" className="self-start p-0" disabled={disabled} data-testid="model-reasoning-reset-map" onClick={() => setMap('')}>
              恢复推荐映射
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
