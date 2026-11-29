/** Structured question for controller-to-user clarification. */
export interface InquireQuestion {
  message: string;
  type: 'confirm' | 'select' | 'text';
  options?: string[];
  default?: string;
  /**
   * "select" only: append an "Other" choice that lets the user type a
   * free-form answer instead of picking a preset option. Defaults to true.
   */
  allowOther?: boolean;
}

/** Label of the free-input choice auto-appended to select options. */
export const INQUIRE_OTHER_OPTION = '其他（自行输入）';

/** Prefix marking an inquire answer the user typed via the "Other" choice. */
export const INQUIRE_CUSTOM_ANSWER_PREFIX = '[Other] ';

/**
 * Choices rendered for a select inquiry: the preset options plus the
 * auto-appended "Other" escape (omitted when allowOther is false).
 */
export function buildSelectChoices(options: string[], allowOther?: boolean): string[] {
  return allowOther === false ? options : [...options, INQUIRE_OTHER_OPTION];
}

/** Whether a rendered choice is the auto-appended "Other" row. */
export function isOtherChoice(choice: string): boolean {
  return choice === INQUIRE_OTHER_OPTION;
}

/**
 * Mark a free-form answer typed via "Other" so the controller can tell it
 * apart from a preset-option pick.
 */
export function formatCustomAnswer(text: string): string {
  return `${INQUIRE_CUSTOM_ANSWER_PREFIX}${text}`;
}

/** Whether an inquire answer is custom "Other" input rather than a preset option. */
export function isCustomAnswer(answer: string): boolean {
  return answer.startsWith(INQUIRE_CUSTOM_ANSWER_PREFIX);
}

/** Answer recorded for a question the user skipped or dismissed with the close button. */
export const INQUIRE_SKIPPED_ANSWER = '[SKIPPED]';

/** Upper bound on the questions one ask_user_question call may carry. */
export const INQUIRE_MAX_QUESTIONS = 5;

/**
 * A pending ask_user_question call: every question it asked, plus the one the
 * user is answering right now. Earlier questions are already answered or
 * skipped; the call settles when the last one is.
 */
export interface PendingInquiry {
  questions: InquireQuestion[];
  /** Index into `questions` of the question on screen. */
  index: number;
}

/** One question paired with the user's answer (a skipped one carries INQUIRE_SKIPPED_ANSWER). */
export interface InquireAnswer {
  question: string;
  answer: string;
}

/**
 * Shape check for a value arriving on the state channel. Runtime state is
 * persisted, so a session written before questions became a list can still
 * carry the old single-question object — that is not a pending inquiry.
 */
export function isPendingInquiry(value: unknown): value is PendingInquiry {
  if (typeof value !== 'object' || value === null) return false;
  const { questions, index } = value as { questions?: unknown; index?: unknown };
  return (
    Array.isArray(questions) &&
    questions.length > 0 &&
    typeof index === 'number' &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < questions.length
  );
}

/** Tool result of ask_user_question: each question paired with its answer, as JSON. */
export function formatInquireAnswers(questions: InquireQuestion[], answers: string[]): string {
  return JSON.stringify(
    questions.map((question, i) => ({ question: question.message, answer: answers[i] ?? INQUIRE_SKIPPED_ANSWER })),
  );
}

/** Read an ask_user_question result back into Q/A pairs; null when it does not have that shape. */
export function parseInquireAnswers(result: string): InquireAnswer[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const pairs: InquireAnswer[] = [];
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) return null;
    const { question, answer } = item as { question?: unknown; answer?: unknown };
    if (typeof question !== 'string' || typeof answer !== 'string') return null;
    pairs.push({ question, answer });
  }
  return pairs;
}
