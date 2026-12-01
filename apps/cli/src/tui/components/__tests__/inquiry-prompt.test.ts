import { describe, it, expect } from 'vitest';
import { act, createElement as h, type ReactElement } from 'react';
import { render } from 'ink';
import { InquiryPrompt } from '@/tui/components/inquiry-prompt';
// The render, every keystroke and the unmount run inside `act`, so a key is
// never handled against the state of a commit that has not landed yet — the
// flake input-area.test.ts documents in full. One `setImmediate` per key only
// holds while React's scheduler is not made to yield; `act` always does.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import {
  INQUIRE_OTHER_OPTION,
  INQUIRE_CUSTOM_ANSWER_PREFIX,
  buildSelectChoices,
  formatCustomAnswer,
  isCustomAnswer,
  isOtherChoice,
  type InquireQuestion,
  type PendingInquiry,
} from '@wayang-ai/protocol';

// --- pure select-choice helpers ---

describe('inquiry select helpers', () => {
  it('appends the Other choice by default', () => {
    expect(buildSelectChoices(['A', 'B'])).toEqual(['A', 'B', INQUIRE_OTHER_OPTION]);
  });

  it('appends the Other choice when allowOther is explicitly true', () => {
    expect(buildSelectChoices(['A'], true)).toEqual(['A', INQUIRE_OTHER_OPTION]);
  });

  it('does not append the Other choice when allowOther is false', () => {
    expect(buildSelectChoices(['A', 'B'], false)).toEqual(['A', 'B']);
  });

  it('keeps the Other choice as the only fallback for empty options', () => {
    expect(buildSelectChoices([])).toEqual([INQUIRE_OTHER_OPTION]);
  });

  it('identifies the Other choice row', () => {
    expect(isOtherChoice(INQUIRE_OTHER_OPTION)).toBe(true);
    expect(isOtherChoice('A')).toBe(false);
  });

  it('marks custom answers and only custom answers', () => {
    const marked = formatCustomAnswer('my own plan');
    expect(marked).toBe(`${INQUIRE_CUSTOM_ANSWER_PREFIX}my own plan`);
    expect(isCustomAnswer(marked)).toBe(true);
    expect(isCustomAnswer('A preset option')).toBe(false);
  });
});

// --- interactive rendering ---

/** Strip ANSI escape sequences (colors, cursor moves) from rendered output. */
function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

/**
 * Render an Ink element with a fake TTY stdin so useInput-based components
 * work outside a terminal, and drive it with raw key sequences
 * ('\x1b[B' = down arrow, '\r' = return, plain text = typed characters).
 *
 * Modeled on the chat-area renderToString helper (debug mode writes the
 * full frame on every commit), plus just enough stdin for App's raw-mode
 * path: isTTY + setRawMode/ref/unref stubs and a readable/read pair the
 * test pumps through send().
 */
function renderInteractive(element: ReactElement) {
  let frame = '';
  const stdout = {
    columns: 100,
    rows: 200,
    write: (s: string) => { if (s.trim()) frame = s; return true; },
    on() { return stdout; },
    off() { return stdout; },
    removeListener() { return stdout; },
  };
  const readableListeners: Array<() => void> = [];
  const pending: string[] = [];
  const stdin = {
    isTTY: true,
    setEncoding() { /* noop */ },
    setRawMode() { /* noop */ },
    ref() { /* noop */ },
    unref() { /* noop */ },
    read: () => pending.shift() ?? null,
    on(evt: string, fn: () => void) { return stdin.addListener(evt, fn); },
    addListener(evt: string, fn: () => void) {
      if (evt === 'readable') readableListeners.push(fn);
      return stdin;
    },
    removeListener(evt: string, fn: () => void) {
      if (evt === 'readable') {
        const i = readableListeners.indexOf(fn);
        if (i >= 0) readableListeners.splice(i, 1);
      }
      return stdin;
    },
  };
  let app!: ReturnType<typeof render>;
  act(() => {
    app = render(element, {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
      debug: true,
      patchConsole: false,
    });
  });
  return {
    frame: () => stripAnsi(frame),
    /** One chunk of terminal input, handled and committed before this returns. */
    send(data: string) {
      act(() => {
        pending.push(data);
        for (const fn of [...readableListeners]) fn();
      });
    },
    unmount: () => act(() => app.unmount()),
  };
}

/** Let React flush effects and commits between keystrokes. */
const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
};

function selectInquiry(overrides?: Partial<InquireQuestion>): InquireQuestion {
  return { message: 'Which framework?', type: 'select', options: ['react', 'vue'], ...overrides };
}

describe('InquiryPrompt select rendering', () => {
  it('shows preset options plus the auto-appended Other row by default', async () => {
    const r = renderInteractive(h(InquiryPrompt, { pending: { questions: [selectInquiry()], index: 0 }, onSkip: () => {}, onAnswer: () => {} }));
    try {
      await flush();
      const frame = r.frame();
      expect(frame).toContain('Which framework?');
      expect(frame).toContain('react');
      expect(frame).toContain('vue');
      expect(frame).toContain(INQUIRE_OTHER_OPTION);
    } finally {
      r.unmount();
    }
  });

  it('omits the Other row when allowOther is false', async () => {
    const r = renderInteractive(h(InquiryPrompt, {
      pending: { questions: [selectInquiry({ allowOther: false })], index: 0 },
      onSkip: () => {},
      onAnswer: () => {},
    }));
    try {
      await flush();
      const frame = r.frame();
      expect(frame).toContain('react');
      expect(frame).toContain('vue');
      expect(frame).not.toContain(INQUIRE_OTHER_OPTION);
    } finally {
      r.unmount();
    }
  });
});

