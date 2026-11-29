import { useState } from 'react';
import { CheckCircle2Icon, ChevronRightIcon, CircleQuestionMarkIcon, XCircleIcon } from 'lucide-react';
import {
  INQUIRE_CUSTOM_ANSWER_PREFIX,
  INQUIRE_SKIPPED_ANSWER,
  isCustomAnswer,
  parseInquireAnswers,
  type InquireQuestion,
} from '@wayang-ai/protocol';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { cn } from '@/renderer/shared/lib/cn';
import type { PairedTool } from './paired-tool';

/**
 * 时间线里的「问与答」——不再是一条折叠的工具行：
 * - `ask_user_question`（controller 问用户）：一张可读的卡，每题一行「问 → 答」，
 *   跳过的标「已跳过」；
 * - `respond_inquiry`（controller 回答 worker 的 ask_question）：「已答复 <worker>」，
 *   展开能看到 worker 的问题和给它的答复。
 */

/** Tools that ask the user: the current name plus the pre-rename one old sessions carry. */
const ASK_USER_TOOLS = new Set(['ask_user_question', 'inquire']);

export function isAskUserTool(toolName: string): boolean {
  return ASK_USER_TOOLS.has(toolName);
}

/** The controller answering a worker's ask_question. */
export function isWorkerAnswerTool(toolName: string): boolean {
  return toolName === 'respond_inquiry';
}

export interface AskRecordPair {
  question: string;
  answer: string;
  skipped: boolean;
}

export interface AskRecord {
  pairs: AskRecordPair[];
  /** The user has not finished answering yet (the panel is up). */
  pending: boolean;
}

function parseJson(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isQuestion(value: unknown): value is InquireQuestion {
  return typeof value === 'object' && value !== null && typeof (value as { message?: unknown }).message === 'string';
}

/** What the user actually typed behind an "Other" pick — the prefix is bookkeeping, not part of the answer. */
export function displayAnswer(answer: string): string {
  return isCustomAnswer(answer) ? answer.slice(INQUIRE_CUSTOM_ANSWER_PREFIX.length) : answer;
}

/**
 * Markdown markers → plain text for the compact Q/A card (the panel renders
 * Markdown; a 12px two-column card cannot). Conservative on purpose: bold,
 * inline code, headings and links only — no italics rule, because `_…_`
 * also matches identifiers such as `ask_user_question`.
 */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}

/**
 * Read an ask_user_question call and its result into Q/A pairs. Accepts the
 * current shape (`{ questions: […] }` + JSON result) and the legacy
 * single-question `inquire` shape. Null when the arguments are not a question.
 */
export function parseAskRecord(callArgs?: string, resultText?: string): AskRecord | null {
  const args = parseJson(callArgs) as { questions?: unknown; message?: unknown } | undefined;
  if (!args || typeof args !== 'object') return null;
  const pending = resultText === undefined;

  if (Array.isArray(args.questions)) {
    const questions = args.questions.filter(isQuestion);
    const answers = pending ? [] : (parseInquireAnswers(resultText ?? '') ?? []);
    return {
      pending,
      pairs: questions.map((question, i) => {
        const answer = answers[i]?.answer;
        // A skipped question has no answer to show — the marker itself stays out of the record.
        const skipped = !pending && answer === INQUIRE_SKIPPED_ANSWER;
        return { question: plainText(question.message), answer: skipped ? '' : plainText(displayAnswer(answer ?? '')), skipped };
      }),
    };
  }

  // Legacy single-question call (sessions written before questions became a list).
  if (typeof args.message !== 'string') return null;
  const skipped = !pending && resultText === INQUIRE_SKIPPED_ANSWER;
  return {
    pending,
    pairs: [{ question: plainText(args.message), answer: skipped ? '' : plainText(displayAnswer(resultText ?? '')), skipped }],
  };
}

/** The worker question a respond_inquiry call answers, looked up by inquiryId (ChatArea builds the map). */
export interface WorkerInquiryRef {
  inquiryId: string;
  question: string;
  context?: string;
  taskTitle?: string;
  workerType?: string;
  emoji?: string;
}

/** inquiryId / answer of a respond_inquiry call, as far as they are well-formed. */
export function parseWorkerAnswer(callArgs?: string): { inquiryId?: string; answer?: string } {
  const args = parseJson(callArgs) as { inquiryId?: unknown; answer?: unknown } | undefined;
  return {
    inquiryId: typeof args?.inquiryId === 'string' ? args.inquiryId : undefined,
    answer: typeof args?.answer === 'string' ? args.answer : undefined,
  };
}

/** Short handle of an inquiry id, matching the "#xxxx" the question row shows. */
export const shortInquiryId = (id: string): string => `#${id.slice(-4)}`;

/**
 * controller 问用户的记录：默认收起成一行「向用户提问 · n 题已回答，m 题跳过」，
 * 点开看每题一行的「问 → 答」（与工具行、「已答复」行同一个套路）。
 */
