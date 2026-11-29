import { describe, it, expect } from 'vitest';
import { INQUIRE_MAX_QUESTIONS, INQUIRE_SKIPPED_ANSWER, parseInquireAnswers } from '@wayang-ai/protocol';
import { askUserQuestionTool } from '@/services/tools/ask-user-question';

/** Run a tool the way the SDK does: zod validates the args, then execute runs. */
async function exec(toolObj: any, args: any): Promise<string> {
  const parsed = toolObj.inputSchema.safeParse(args);
  if (!parsed.success) throw parsed.error;
  return toolObj.execute(parsed.data);
}

const select = { message: 'Choose one', type: 'select', options: ['A', 'B', 'C'] };

describe('askUserQuestionTool', () => {
  it('passes the whole question list through and pairs every answer with its question', async () => {
    const tool = askUserQuestionTool({
      inquire: async (questions) => {
        expect(questions).toEqual([
          { message: 'Proceed?', type: 'confirm', default: 'No' },
          select,
          { message: 'Notes?', type: 'text' },
        ]);
        return ['Yes', 'B', INQUIRE_SKIPPED_ANSWER];
      },
    });
    const result = await exec(tool, {
      questions: [{ message: 'Proceed?', type: 'confirm', default: 'No' }, select, { message: 'Notes?', type: 'text' }],
    });
    expect(parseInquireAnswers(result)).toEqual([
      { question: 'Proceed?', answer: 'Yes' },
      { question: 'Choose one', answer: 'B' },
      { question: 'Notes?', answer: INQUIRE_SKIPPED_ANSWER },
    ]);
  });

  it('select questions carry options / default / allowOther untouched', async () => {
    const seen: unknown[] = [];
    const tool = askUserQuestionTool({ inquire: async (questions) => (seen.push(...questions), ['A']) });
    await exec(tool, { questions: [{ ...select, default: 'B', allowOther: false }] });
    expect(seen).toEqual([{ ...select, default: 'B', allowOther: false }]);
    // allowOther left out stays undefined — the host treats that as "append Other".
    await exec(tool, { questions: [{ ...select, options: ['A', 'B'] }] });
    expect(seen[1]).toEqual({ message: 'Choose one', type: 'select', options: ['A', 'B'] });
  });

  it('takes 1–5 questions per call — none, or more than five, is a validation error', async () => {
    const tool = askUserQuestionTool({ inquire: async () => ['a'] });
    await expect(exec(tool, { questions: [] })).rejects.toThrow();
    const six = Array.from({ length: INQUIRE_MAX_QUESTIONS + 1 }, (_, i) => ({ message: `Q${i}`, type: 'text' }));
    await expect(exec(tool, { questions: six })).rejects.toThrow();
    const five = six.slice(0, INQUIRE_MAX_QUESTIONS);
    const toolFive = askUserQuestionTool({ inquire: async (questions) => questions.map(() => 'ok') });
    expect(parseInquireAnswers(await exec(toolFive, { questions: five }))?.length).toBe(INQUIRE_MAX_QUESTIONS);
  });

  it('reports an unknown question type instead of passing it to the host', async () => {
    const tool = askUserQuestionTool({ inquire: async () => ['a'] });
    await expect(exec(tool, { questions: [{ message: 'Q', type: 'multiple-choice' }] })).rejects.toThrow();
  });

  it('should handle errors via safeExecute', async () => {
    const tool = askUserQuestionTool({
      inquire: async () => { throw new Error('User cancelled'); },
    });
    const result = await exec(tool, { questions: [{ message: 'test', type: 'text' }] });
    expect(result).toContain('[ERROR]');
    expect(result).toContain('User cancelled');
  });
});
