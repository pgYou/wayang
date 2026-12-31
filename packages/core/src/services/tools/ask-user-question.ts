import { z } from 'zod';
import { INQUIRE_MAX_QUESTIONS, INQUIRE_SKIPPED_ANSWER, formatInquireAnswers, type InquireQuestion } from '@wayang-ai/protocol';
import { defineTool } from './common';
import { controllerExecute, success } from './controller-result';

const questionSchema = z.object({
  message: z
    .string()
    .describe('Question to ask the user. Self-contained: say what you are working on and what you need decided'),
  type: z
    .enum(['confirm', 'select', 'text'])
    .describe('Question type: "confirm" for yes/no, "select" for choosing from options, "text" for free-form input'),
  options: z
    .array(z.string())
    .optional()
    .describe('Available choices (required for "select" type). Provide 2-5 clear preset options — an "Other" choice for free-form input is appended automatically'),
  default: z
    .string()
    .optional()
    .describe('Default value or pre-selected option'),
  allowOther: z
    .boolean()
    .optional()
    .describe('"select" only: append an "Other" choice letting the user type a custom answer (default true). Set false to restrict answers to the preset options'),
});

/**
 * `ask_user_question`: the controller asks the user 1–5 structured questions in
 * one call. They are shown one at a time; the user answers, skips, or dismisses
 * the rest, and the call returns every question paired with its answer.
 */
export function askUserQuestionTool(deps: { inquire: (questions: InquireQuestion[]) => Promise<string[]> }) {
  return defineTool({
    description:
      'Ask the user one or more structured questions and wait for their answers. Use this to clarify ambiguous requests, confirm an approach, or let the user choose between options. ' +
      'The tool blocks until the user has answered, skipped, or dismissed every question. ' +
      `Batch related questions into ONE call (up to ${INQUIRE_MAX_QUESTIONS}) instead of asking one at a time. ` +
      'Each question must be self-contained — the user may have looked away: say what you are working on and what you need decided. ' +
      'For "select" questions an "Other" choice is appended automatically so the user can always answer outside the preset options — do not add your own catch-all option. ' +
      'Answers typed via "Other" come back prefixed with "[Other] ". ' +
      `A question the user skipped comes back as "${INQUIRE_SKIPPED_ANSWER}": decide it yourself with a safe, sensible default and do not ask again. ` +
      'The result is a JSON list of {question, answer}.',
    parameters: z.object({
      questions: z
        .array(questionSchema)
        .min(1)
        .max(INQUIRE_MAX_QUESTIONS)
        .describe('The questions, shown to the user one at a time in this order'),
    }),
    execute: controllerExecute('ask_user_question', async ({ questions }) => {
      return success(formatInquireAnswers(questions, await deps.inquire(questions)));
    }),
  });
}
