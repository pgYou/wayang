/**
 * Rules for third-party agent workers (claude-code, ACP rows).
 *
 * Prepended to the task description as the prefix of the first message —
 * those channels have no system prompt of their own.
 *
 * The text is the one fixed in
 * docs/develop/desktop-v1.1.0/prompt-injection-worker-prompt.md (issue #120):
 * what is common to the system and to every host. What only one host needs
 * said — the CLI's "output plain text", for one — is that host's injection,
 * the user's tuning is config.prompts.thirdParty, and one row adds its own
 * `workers.<id>.prompt`; all three arrive as `layers`.
 */

import type { PromptInjection, WayangConfig, WorkerConfig } from '@wayang-ai/protocol';
import type { SkillRegistry } from '../../skills/registry';
import type { Logger } from '../../../infra/logger';
import { buildSkillCatalog } from './prompt-utils';
import { WORK_DISCIPLINE_RULES } from './work-discipline';
import { applyPromptLayers, logPromptLayers, rolePromptLayers, type PromptLayers } from './prompt-layers';

const RULES = [
  '<Rules>',
  'Report meaningful progress as you work (entering a new phase, completing a sub-step, recovering from an error). When an update_progress tool is available it is the primary channel — call it with ONE concise message of at most 200 characters; a longer message is rejected with an error and not reported, so put the details in your final summary instead (详细内容请在结束时写入最终总结). Plain assistant text is only a degraded fallback.',
  'If no update_progress is reported for 3 minutes, the system reports the first 200 characters of your latest reply automatically and restarts the 3-minute window, so keep reporting progress yourself to stay in control of what the controller sees.',
  'Your LAST message before the turn ends MUST be the deliverable final summary (what you changed / the verification result / what is left over) — that message IS the result the system captures, there is no second channel. You have no done/fail tool: ending the turn is how you express completion, and a turn that ends without this summary is recorded as a failure.',
  'Match the language of the task description.',
  'Keep scratch files and intermediate artifacts in `.agents/tmp/` inside the task workspace — never `/tmp`, the home directory, or the repository root.',
  ...WORK_DISCIPLINE_RULES,
  '</Rules>',
].join('\n');

/**
 * Build a prefix to prepend to the task prompt for third-party workers.
 *
 * Third-party workers have no access to Wayang's `use_skill` tool, so when
 * skills exist the catalog includes each skill's directory — the worker is
 * expected to read `<dir>/SKILL.md` with its own file tools to load one.
 * Returns the instruction block followed by a separator, ready to concatenate
 * with the task description.
 *
 * The `layers` (issue #120) act on the rules block only. The skills note is
 * runtime context and the `---` separator is transport glue: both are kept as
 * they are, whatever the layers do to the block.
 */
export function buildThirdPartyPrompt(skills: SkillRegistry, layers: PromptLayers = []): string {
  const catalog = buildSkillCatalog(skills, true);
  const skillsNote = catalog
    ? `${catalog}\n\nYou do NOT have a use_skill tool. To use a skill, read its \`SKILL.md\` (at the directory shown above) with your own file-reading tools.`
    : '';
  return [applyPromptLayers(RULES, layers), skillsNote, '---'].filter(Boolean).join('\n\n') + '\n\n';
}

/**
 * The first-message prefix of one third-party worker row (issue #120): its
 * rules block under the row's three prompt layers, then the skills context.
 * The layers, innermost first, are the user's role-level tuning
 * (`config.prompts.thirdParty`), the row's own `prompt` field, and the host's
 * injection. Also emits the debug line that says which of them took effect.
 */
export function buildThirdPartyRowPrefix(
  config: Pick<WayangConfig, 'prompts'>,
  row: Pick<WorkerConfig, 'prompt'>,
  host: PromptInjection | undefined,
  skills: SkillRegistry,
  logger: Logger,
  extra: Record<string, unknown> = {},
): string {
  const layers = rolePromptLayers(config, 'thirdParty', host, row.prompt);
  const prefix = buildThirdPartyPrompt(skills, layers);
  logPromptLayers(logger, 'thirdParty', layers, prefix, extra);
  return prefix;
}
