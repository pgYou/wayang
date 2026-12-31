import { useRowExpansion } from '../use-row-expansion';
import { CheckCircle2Icon, CircleQuestionMarkIcon } from 'lucide-react';
import {
  INQUIRE_CUSTOM_ANSWER_PREFIX,
  INQUIRE_SKIPPED_ANSWER,
  isCustomAnswer,
  parseInquireAnswers,
  type InquireQuestion,
} from '@wayang-ai/protocol';
import { Collapse } from '@/renderer/shared/components/ui/collapse';
import { LINE_BUTTON_CLASS, LineCard, LineChevron } from './line-parts';
import type { PairedTool } from './paired-tool';

/**
 * controller 问用户（`ask_user_question`）的记录——不再是一条折叠的工具行：
 * 一张可读的卡，每题一行「问 → 答」，跳过的标「已跳过」。
 *
 * worker ⇄ controller 的成对事件（提问 / 权限申请 ⇄ 回应）在 paired-events。
 */

/** Tools that ask the user: the current name plus the pre-rename one old sessions carry. */
const ASK_USER_TOOLS = new Set(['ask_user_question', 'inquire']);

export function isAskUserTool(toolName: string): boolean {
  return ASK_USER_TOOLS.has(toolName);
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

/**
 * controller 问用户的记录：默认收起成一行「向用户提问 · n 题已回答，m 题跳过」，
 * 点开看每题一行的「问 → 答」（与工具行、「已答复」行同一个套路）。
 */
export function AskRecordItem({ tool }: { tool: PairedTool }) {
  const [open, setOpen] = useRowExpansion(tool.id);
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
        className={LINE_BUTTON_CLASS}
      >
        {waiting ? (
          <CircleQuestionMarkIcon className="size-3 shrink-0 text-sky" />
        ) : (
          <CheckCircle2Icon className="size-3 shrink-0 text-success" />
        )}
        <span className="shrink-0 font-medium text-foreground">向用户提问</span>
        <span data-testid="ask-record-status" className="min-w-0 truncate">
          {waiting ? '等待回答…' : `${answered} 题已回答${skipped > 0 ? `，${skipped} 题跳过` : ''}`}
        </span>
        {hasDetail && <LineChevron open={open} />}
      </button>
      <Collapse open={open}>
        <LineCard>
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
        </LineCard>
      </Collapse>
    </div>
  );
}
