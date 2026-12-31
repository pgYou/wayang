/**
 * Tool names shared between core and the two hosts (CLI / desktop).
 *
 * Persisted conversation entries record these names as plain strings — the
 * value is part of the on-disk format, so renaming it would make historical
 * sessions unreadable. Keep the constant's value pinned by tests.
 */

/** The controller's terminal "say nothing" tool (issue #96). */
export const SKIP_REPLY_TOOL_NAME = 'skip_reply';

export const FINISH_TURN_TOOL_NAME = 'finish_turn';

export function isTurnMarker(name: string): boolean {
  return name === FINISH_TURN_TOOL_NAME || name === SKIP_REPLY_TOOL_NAME;
}
