/**
 * What the desktop — and only the desktop — needs said to an agent (issue
 * #120).
 *
 * Core's built-in prompts hold what is common to the system and to every
 * host. The desktop shows agent output as plain text (the renderer has no
 * Markdown renderer), so it says so here, one `append` per role; the CLI
 * injects its terminal wording in the same place. Handed to
 * `serverMain({ prompts })`, these sit OUTSIDE the user's `prompts` tuning: a
 * user `override` cannot drop them.
 *
 * To relax the rule for the desktop — once its output is rendered — this is
 * the only file to change.
 */
import type { PromptInjections } from '@wayang-ai/protocol';

const PLAIN_TEXT_ONLY =
  'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables).';

export const HOST_PROMPTS: PromptInjections = {
  controller: {
    append: `${PLAIN_TEXT_ONLY} Your output is shown as plain text and is not rendered as Markdown.`,
  },
  puppet: {
    append: `${PLAIN_TEXT_ONLY} Your output is shown as plain text.`,
  },
  // Third-party agents get a task prefix, not a system prompt: one short line.
  thirdParty: { append: 'Output plain text only. No Markdown formatting.' },
};
