import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { XIcon } from 'lucide-react';
import {
  INQUIRE_OTHER_OPTION,
  INQUIRE_SKIPPED_ANSWER,
  buildSelectChoices,
  formatCustomAnswer,
  isOtherChoice,
  type InquireQuestion,
  type PendingInquiry,
} from '@wayang-ai/protocol';
import { Badge } from '@/renderer/shared/components/ui/badge';
import { Button } from '@/renderer/shared/components/ui/button';
import { IconButton } from '@/renderer/shared/components/ui/icon-button';
import { Textarea } from '@/renderer/shared/components/ui/textarea';
import { cn } from '@/renderer/shared/lib/cn';
import { MarkdownContent } from '../markdown/markdown-content';
import { useComposerHeight } from './use-composer-height';

interface AskPanelProps {
  /** The pending ask_user_question call; the question on screen is `questions[index]`. */
  pending: PendingInquiry;
  /** One answer for the question on screen — typed, picked, or `[SKIPPED]`. */
  onAnswer: (answer: string) => void;
}

/**
 * confirm 的两个选项：界面写「是 / 否」，回给 controller 的是 Yes / No——与终端版
 * 和 `default` 的约定（"Yes" / "No"）同一套写法。
 */
const CONFIRM_CHOICES = [
  { label: '是', value: 'Yes' },
  { label: '否', value: 'No' },
];

/** `default` 指向的是哪一项（confirm 与 select 同一规则；没写或对不上就是第一项）。 */
function defaultIndexAmong(values: string[], defaultValue: string | undefined): number {
  const found = values.findIndex((value) => value === defaultValue);
  return found >= 0 ? found : 0;
}

/**
 * ask_user_question 的回答面板：占输入栏的位置（fixed 在 sender 区域，不受滚动影响），
 * 一次调用里的多道题逐题显示。右上角是进度和关闭；关闭 = 剩下的题全部跳过。
 * 选项竖排、一整行一个，select 的最后一项固定是「其他（自行输入）」。
 * 面板高度和 Composer 走同一套测量（useComposerHeight）：对话列表底部留白据此算。
 */
export function AskPanel({ pending, onAnswer }: AskPanelProps) {
  const question = pending.questions[pending.index];
  const total = pending.questions.length;
  // ref 回调：面板渲染出来就 observe，卸下就 disconnect（question 为空时不渲染，ref 收到 null）。
  const panelHeightRef = useComposerHeight();
  if (!question) return null;

  // 关闭 = 剩下的题（含当前这题）全部跳过。答案一题一送、按顺序到达。
  const skipRest = (): void => {
    for (let i = pending.index; i < total; i += 1) onAnswer(INQUIRE_SKIPPED_ANSWER);
  };

  return (
    // 与 Composer 同一个浮层容器（居中限宽 + 底距 + 点击穿透）。
    <div className="pointer-events-none flex h-full justify-center px-11 pb-4">
      <div
        ref={panelHeightRef}
        data-testid="ask-panel"
        className="wayang-composer-float--raised pointer-events-auto flex w-full max-w-240 flex-col gap-3 rounded-xl border border-border bg-background p-4"
      >
        <div className="flex items-center gap-2">
          <Badge>需要你回答</Badge>
          <span data-testid="ask-progress" className="font-mono text-xs text-muted-foreground">
            {pending.index + 1}/{total}
          </span>
          <IconButton label="跳过剩余问题并关闭" data-testid="ask-close" className="ml-auto" onClick={skipRest}>
            <XIcon />
          </IconButton>
        </div>
        {/* 换题即重挂：输入态、焦点都不跨题残留。 */}
        <AskQuestion key={pending.index} question={question} onAnswer={onAnswer} onSkip={() => onAnswer(INQUIRE_SKIPPED_ANSWER)} />
      </div>
    </div>
  );
}

