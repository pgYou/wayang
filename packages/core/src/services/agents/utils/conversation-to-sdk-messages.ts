import { isTurnMarker } from '@wayang-ai/shared/tool-names';
import type { ModelMessage } from 'ai';
import type { ConversationEntry, AssistantEntry } from '@wayang-ai/protocol';
import { EEntryType, ESystemSubtype, isCompactionSummary } from '@wayang-ai/protocol';
import type { SignalEntry } from '@wayang-ai/protocol';
import { compactSummaryMessage, lastCompactSummary } from './compaction-summary';

/**
 * Replay text for `interrupted` system markers: the next turn must know the
 * previous response was cut by the user, without inferring it from message
 * length. Mirrors the `[WORKER PROGRESS SIGNAL: …]` labeling of signal
 * entries; all other system entries remain skipped (compact markers, errors).
 */
const USER_INTERRUPT_REPLAY =
  '[USER INTERRUPT] The user aborted the previous response while it was streaming '
  + '(ESC in the TUI). Any assistant text immediately before this marker is a truncated '
  + 'partial — treat it as incomplete context, not as a finished answer or instructions.';

/**
 * Replay text for an interrupted assistant entry that never reached its text
 * (the user stopped it while it was still thinking). Such an entry is kept for
 * the record and the UI, but an assistant message needs content the provider
 * accepts — an empty one is rejected, and skipping it would hide the fact that
 * a response was started and cut. So it replays as this placeholder, the way
 * the community does (`[Generation interrupted]`), in the same voice as
 * `[USER INTERRUPT]`. Its half-finished reasoning is never replayed.
 */
const GENERATION_INTERRUPTED_REPLAY =
  '[GENERATION INTERRUPTED] The user aborted this response before it produced any text '
  + '(it had only started thinking). Treat it as an incomplete attempt, not as a finished '
  + 'answer or instructions.';

/**
 * Request-only seed for a request whose message list carries no `user` message
 * at all (issue #95).
 *
 * The GLM MaaS gateway rejects a request without a single `user` message
 * (`1214 messages 参数非法`); where it sits does not matter. A summarizing
 * compaction always leaves the summary as the first message, so the seed is
 * only needed when a half-truncation (or a restored zone) left nothing but
 * assistant / tool / signal entries — which is also why the text does not
 * point at a summary: there is none in the request.
 *
 * The worker's own seeding (WorkerAgent.rebuiltStep) imports this constant.
 * The seed is request-only — it is never appended to the conversation and
 * therefore never persisted or re-summarized.
 */
export const COMPACTION_CONTINUATION =
  '[Context reduced] Part of the earlier history is no longer in the request: it was summarized or cut. '
  + 'Do not re-run an operation that already succeeded just because you do not remember its result; '
  + 're-inspect the necessary state first.';

/**
 * Guarantee the replayed message list carries a `user` message.
 *
 * Pure: returns `messages` unchanged when any message has the `user` role —
 * first, last or anywhere between, which is all the gateway checks. Otherwise
 * (empty list, or only assistant/tool/system messages) returns a new array
 * with the seed prepended. The seed is request-only — it is never appended to
 * the conversation and therefore never persisted or re-summarized.
 *
 * Same contract as the worker's rebuiltStep seeding, so the two agent paths
 * cannot drift apart on gateway validation.
 */
export function ensureUserTurn(
  messages: ModelMessage[],
  seed: string = COMPACTION_CONTINUATION,
): ModelMessage[] {
  if (messages.some((message) => message.role === 'user')) {
    return messages;
  }
  return [{ role: 'user' as const, content: seed }, ...messages];
}

/**
 * Convert ConversationEntry[] to Vercel AI SDK ModelMessage[].
 *
 * Each AssistantEntry maps directly to 1-2 ModelMessages — no merging needed.
 */
