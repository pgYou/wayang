import type { OnStepFinishEvent, PrepareStepFunction, ToolSet } from 'ai';
import type { ControllerSignal } from '@wayang-ai/protocol';
import { FINISH_TURN_TOOL_NAME } from '@wayang-ai/shared/tool-names';
import { outcomeSlot, type OutcomeSlot } from '../../tools/controller-result';

type Step = Pick<OnStepFinishEvent, 'toolCalls' | 'toolResults'>;

/** One instance per activation. Only blocking requests survive a step boundary. */
export class TurnFinish {
  private readonly pending = new Set<string>();
  private outcomes = new Map<string, OutcomeSlot>();
  private feedback?: string;
  private requested = false;
  accepted = false;

  constructor(signals: ControllerSignal[]) {
    for (const signal of signals) {
      if (signal.type === 'permission_request') this.pending.add('permission:' + signal.payload.requestId);
      if (signal.type === 'worker_inquiry') this.pending.add('inquiry:' + signal.payload.inquiryId);
    }
    for (const signal of signals) {
      if (signal.type === 'inquiry_timeout') this.pending.delete('inquiry:' + signal.payload.inquiryId);
    }
  }

  track(tools: ToolSet): ToolSet {
    return Object.fromEntries(Object.entries(tools).map(([name, tool]) => {
      const execute = tool.execute;
      if (!execute) return [name, tool];
      return [name, {
        ...tool,
        execute: (input: unknown, options: Parameters<typeof execute>[1]) => {
          const slot: OutcomeSlot = {};
          this.outcomes.set(options.toolCallId, slot);
          const call = { ...options, [outcomeSlot]: slot };
          return execute(input, call);
        },
      }];
    }));
  }

  completeStep({ toolCalls = [], toolResults = [] }: Step): void {
    const outcomes = this.outcomes;
    this.outcomes = new Map();
    this.requested = toolCalls.some(c => c.toolName === FINISH_TURN_TOOL_NAME);
    const ids = new Set<string>();
    const results = new Map<string, string | null>();
    for (const { toolCallId, toolName } of toolResults) {
      results.set(toolCallId, results.has(toolCallId) ? null : toolName);
    }
    const blocked = new Set<string>();
    for (const call of toolCalls) {
      const { toolCallId, toolName } = call;
      const outcome = outcomes.get(toolCallId)?.result;
      if (ids.has(toolCallId) || results.get(toolCallId) !== toolName || !outcome) {
        blocked.add(toolName);
        continue;
      }
      ids.add(toolCallId);
      if (outcome.success || outcome.settled) {
        const input = call.input as Record<string, unknown>;
        if (toolName === 'respond_permission') this.pending.delete('permission:' + input.requestId);
        if (toolName === 'respond_inquiry') this.pending.delete('inquiry:' + input.inquiryId);
      }
      if (!outcome.success || outcome.allowTurnFinish === false) blocked.add(toolName);
    }
    this.accepted = this.requested && !blocked.size && !this.pending.size;
    this.feedback = undefined;
    if (this.requested && !this.accepted) {
      this.feedback = [
        'finish_turn was not accepted. Do not repeat successful or expired operations.',
        blocked.size ? 'Inspect results for: ' + [...blocked].join(', ') : '',
        this.pending.size ? 'Still waiting: ' + [...this.pending].join(', ') : '',
      ].filter(Boolean).join(' ');
    }
  }

  prepareStep = (system: string): PrepareStepFunction<ToolSet> => () =>
    this.feedback ? { system: [system, this.feedback].join('\n') } : {};

  // The SDK can exit without checking stopWhen if tool outputs are missing.
  assertComplete(): void {
    if (this.requested && !this.accepted) throw new Error(this.feedback);
  }
}