function AskQuestion({ question, onAnswer, onSkip }: { question: InquireQuestion; onAnswer: (answer: string) => void; onSkip: () => void }) {
  // Esc 跳过当前题：焦点落在面板里任意控件上时都生效。
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    onSkip();
  };

  return (
    <div className="flex flex-col gap-3" onKeyDown={onKeyDown}>
      {/* controller 写的问题里常有加粗、代码、列表，按 Markdown 渲染。 */}
      <div data-testid="ask-question" className="text-sm">
        <MarkdownContent content={question.message} />
      </div>

      {question.type === 'confirm' && (
        <OptionList values={CONFIRM_CHOICES.map((choice) => choice.value)} defaultValue={question.default} onPick={onAnswer}>
          {(value) => CONFIRM_CHOICES.find((choice) => choice.value === value)?.label}
        </OptionList>
      )}
      {question.type === 'select' && <SelectChoices question={question} onAnswer={onAnswer} />}
      {question.type === 'text' && <FreeInput submit={onAnswer} initial={question.default} />}

      <div>
        <Button variant="ghost" size="sm" data-testid="ask-skip" onClick={onSkip}>
          跳过
        </Button>
      </div>
    </div>
  );
}

/** 一竖排选项行：点一行即作答；`default` 指向的那行用灰底标出并获得焦点（Enter 即选）。 */
function OptionList({
  values,
  defaultValue,
  onPick,
  children,
}: {
  values: string[];
  defaultValue: string | undefined;
  onPick: (value: string) => void;
  children: (value: string) => ReactNode;
}) {
  const defaultIndex = defaultIndexAmong(values, defaultValue);
  return (
    <div role="group" aria-label="选项" className="flex flex-col gap-2">
      {values.map((value, i) => (
        <Button
          key={value}
          variant="outline"
          autoFocus={i === defaultIndex}
          data-testid="ask-option"
          data-option={value}
          data-default={i === defaultIndex ? 'true' : undefined}
          // default 那行只用灰底标出（实心主色在一竖排选项里太重）；Enter 即选靠的是焦点。
          className={cn('h-8 w-full justify-start px-3 font-normal', i === defaultIndex && 'bg-grey-2 hover:bg-grey-3')}
          onClick={() => onPick(value)}
        >
          {children(value)}
        </Button>
      ))}
    </div>
  );
}

function SelectChoices({ question, onAnswer }: { question: InquireQuestion; onAnswer: (answer: string) => void }) {
  const [other, setOther] = useState(false);
  // 「其他」被选中：原地换成输入框，答案带 [Other] 前缀回给 controller。
  if (other) return <FreeInput label={INQUIRE_OTHER_OPTION} submit={(text) => onAnswer(formatCustomAnswer(text))} />;

  const choices = buildSelectChoices(question.options ?? [], question.allowOther);
  const presetDefault = isOtherChoice(choices[defaultIndexAmong(choices, question.default)])
    ? undefined
    : question.default;
  return (
    <OptionList values={choices} defaultValue={presetDefault} onPick={(choice) => (isOtherChoice(choice) ? setOther(true) : onAnswer(choice))}>
      {(choice) => choice}
    </OptionList>
  );
}

/** 自由输入：Enter 提交、Shift+Enter 换行（与输入栏同一习惯）；输入法组字时的 Enter 不提交。 */
function FreeInput({ submit, initial, label }: { submit: (text: string) => void; initial?: string; label?: string }) {
  const [text, setText] = useState(initial ?? '');
  const send = (): void => {
    const trimmed = text.trim();
    if (trimmed) submit(trimmed);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };

  return (
    <div className="flex flex-col gap-2">
      {label && <span className="text-xs text-muted-foreground">{label}</span>}
      {/* 底边对齐：按钮和输入框的一行等高（36px，Textarea 的 min-h-9），输入框长高时
          按钮跟着最后一行走。 */}
      <div className="flex items-end gap-2">
        <Textarea
          data-testid="ask-input"
          autoFocus
          value={text}
          placeholder="输入你的回答…"
          aria-label={label ?? '回答'}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <Button data-testid="ask-submit" className="h-9" onClick={send} disabled={!text.trim()}>
          回答
        </Button>
      </div>
    </div>
  );
}