export function conversationToSdkMessages(entries: ConversationEntry[]): ModelMessage[] {
  // Thinking endpoints (DeepSeek/GLM) require every replayed assistant message
  // to carry reasoning_content and reject the whole request otherwise. If any
  // entry captured reasoning, the model is a thinking model: backfill entries
  // that lack it (steps where the model skipped thinking). The placeholder must
  // be non-empty — the provider serialization drops empty-string reasoning parts.
  const isThinkingModel = entries.some(
    (e) => e.type === EEntryType.Assistant && Boolean((e as AssistantEntry).message.reasoning),
  );

  const messages: ModelMessage[] = [];

  // 摘要在最前面（见 compaction-summary.ts）：这一段里最后一次压缩的摘要拼成第一条
  // user 消息。它是最后一条时模型会去回复它，所以不放回标记原来的位置。
  const summary = lastCompactSummary(entries);
  if (summary !== null) {
    messages.push({ role: 'user' as const, content: compactSummaryMessage(summary.text) });
  }

  for (const entry of entries) {
    switch (entry.type) {
      case EEntryType.User:
        // 0.9.9 – 1.0.1 把摘要存成一条 user 记录：它已经拼在最前面了。
        if (summary !== null && isCompactionSummary(entry)) break;
        messages.push({ role: 'user' as const, content: entry.message.content });
        break;

      case EEntryType.Assistant: {
        // Only replay business actions. Never leave an orphan marker or a
        // reasoning-only message after stripping a silent finish.
        const calls = entry.toolCalls?.filter(tc => !isTurnMarker(tc.toolName));
        const results = entry.toolResults?.filter(tr => !isTurnMarker(tr.toolName));
        if (entry.toolCalls?.length && !calls?.length && !entry.message.content?.trim() && !entry.interrupted) break;
        const effectiveContent = entry.message.content;

        // A step the user cut off is an incomplete attempt. Its reasoning is a
        // train of thought that never got anywhere: it is kept on the record
        // for the UI, but never fed back as if it were a conclusion.
        const interrupted = entry.interrupted === true;

        // Build assistant content parts
        const parts: Array<
          { type: 'reasoning'; text: string } |
          { type: 'text'; text: string } |
          { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
        > = [];

        // Thinking models (DeepSeek/GLM-style) require the reasoning to be
        // passed back on assistant messages; missing reasoning on a single
        // entry gets a placeholder so the replay is not rejected.
        const reasoningText = (interrupted ? undefined : entry.message.reasoning) || (isThinkingModel ? ' ' : undefined);
        if (reasoningText) {
          parts.push({ type: 'reasoning' as const, text: reasoningText });
        }

        // An interrupted entry with no text of its own still has to be a
        // message (see GENERATION_INTERRUPTED_REPLAY); a tool-call-only entry
        // is a message already.
        const textPart = effectiveContent?.trim()
          ? effectiveContent
          : interrupted && !calls?.length
            ? GENERATION_INTERRUPTED_REPLAY
            : undefined;
        if (textPart) {
          parts.push({ type: 'text' as const, text: textPart });
        }

        if (calls?.length) {
          for (const tc of calls) {
            parts.push({
              type: 'tool-call' as const,
              toolCallId: tc.toolCallId,
              toolName: tc.toolName,
              input: parseJsonSafe(tc.arguments),
            });
          }
        }

        // Emit assistant message (string if pure text, array if mixed)
        if (parts.length === 1 && parts[0]!.type === 'text') {
          messages.push({ role: 'assistant' as const, content: parts[0]!.text });
        } else if (parts.length > 0) {
          messages.push({ role: 'assistant' as const, content: parts });
        }

        // Emit tool results as separate tool message
        if (results?.length) {
          messages.push({
            role: 'tool' as const,
            content: results.map((tr) => ({
              type: 'tool-result' as const,
              toolCallId: tr.toolCallId,
              toolName: tr.toolName,
              output: tr.output,
            })),
          });
        }

        // Synthesize placeholder results for orphan tool calls (e.g. aborted step)
        // Without this, SDK throws MissingToolResultsError on the next streamText call.
        if (calls?.length) {
          const resultIds = new Set(results?.map(tr => tr.toolCallId) ?? []);
          const orphanCalls = calls.filter(tc => !resultIds.has(tc.toolCallId));
          if (orphanCalls.length > 0) {
            messages.push({
              role: 'tool' as const,
              content: orphanCalls.map((tc) => ({
                type: 'tool-result' as const,
                toolCallId: tc.toolCallId,
                toolName: tc.toolName,
                output: { type: 'text' as const, value: '[No result — step was interrupted]' },
              })),
            });
          }
        }
        break;
      }
      case EEntryType.System:
        // Interrupt markers are one system entry the LLM must see: the turn
        // was cut by the user, and the next turn must not mistake the partial
        // before it for a finished answer.
        if (entry.subtype === ESystemSubtype.Interrupted) {
          messages.push({ role: 'system' as const, content: USER_INTERRUPT_REPLAY });
        }
        // Compaction records are never messages: a real marker's summary is
        // the first message of the request (see above), and the old
        // subtype='compact' records without compactMeta are not markers.
        break;

      case EEntryType.Signal: {
        const sig = entry as SignalEntry;
        const label = sig.subtype.replace('worker_', '').toUpperCase();
        // Identity segments (issue #30): task= when the signal concerns a
        // dispatched task, worker= when a worker is assigned. The worker id
        // lives ONLY here — body text describes what happened without
        // repeating the id in per-type templates.
        const taskTag = sig.taskId ? ` task=${sig.taskId}` : '';
        const workerTag = sig.workerId ? ` worker=${sig.workerId}` : '';
        messages.push({
          role: 'system' as const,
          content: `[WORKER PROGRESS SIGNAL: ${label}${taskTag}${workerTag}] ${sig.content}`,
        });
        break;
      }
    }
  }

  return messages;
}

/** Parse JSON string safely, returning parsed object or raw string. */
function parseJsonSafe(text: string | undefined): unknown {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
