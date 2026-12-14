/**
 * What the CLI — and only the CLI — needs said to an agent (issue #120).
 *
 * Core's built-in prompts hold what is common to the system and to every
 * host. A terminal does not render Markdown, so the CLI adds that rule here,
 * one `append` per role; the desktop injects its own wording in the same
 * place. Handed to `serverMain({ prompts })`, these sit OUTSIDE the user's
 * `prompts` tuning: a user `override` cannot drop them.
 */
import type { PromptInjections } from '@wayang-ai/protocol';

const PLAIN_TEXT_ONLY =
  'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables).';

export const HOST_PROMPTS: PromptInjections = {
  controller: {
    append: `${PLAIN_TEXT_ONLY} Your output renders in a terminal that does not support Markdown rendering.`,
  },
  puppet: {
    append: `${PLAIN_TEXT_ONLY} Your output renders in a terminal.`,
  },
  // Third-party agents get a task prefix, not a system prompt: one short line.
  thirdParty: { append: 'Output plain text only. No Markdown formatting.' },
};
