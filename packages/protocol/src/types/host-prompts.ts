import type { WayangConfig, WorkerConfig } from './config';
import { promptTextOf } from './prompts';

/**
 * What a host itself has to say to each kind of agent (issue #120): text
 * appended to the built-in prompt. Append only — a host adds to the prompt,
 * it does not replace it.
 */
export interface HostPromptText {
  controller?: string;
  puppet?: string;
  /** Said to every third-party worker row, after the row's own text. */
  thirdParty?: string;
}

/** `texts` trimmed and without the blank ones, joined by a blank line; undefined when nothing is left. */
function joinPromptText(...texts: unknown[]): string | undefined {
  const parts = texts.map(promptTextOf).filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

/** A copy of `target` whose `prompt` is `text`, and absent when `text` is undefined. */
function withPrompt<T extends { prompt?: string }>(target: T, text: string | undefined): T {
  const next = { ...target };
  if (text === undefined) delete next.prompt;
  else next.prompt = text;
  return next;
}

/**
 * The config a host hands to `serverMain`, with the host's own prompt lines
 * in place. Called once at the host's config entry, after the user's config
 * is loaded and before core sees it: each agent's `prompt` field becomes the
 * user's text followed by the host's line. Core then reads one field per
 * agent and never learns which part came from whom.
 *
 * A copy — the host's own config object stays as the user wrote it, so saving
 * it back does not bake the host's line in. A disabled worker row is left
 * alone: it never runs, and its fields are not guaranteed to be valid.
 */
export function withHostPrompts(config: WayangConfig, host: HostPromptText): WayangConfig {
  const workers: Record<string, WorkerConfig> = {};
  for (const [id, row] of Object.entries(config.workers ?? {})) {
    workers[id] = row.enable === false ? row : withPrompt(row, joinPromptText(row.prompt, host.thirdParty));
  }
  return {
    ...config,
    controller: withPrompt(config.controller, joinPromptText(config.controller.prompt, host.controller)),
    worker: withPrompt(config.worker, joinPromptText(config.worker.prompt, host.puppet)),
    workers,
  };
}
