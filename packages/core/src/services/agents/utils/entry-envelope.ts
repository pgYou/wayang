/**
 * Turn-lineage helpers for conversation entries.
 *
 * The mechanical append-time fields (`v`, `parentId`, including the
 * compaction-boundary rule) live in the shared infra module
 * `@/infra/state/conversation-envelope` (applyAppendEnvelope). The turn
 * lineage (turnId/rootTurnId/causationId/actor) is stamped by the agent
 * state's append methods (services/agents/agent-state.ts) — one place for
 * every producer. This module only carries the type they share, plus:
 *  - syncStepTimestamps: mirroring AssistantEntry step timing into the
 *    envelope timestamps.
 */

import type { AssistantEntry, EntryActor } from '@wayang-ai/protocol';
import { EEntryType } from '@wayang-ai/protocol';

/** Turn lineage applied to every entry produced within one agent activation. */
export interface TurnEnvelope {
  turnId: string;
  rootTurnId?: string;
  causationId?: string;
  actor?: EntryActor;
  /**
   * Registry slug of the workspace this activation ran in. Optional: callers
   * that cannot resolve an identity simply omit it, and entries stay readable.
   */
  workspaceSlug?: string;
}

/**
 * Mirror an AssistantEntry's step timing into the envelope timestamps, so
 * `startedAt`/`endedAt` are present on the entry itself without duplicating
 * values at the call sites.
 */
export function syncStepTimestamps(entry: AssistantEntry): void {
  if (entry.type !== EEntryType.Assistant) return;
  if (entry.timing?.startedAt !== undefined) entry.startedAt = entry.timing.startedAt;
  if (entry.timing?.endedAt !== undefined) entry.endedAt = entry.timing.endedAt;
}
