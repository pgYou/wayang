/**
 * What the desktop — and only the desktop — needs said to an agent (issue
 * #120).
 *
 * Core's built-in prompts hold what is common to the system and to every
 * host. How agent output is displayed is the host's business, and the two
 * hosts differ: the desktop renders the controller's text as Markdown (the
 * chat and the ask panel go through `MarkdownContent`), so it allows basic
 * formatting and asks for restraint; the CLI's terminal renders none, so the
 * CLI has a plain-text-only rule instead. Only the controller gets a line
 * from the desktop — workers are left to core's built-in text and whatever
 * the user puts in their config.
 *
 * This line is written into `controller.prompt` at the desktop's config
 * entry (`withHostPrompts`, server-host.ts), after the text the user set on
 * the settings page. Core then reads that one field and does not know which
 * part is whose.
 */
import type { HostPromptText } from '@wayang-ai/protocol';

export const HOST_PROMPT_TEXT: HostPromptText = {
  controller:
    'Your output is rendered as Markdown. You may use basic Markdown formatting (bold, inline code, code blocks, short lists) where it makes the text easier to read, but use it sparingly and keep replies brief. Do not use headings (`#`).',
};
