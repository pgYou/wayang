import { useEffect, useRef, useState } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { isReasoningEffort, type ReasoningEffort } from '@wayang-ai/protocol';
import { Input } from '@/renderer/shared/components/ui/input';
import { Button } from '@/renderer/shared/components/ui/button';
import { Textarea } from '@/renderer/shared/components/ui/textarea';
import { cn } from '@/renderer/shared/lib/cn';
import { effectiveLevels, reasoningFormProblem, reasoningMapPlaceholder, syncReasoningMapText, toggleLevel } from '@/renderer/shared/lib/reasoning-form';
import { FormField } from './form-field';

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
  const selected = effectiveLevels(modelId, picked);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const removed = useRef(new Map<string, string>());
  useEffect(() => {
    setDraft('');
    setError('');
    removed.current.clear();
  }, [modelId]);
  const dragging = useRef<number | null>(null);
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= selected.length) return;
    const levels = [...selected];
    levels.splice(to, 0, ...levels.splice(from, 1));
    onChange({ reasoningLevels: levels, reasoningMap: mapText });
  };
  const recommended = effectiveLevels(modelId, undefined);
  const manual = picked !== undefined;

  const choose = (level: ReasoningEffort, on: boolean): void => {
    const levels = toggleLevel(modelId, picked, level, on);
    if (!on) removed.current.set(level, mapText);
    const previous = removed.current.get(level);
    const mapping = syncReasoningMapText(mapText, level, on, previous);
    onChange({ reasoningLevels: levels, reasoningMap: mapping });
  };
  const add = () => {
    const level = draft.trim();
    if (!level) return;
    if (!isReasoningEffort(level)) return setError('请输入有效的档位名称');
    if (selected.includes(level)) return setError('已存在同名档位');
    choose(level, true);
    setDraft('');
    setError('');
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
        onClick={(event) => {
          setOpen(!shown);
          const button = event.currentTarget;
          if (!shown) requestAnimationFrame(() => button.scrollIntoView?.({ block: 'start' }));
        }}
      >
        <ChevronRightIcon className={cn('size-3 text-muted-foreground transition-transform', shown && 'rotate-90')} />
        高级配置
      </Button>
      {shown && (
        <div className="flex flex-col gap-3 rounded-lg border border-border p-3" data-testid="model-reasoning-body">
          <FormField label="可选推理档位" help="输入档位名后按回车添加。拖动标签或聚焦后按 Alt + 左右方向键调整 Agent 下拉列表的顺序。">
            {(id) => (
              <div className="flex flex-wrap items-center gap-2">
                {selected.map((level, index) => (
                  <Button key={level} type="button" size="xs" variant="outline" disabled={disabled}
                    data-testid={`model-reasoning-level-${level}`} aria-label={`删除档位 ${level}`}
                    draggable onDragStart={() => { dragging.current = index; }}
                    onDragEnd={() => { dragging.current = null; }}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (dragging.current !== null) move(dragging.current, index);
                    }}
                    onKeyDown={(event) => {
                      if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                      event.preventDefault();
                      move(index, index + (event.key === 'ArrowLeft' ? -1 : 1));
                    }}
                    onClick={() => choose(level, false)}>
                    <span className="max-w-48 truncate">{level}</span> ×
                  </Button>
                ))}
                <Input id={id} data-testid="model-reasoning-add" disabled={disabled} value={draft}
                  placeholder="输入档位，回车添加" className="min-w-36 flex-1"
                  onChange={(event) => { setDraft(event.target.value); setError(''); }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    add();
                  }} />
              </div>
            )}
          </FormField>
          {error && <p className="text-xs text-destructive">{error}</p>}
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span data-testid="model-reasoning-levels-source">
              {manual ? '手动设置' : recommended.length ? '来自内置推荐' : '未设置，可添加厂商支持的档位'}
            </span>
            {manual && <Button type="button" size="xs" variant="link" disabled={disabled}
              data-testid="model-reasoning-reset-levels" onClick={() => {
                removed.current.clear();
                onChange({ reasoningLevels: undefined, reasoningMap: '' });
              }}>恢复预设</Button>}
          </div>
          <FormField label="推理参数映射" help="每个档位对应一组发送给模型服务的 JSON 字段。留空使用预设，没有预设时发送 reasoning_effort。">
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
          <div className="flex items-center gap-4 [&_[data-variant=link]]:h-auto [&_[data-variant=link]]:p-0 [&_[data-variant=link]]:text-xs">
            <Button asChild size="xs" variant="link">
              <a href="https://github.com/pgYou/wayang/blob/main/docs/guide/reasoning.md">查看填写示例</a>
            </Button>
            {!mapText.trim() && selected.length > 0 && (
              <Button type="button" size="xs" variant="link" disabled={disabled}
                onClick={() => setMap(reasoningMapPlaceholder(modelId, picked))}>填入映射示例</Button>
            )}
            {mapText.trim().length > 0 && (
              <Button type="button" size="xs" variant="link" className="p-0" disabled={disabled} data-testid="model-reasoning-reset-map" onClick={() => setMap('')}>
                恢复推荐映射
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
