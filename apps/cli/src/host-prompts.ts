/**
 * What the CLI — and only the CLI — needs said to an agent (issue #120).
 *
 * Core's built-in prompts hold what is common to the system and to every
 * host. A terminal does not render Markdown, so the CLI adds that rule here.
 *
 * These lines are written into the agents' `prompt` config fields at the
 * CLI's config entry (`withHostPrompts`), after whatever the user put there.
 * Core then reads one field per agent and does not know which part is whose.
 */
import type { HostPromptText } from '@wayang-ai/protocol';

const PLAIN_TEXT_ONLY =
  'Output plain text only. Do NOT use Markdown formatting (no bold, no code blocks, no headings, no tables).';

export const HOST_PROMPT_TEXT: HostPromptText = {
  controller: `${PLAIN_TEXT_ONLY} Your output renders in a terminal that does not support Markdown rendering.`,
  puppet: `${PLAIN_TEXT_ONLY} Your output renders in a terminal.`,
  // Third-party agents get a task prefix, not a system prompt: one short line.
  thirdParty: 'Output plain text only. No Markdown formatting.',
};