export function AskRecordItem({ tool }: { tool: PairedTool }) {
  const [open, setOpen] = useState(false);
  const record = parseAskRecord(tool.callArgs, tool.resultText);
  const waiting = record?.pending ?? tool.status === 'loading';
  const answered = record?.pairs.filter((pair) => !pair.skipped).length ?? 0;
  const skipped = record?.pairs.length ? record.pairs.length - answered : 0;
  const pairs = record?.pairs ?? [];
  const hasDetail = pairs.length > 0;

  return (
    <div className="flex flex-col">
      <button
        type="button"
        data-testid="ask-record"
        data-state={open ? 'open' : 'closed'}
        aria-expanded={open}
        onClick={() => hasDetail && setOpen((v) => !v)}
        className={cn(
          // 负外边距抵消 hover 胶囊的 padding（同 ToolCallItem）。
          '-mx-2 inline-flex h-6 max-w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted',
        )}
      >
        {waiting ? (
          <CircleQuestionMarkIcon className="size-3 shrink-0 text-sky" />
        ) : (
          <CheckCircle2Icon className="size-3 shrink-0 text-success" />
        )}
        <span className="shrink-0 font-medium text-foreground">向用户提问</span>
        <span data-testid="ask-record-status" className="truncate">
          {waiting ? '等待回答…' : `${answered} 题已回答${skipped > 0 ? `，${skipped} 题跳过` : ''}`}
        </span>
        {hasDetail && (
          <ChevronRightIcon
            className={cn('ml-auto size-3 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-90')}
          />
        )}
      </button>
      <Collapse open={open}>
        <div className="mb-2 mt-1 flex flex-col gap-2 rounded-md border border-border bg-muted/50 p-3 text-xs">
          {pairs.map((pair, i) => (
            <div key={i} data-testid="ask-record-row" className="grid grid-cols-[16px_1fr] gap-x-2 gap-y-0.5">
              <span className="text-muted-foreground">问</span>
              <span className="whitespace-pre-wrap break-words text-foreground">{pair.question}</span>
              {pair.skipped ? (
                <>
                  <span className="text-muted-foreground">答</span>
                  <span data-testid="ask-record-skipped" className="text-muted-foreground">
                    已跳过
                  </span>
                </>
              ) : (
                pair.answer && (
                  <>
                    <span className="text-muted-foreground">答</span>
                    <span className="whitespace-pre-wrap break-words text-foreground">{pair.answer}</span>
                  </>
                )
              )}
            </div>
          ))}
        </div>
      </Collapse>
    </div>
  );
}

/** controller 回答 worker 提问的记录：「已答复 <worker>」，展开看问题和答复。 */
export function WorkerAnswerItem({ tool, inquiry }: { tool: PairedTool; inquiry?: WorkerInquiryRef }) {
  const [open, setOpen] = useState(false);
  const { inquiryId, answer } = parseWorkerAnswer(tool.callArgs);
  const waiting = tool.status === 'loading';
  const ok = tool.status !== 'error';
  const hasDetail = Boolean(answer || inquiry?.question || tool.resultText);

  return (
    <div className="flex flex-col">
      <button
        type="button"
        data-testid="worker-answer"
        onClick={() => hasDetail && setOpen((v) => !v)}
        className={cn(
          // 负外边距抵消 hover 胶囊的 padding（同 ToolCallItem）。
          '-mx-2 inline-flex h-6 max-w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs transition-colors hover:bg-muted',
          ok ? 'text-muted-foreground' : 'text-destructive',
        )}
      >
        {waiting && <CircleQuestionMarkIcon className="size-3 shrink-0 text-sky" />}
        {!waiting && ok && <CheckCircle2Icon className="size-3 shrink-0 text-success" />}
        {!ok && <XCircleIcon className="size-3 shrink-0 text-destructive" />}
        <span className="shrink-0 font-medium text-foreground">{waiting ? '答复 worker 提问' : ok ? '已答复 worker 提问' : '答复 worker 提问失败'}</span>
        {inquiry?.emoji && <span aria-hidden>{inquiry.emoji}</span>}
        {inquiry?.taskTitle && <span className="min-w-0 truncate text-foreground">{inquiry.taskTitle}</span>}
        {(inquiryId || inquiry) && (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground/80">
            {shortInquiryId(inquiryId ?? inquiry!.inquiryId)}
          </span>
        )}
        {hasDetail && (
          <ChevronRightIcon
            className={cn('size-3 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-90')}
          />
        )}
      </button>
      <Collapse open={open}>
        <div className="mb-2 mt-1 flex flex-col gap-2 rounded-md border border-border bg-muted/50 p-3 text-xs">
          {inquiry?.question && (
            <div>
              <div className="mb-1 font-medium text-muted-foreground">worker 的问题</div>
              <p className="m-0 whitespace-pre-wrap break-words leading-relaxed text-foreground">{inquiry.question}</p>
            </div>
          )}
          {inquiry?.context && (
            <div>
              <div className="mb-1 font-medium text-muted-foreground">背景</div>
              <p className="m-0 whitespace-pre-wrap break-words leading-relaxed text-muted-foreground">{inquiry.context}</p>
            </div>
          )}
          {answer && (
            <div>
              <div className="mb-1 font-medium text-muted-foreground">{ok ? '给 worker 的答复' : '答复'}</div>
              <p className={cn('m-0 whitespace-pre-wrap break-words leading-relaxed', ok ? 'text-foreground' : 'text-muted-foreground')}>{answer}</p>
            </div>
          )}
          {tool.isError && tool.resultText && (
            <p className="m-0 whitespace-pre-wrap break-words leading-relaxed text-destructive">{tool.resultText}</p>
          )}
        </div>
      </Collapse>
    </div>
  );
}
