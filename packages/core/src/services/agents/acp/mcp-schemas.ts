/**
 * TOOL LAYER — the Wayang MCP tool registry: names, JSON Schemas, limits and
 * the semantics-level ceilings. Transport-agnostic on purpose: no socket
 * path, no bridge process, no token, no spawn descriptor lives here.
 *
 * A future ACP v2 `McpServerAcp` transport (typed 'acp', MCP tunnelled over
 * `mcp/message`) reuses THIS registry and the tool invoker unchanged; only a
 * new transport implementation plus capability detection is needed.
 */

import { MAX_PROGRESS_CHARS } from '../progress-fallback';

/** Name the agent sees in its tool catalog (`mcp__wayang__*`). */
export const MCP_SERVER_NAME = 'wayang';
/** MCP protocolVersion is a DATE string (ACP's protocolVersion is the number 1). */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

/**
 * MAX_PROGRESS_CHARS (200 characters, JS `.length`) and PROGRESS_FALLBACK_MS (3 minutes)
 * are the shared progress rule — see ../progress-fallback.ts. Here the ceiling
 * only advertises the limit in the schema; the invoker enforces it with an
 * error (never a truncation).
 */
export const MAX_QUESTION_CHARS = 500;
export const MAX_CONTEXT_CHARS = 1_000;
/** Marks a capped ask_question field (the only texts still capped, never summarized). */
export const TRUNCATION_MARKER = '\n…[truncated]';

/** Tool invocation ceilings (askAndWait itself times out at 300s). */
export const MCP_PROGRESS_TIMEOUT_MS = 5_000;
export const MCP_ASK_TIMEOUT_MS = 310_000;

export type McpToolName = 'update_progress' | 'ask_question';

export interface McpToolDescriptor {
  name: McpToolName;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, Record<string, unknown>>;
    required: string[];
    additionalProperties: boolean;
  };
}

/**
 * JSON Schemas mirror the puppet tools (`tools/update-progress.ts`,
 * `tools/ask-question.ts`): same limits, same required fields.
 */
export const MCP_TOOLS: McpToolDescriptor[] = [
  {
    name: 'update_progress',
    description:
      `Report progress for the current task with one short message (at most ${MAX_PROGRESS_CHARS} characters). `
      + 'This is the PRIMARY progress channel: call it when entering a new phase, finishing a sub-deliverable, '
      + 'recovering from an error. A longer message is rejected with an error and not reported — put the details '
      + 'in your final summary instead. Do not rely on session/update text — it is only a degraded fallback '
      + '(reported when nothing was reported for 3 minutes).',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', maxLength: MAX_PROGRESS_CHARS, description: `Progress description (at most ${MAX_PROGRESS_CHARS} characters; longer messages are rejected)` },
      },
      required: ['message'],
      additionalProperties: false,
    },
  },
  {
    name: 'ask_question',
    description:
      'Ask the controller a question and WAIT for the answer. Use ONLY when blocked: ' +
      'execution cannot continue as instructed (contradiction, missing resource, unexpected state), ' +
      'or continuing would risk significant wasted work. Do NOT use it for decisions you can make ' +
      'yourself — decide those autonomously and report via update_progress.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', maxLength: MAX_QUESTION_CHARS, description: 'The specific question you need answered to proceed. Be concise and self-contained.' },
        context: { type: 'string', maxLength: MAX_CONTEXT_CHARS, description: 'What you have tried and where you are stuck, so the controller can answer precisely.' },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
];

export const MCP_TOOL_NAMES: readonly string[] = MCP_TOOLS.map((tool) => tool.name);

/** Cap an oversized ask_question field with an explicit truncation marker. No summarising. */
export function capText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}${TRUNCATION_MARKER}` : text;
}

/* The ACP `mcpServers` descriptor / spawn spec belongs to the transport layer
 * (see mcp-transport.ts), not here. */
