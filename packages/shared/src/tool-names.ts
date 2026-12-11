/**
 * Tool names shared between core and the two hosts (CLI / desktop).
 *
 * Persisted conversation entries record these names as plain strings — the
 * value is part of the on-disk format, so renaming it would make historical
 * sessions unreadable. Keep the constant's value pinned by tests.
 */

/** The controller's terminal "say nothing" tool (issue #96). */
export const SKIP_REPLY_TOOL_NAME = 'skip_reply';