describe('InquiryPrompt select interaction', () => {
  it('returns the selected preset option unchanged', async () => {
    const answers: string[] = [];
    const r = renderInteractive(h(InquiryPrompt, { pending: { questions: [selectInquiry()], index: 0 }, onSkip: () => {}, onAnswer: (a) => answers.push(a) }));
    try {
      await flush();
      r.send('\x1b[B'); // down → vue
      await flush();
      r.send('\r');
      await flush();
      expect(answers).toEqual(['vue']);
    } finally {
      r.unmount();
    }
  });

  it('returns custom text with the Other marker when the Other row is picked', async () => {
    const answers: string[] = [];
    const r = renderInteractive(h(InquiryPrompt, { pending: { questions: [selectInquiry()], index: 0 }, onSkip: () => {}, onAnswer: (a) => answers.push(a) }));
    try {
      await flush();
      r.send('\x1b[B'); // down → vue
      r.send('\x1b[B'); // down → 其他（自行输入）
      await flush();
      r.send('\r');     // pick Other → free-form input
      await flush();
      expect(r.frame()).toContain(`${INQUIRE_OTHER_OPTION}:`);
      r.send('svelte, actually');
      await flush();
      r.send('\r');
      await flush();
      expect(answers).toEqual([`${INQUIRE_CUSTOM_ANSWER_PREFIX}svelte, actually`]);
    } finally {
      r.unmount();
    }
  });

  it('does not submit an empty custom answer', async () => {
    const answers: string[] = [];
    const r = renderInteractive(h(InquiryPrompt, { pending: { questions: [selectInquiry()], index: 0 }, onSkip: () => {}, onAnswer: (a) => answers.push(a) }));
    try {
      await flush();
      r.send('\x1b[B');
      r.send('\x1b[B'); // → Other
      await flush();
      r.send('\r');
      await flush();
      r.send('\r'); // empty input — must not submit
      await flush();
      expect(answers).toEqual([]);
      expect(r.frame()).toContain(`${INQUIRE_OTHER_OPTION}:`);
    } finally {
      r.unmount();
    }
  });
});

// --- several questions in one call ---

describe('InquiryPrompt with several questions', () => {
  const threeQuestions: PendingInquiry = {
    index: 1,
    questions: [
      { message: 'Proceed?', type: 'confirm' },
      selectInquiry(),
      { message: 'Notes?', type: 'text' },
    ],
  };

  it('shows which question of how many is on screen', async () => {
    const r = renderInteractive(h(InquiryPrompt, { pending: threeQuestions, onAnswer: () => {}, onSkip: () => {} }));
    try {
      await flush();
      const frame = r.frame();
      expect(frame).toContain('问题 2/3');
      expect(frame).toContain('Which framework?');
      expect(frame).not.toContain('Proceed?');
    } finally {
      r.unmount();
    }
  });

  it('a single question shows no counter, only the skip hint', async () => {
    const single: PendingInquiry = { questions: [threeQuestions.questions[2]], index: 0 };
    const r = renderInteractive(h(InquiryPrompt, { pending: single, onSkip: () => {}, onAnswer: () => {} }));
    try {
      await flush();
      // "1/1" would be noise; the skip hint is all the user needs.
      expect(r.frame()).not.toContain('问题 1/1');
      expect(r.frame()).toContain('Esc 跳过');
    } finally {
      r.unmount();
    }
  });

  it('Esc skips the question on screen instead of answering it', async () => {
    const answers: string[] = [];
    let skips = 0;
    const r = renderInteractive(h(InquiryPrompt, { pending: threeQuestions, onAnswer: (a) => answers.push(a), onSkip: () => { skips += 1; } }));
    try {
      await flush();
      r.send('\x1b');
      await flush();
      expect(skips).toBe(1);
      expect(answers).toEqual([]);
    } finally {
      r.unmount();
    }
  });

  it('Esc also leaves the Other free-input without answering', async () => {
    const answers: string[] = [];
    let skips = 0;
    const r = renderInteractive(h(InquiryPrompt, { pending: threeQuestions, onAnswer: (a) => answers.push(a), onSkip: () => { skips += 1; } }));
    try {
      await flush();
      r.send('\x1b[B');
      r.send('\x1b[B'); // → 其他（自行输入）
      await flush();
      r.send('\r');
      await flush();
      expect(r.frame()).toContain(`${INQUIRE_OTHER_OPTION}:`);
      r.send('half typed');
      await flush();
      r.send('\x1b');
      await flush();
      expect(skips).toBe(1);
      expect(answers).toEqual([]);
    } finally {
      r.unmount();
    }
  });
});
