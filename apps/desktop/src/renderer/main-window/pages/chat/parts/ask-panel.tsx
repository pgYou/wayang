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
  /** The pending ask_user_question call. */
  pending: PendingInquiry;
  /** Called once per question, in order, when the last one is answered or the panel is closed. */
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
 * 一次调用里的多道题逐题显示。右上角是进度和关闭；关闭 = 已答的照送、剩余全部跳过。
 * 选项竖排、一整行一个，select 的最后一项固定是「其他（自行输入）」。
 * 答案先暂存在本地，答完最后一题才一次性按序送出：core 的 resolveInquiry 只进不退，
 * 送出即不可改，所以「上一步」回改只能在送出前提供。
 * 面板高度和 Composer 走同一套测量（useComposerHeight）：对话列表底部留白据此算。
 */
export function AskPanel({ pending, onAnswer }: AskPanelProps) {
  const { questions } = pending;
  const total = questions.length;
  const [answers, setAnswers] = useState<string[]>([]);
  // 换题全由本地驱动：送出前 pending.index 一直是 0，面板随 pendingInquiry 置 null 卸载，新一轮自然从 0 起。
  // 注意：answers / viewIndex 这些本地态的重置全靠组件随 pendingInquiry 置 null 卸载再重挂，
  // 前提是 core 顺序调用 ask_user_question——同一批并行两次 ask 不会走卸载，本地态会残留到下一轮。
  const [viewIndex, setViewIndex] = useState(0);
  // ref 回调：面板渲染出来就 observe，卸下就 disconnect（question 为空时不渲染，ref 收到 null）。
  const panelHeightRef = useComposerHeight();
  const question = questions[viewIndex];
  if (!question) return null;

  const send = (final: string[]): void => {
    // 送出闩锁：先把视图推到题外（questions[viewIndex] 为 undefined → 面板 return null），
    // 不等 pendingInquiry 置 null 卸载就立即收起，末题答完后的连点（跳过 / 关闭 / 选项）不会再触发 onAnswer。
    // final 在调用前已算好，闩锁不改变送出内容。
    setViewIndex(total);
    for (const answer of final) onAnswer(answer);
  };
  // 答完最后一题才送：此前都只是改本地暂存（重答即覆盖）。
  const answerLocal = (answer: string): void => {
    const next = [...answers];
    next[viewIndex] = answer;
    if (viewIndex + 1 < total) {
      setAnswers(next);
      setViewIndex(viewIndex + 1);
      return;
    }
    send(next);
  };
  // controller 要收齐每题一条才 settle：没答的（含当前题）补 [SKIPPED]。
  const skipRest = (): void => {
    send(questions.map((_, i) => answers[i] ?? INQUIRE_SKIPPED_ANSWER));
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
            {viewIndex + 1}/{total}
          </span>
          <IconButton label="跳过剩余问题并关闭" data-testid="ask-close" className="ml-auto" onClick={skipRest}>
            <XIcon />
          </IconButton>
        </div>
        {/* 换题即重挂：输入态、焦点都不跨题残留。 */}
        <AskQuestion
          key={viewIndex}
          question={question}
          onAnswer={answerLocal}
          onSkip={() => answerLocal(INQUIRE_SKIPPED_ANSWER)}
          onBack={viewIndex > 0 ? () => setViewIndex(viewIndex - 1) : undefined}
        />
      </div>
    </div>
  );
}

function AskQuestion({
  question,
  onAnswer,
  onSkip,
  onBack,
}: {
  question: InquireQuestion;
  onAnswer: (answer: string) => void;
  onSkip: () => void;
  /** Only from the second question on — there is nothing to go back to on the first. */
  onBack?: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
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

      <div className="flex items-center gap-2">
        {onBack && (
          <Button variant="ghost" size="sm" data-testid="ask-back" onClick={onBack}>
            上一步
          </Button>
        )}
        <Button variant="ghost" size="sm" data-testid="ask-skip" onClick={onSkip}>
          跳过
        </Button>
      </div>
    </div>
  );
}

/** 一竖排选项行：点一行即作答；`default` 指向的那行用灰底标出。 */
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
          data-testid="ask-option"
          data-option={value}
          data-default={i === defaultIndex ? 'true' : undefined}
          // Button 基类是 h-8 + whitespace-nowrap，长选项会画出边框外：行高随文案走，min-h-8 守住单行高度
          //（py-1 在 4px 网格上；.5 档被 ui-discipline 测试禁掉）。
          // default 那行只用灰底标出（实心主色在一竖排选项里太重）。
          className={cn(
            'h-auto min-h-8 w-full justify-start px-3 py-1 text-left font-normal whitespace-normal break-words',
            i === defaultIndex && 'bg-grey-2 hover:bg-grey-3',
          )}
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
  const [draft, setDraft] = useState('');
  // 答案带 [Other] 前缀回给 controller，好和预设项的选中区分开。
  const submitOther = (): void => {
    const trimmed = draft.trim();
    if (trimmed) onAnswer(formatCustomAnswer(trimmed));
  };
  // 与 FreeInput 同一习惯（Enter 提交、Shift+Enter 换行、组字中不提交）。
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submitOther();
  };

  const choices = buildSelectChoices(question.options ?? [], question.allowOther);
  const presetDefault = isOtherChoice(choices[defaultIndexAmong(choices, question.default)])
    ? undefined
    : question.default;
  return (
    <div className="flex flex-col gap-2">
      <OptionList values={choices} defaultValue={presetDefault} onPick={(choice) => (isOtherChoice(choice) ? setOther((open) => !open) : onAnswer(choice))}>
        {(choice) => choice}
      </OptionList>
      {/* 「其他」固定是最后一行：输入框紧跟列表即紧跟该行，其余选项保持可见可点。 */}
      {other && (
        <div className="flex items-end gap-2">
          <Textarea
            data-testid="ask-input"
            autoFocus
            value={draft}
            placeholder="输入你的回答…"
            aria-label={INQUIRE_OTHER_OPTION}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <Button data-testid="ask-other-submit" className="h-9" onClick={submitOther} disabled={!draft.trim()}>
            确认
          </Button>
        </div>
      )}
    </div>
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
