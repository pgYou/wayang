import { describe, it, expect } from 'vitest';
import {
  INQUIRE_MAX_QUESTIONS,
  INQUIRE_SKIPPED_ANSWER,
  formatInquireAnswers,
  isPendingInquiry,
  parseInquireAnswers,
  type InquireQuestion,
} from '../inquiry';

const q = (message: string): InquireQuestion => ({ message, type: 'text' });

describe('ask_user_question result encoding', () => {
  it('pairs every question with its answer, in order', () => {
    const questions = [q('Which framework?'), q('Proceed?')];
    const result = formatInquireAnswers(questions, ['react', 'Yes']);
    expect(parseInquireAnswers(result)).toEqual([
      { question: 'Which framework?', answer: 'react' },
      { question: 'Proceed?', answer: 'Yes' },
    ]);
  });

  it('a missing answer is reported as skipped, never as a hole', () => {
    const result = formatInquireAnswers([q('A'), q('B'), q('C')], ['a']);
    expect(parseInquireAnswers(result)?.map((pair) => pair.answer)).toEqual(['a', INQUIRE_SKIPPED_ANSWER, INQUIRE_SKIPPED_ANSWER]);
  });

  it('parse rejects anything that is not a list of {question, answer} strings', () => {
    expect(parseInquireAnswers('Yes')).toBeNull();
    expect(parseInquireAnswers('[{"question":"Q"}]')).toBeNull();
    expect(parseInquireAnswers('[{"question":"Q","answer":1}]')).toBeNull();
    expect(parseInquireAnswers('{"question":"Q","answer":"a"}')).toBeNull();
    // An empty list is a valid (if pointless) result, not an error.
    expect(parseInquireAnswers('[]')).toEqual([]);
  });

  it('caps one call at a handful of questions', () => {
    expect(INQUIRE_MAX_QUESTIONS).toBe(5);
  });
});

describe('isPendingInquiry', () => {
  it('accepts a list with an in-range index', () => {
    expect(isPendingInquiry({ questions: [q('A'), q('B')], index: 1 })).toBe(true);
  });

  it('rejects nothing-pending and the old single-question shape persisted by earlier sessions', () => {
    expect(isPendingInquiry(null)).toBe(false);
    expect(isPendingInquiry({ message: 'Proceed?', type: 'confirm' })).toBe(false);
    expect(isPendingInquiry({ questions: [], index: 0 })).toBe(false);
    expect(isPendingInquiry({ questions: [q('A')], index: 1 })).toBe(false);
    expect(isPendingInquiry({ questions: [q('A')], index: 0.5 })).toBe(false);
  });
});
