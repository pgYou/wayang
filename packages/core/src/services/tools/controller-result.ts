import { safeExecute } from './common';

export interface ToolExecutionOutcome {
  success: boolean;
  allowTurnFinish?: boolean;
  /** The responder reached a terminal state, even if delivery failed. */
  settled?: boolean;
}

interface ControllerResult extends ToolExecutionOutcome {
  text: string;
}

export function success(text: string, allowTurnFinish = true): ControllerResult {
  return { text, success: true, allowTurnFinish };
}

export function failure(text: string, settled = false): ControllerResult {
  return { text, success: false, settled };
}

// Private per-call slot shared by the recorder and TurnFinish. Only text
// crosses the SDK boundary or goes into the conversation.
export interface OutcomeSlot { result?: ToolExecutionOutcome }
export const outcomeSlot = Symbol('controllerToolOutcome');

export function controllerExecute(
  name: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same schema boundary as safeExecute
  run: (args: any, options?: any) => Promise<ControllerResult>,
  options?: Parameters<typeof safeExecute>[2],
) {
  return safeExecute(name, async (args, call) => {
    const { text, ...outcome } = await run(args, call);
    const slot: OutcomeSlot | undefined = call?.[outcomeSlot];
    if (slot) slot.result = outcome;
    return text;
  }, options);
}
