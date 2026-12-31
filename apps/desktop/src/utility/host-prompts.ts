/**
 * What the desktop — and only the desktop — needs said to an agent (issues
 * #120 and #128).
 *
 * Core's built-in prompts hold what is common to the system and to every
 * host. Two things are the desktop's own:
 * - How agent output is displayed. The desktop renders the controller's text
 *   as Markdown (the chat and the ask panel go through `MarkdownContent`), so
 *   it allows basic formatting and asks for restraint; the CLI's terminal
 *   renders none, so the CLI has a plain-text-only rule instead.
 * - How a skill is referenced. The desktop's composer turns a picked skill
 *   into `@skill name` in the message (#128); the controller is told what
 *   that means here, and core's built-in prompt stays untouched.
 * Only the controller gets a line from the desktop — workers are left to
 * core's built-in text and whatever the user puts in their config.
 *
 * The line is written into `controller.prompt` at the desktop's config entry
 * (`withHostPrompts`, server-host.ts), after the text the user set on the
 * settings page. Core then reads that one field and does not know which part
 * is whose.
 */
import type { HostPromptText } from '@wayang-ai/protocol';

/** 回复的排版：桌面把 controller 的正文按 Markdown 渲染，所以允许克制地用基础语法。 */
const MARKDOWN_STYLE =
  'Your output is rendered as Markdown. You may use basic Markdown formatting (bold, inline code, code blocks, short lists, small tables) where it makes the text easier to read, but use it sparingly and keep replies brief. Do not use headings (`#`).';

/**
 * skill 引用（issue 128 2.5）：composer 里选中的 skill 在消息里写成 `@skill 名字`，
 * controller 照名字调 use_skill。派给 worker 的任务里也这样写，worker 才会去加载。
 */
const SKILL_REFERENCE =
  'An `@skill name` reference in a user message names a skill: call use_skill with that name before acting on the message, and name the skill the same way in any task you delegate so the worker loads it too.';

export const HOST_PROMPT_TEXT: HostPromptText = {
  controller: `${MARKDOWN_STYLE} ${SKILL_REFERENCE}`,
};
