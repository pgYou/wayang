/**
 * Worker transcript helpers — how a worker's conversation is rendered for the
 * controller's tools (issue #16, #124).
 *
 * The records themselves live in the worker's AppendOnlyList
 * (`ctx.persistence.workers[id].conversation`), which outlives the worker;
 * the tools read them through `recent()` in services/conversation/list-read.
 * This module hosts the formatting / pagination helpers shared by
 * `get_task_detail` and `read_worker_conversation`, plus the activity
 * inference used by `get_worker_status` and the heartbeat signal.
 *
 * The implementation lives in the `./worker-transcript/` modules
 * (entry-text, activity, pagination, formatting); this file is the stable
 * import surface (`@/services/worker-transcript`).
 */
export { MAX_TRANSCRIPT_RESULT_CHARS } from './worker-transcript/formatting';
export { isValidWorkerId } from '../infra/persistence/file-persistence-manager';
export { entryText, entryLabel } from './worker-transcript/entry-text';
export {
  summarizeTranscript,
  formatDuration,
  formatLastActivity,
  type WorkerTranscriptSummary,
} from './worker-transcript/activity';
export { selectWindow, type TranscriptWindow } from './worker-transcript/pagination';
export {
  formatTranscriptEntry,
  shrinkWindow,
  renderEntriesFitting,
  buildWindowMeta,
  buildTruncationNotice,
  buildTranscriptHeader,
  type FormatOptions,
  type FormattedEntry,
  type RenderedEntries,
  type WindowMeta,
} from './worker-transcript/formatting';
