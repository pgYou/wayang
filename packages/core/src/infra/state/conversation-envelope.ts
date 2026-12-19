/**
 * Shared conversation-envelope stamping — the single source of truth for the
 * mechanical envelope fields (`v`, `parentId`) written at append time.
 *
 * Only the agent state's append methods call this (issue #124): every entry
 * that reaches a conversation list passes through here, so there is no second
 * implementation. The compaction boundary rule (marker and first entry after
 * it anchor to parentId=null) is defined here and nowhere else.
 */

import type { ConversationEntry } from '@wayang-ai/protocol';
import { isCompactMarker } from '@wayang-ai/protocol';

/** Envelope schema version stamped on new writes. */
export const ENVELOPE_VERSION = 1;

/**
 * Stamp mechanical envelope fields on an entry about to be appended:
 *
 * - `v`: schema version, set to 1 when absent (never overwrites).
 * - `parentId`: uuid of the last entry in the list — the real chain link.
 *   `null` when there is no last entry, when the last entry is a compaction
 *   marker, or when the entry itself is a marker: a compaction boundary
 *   starts a fresh chain (the marker and the first entry after it both anchor
 *   to null).
 *
 * Values the caller already set (including an explicit `parentId: null`) are
 * never overwritten. Non-object entries pass through untouched.
 *
 * Mutates and returns the same entry object. Idempotent: stamping an already
 * stamped entry is a no-op.
 *
 * @param last  The newest committed entry of the list this entry joins
 *   (null / undefined when the list is empty).
 */
export function applyAppendEnvelope<T extends ConversationEntry>(
  entry: T,
  last: ConversationEntry | null | undefined,
): T {
  if (entry === null || typeof entry !== 'object') return entry;
  if (entry.v === undefined) entry.v = ENVELOPE_VERSION;
  if (entry.parentId === undefined) {
    const previous = last ?? undefined;
    const lastIsMarker = previous !== undefined && isCompactMarker(previous);
    entry.parentId =
      !previous || lastIsMarker || isCompactMarker(entry) || typeof previous.uuid !== 'string'
        ? null
        : previous.uuid;
  }
  return entry;
}
