import {
  streamText,
  stepCountIs,
  hasToolCall,
  NoOutputGeneratedError,
  type OnStepFinishEvent,
  type ModelMessage,
  type ToolSet,
  type PrepareStepFunction,
  type ToolCallRepairFunction,
} from 'ai';
import { createModel } from './model-factory';
import type { ResolvedModel } from '../config/model-resolution';
import type { ToolChoice } from '@wayang-ai/protocol';
import { generateId } from '../../utils/id';
import { nowISO } from '../../utils/time';

// --- Stream Loop Types ---

export interface StreamLoopResult {
  text?: string;
  reasoningText?: string;
  toolResults?: Array<{ toolCallId?: string; result: unknown; isError?: boolean }>;
  usage?: { inputTokens: number; outputTokens: number };
  finishReason?: string;
  steps?: number;
}

/**
 * One delta of the model's output as it arrives off the wire. Reasoning comes
 * first on thinking models (often the longest part of the wait); text is the
 * prose. Callers that only want the final result ignore these (collectLoop).
 */
export type StreamChunk = { type: 'reasoning' | 'text'; text: string };

/**
 * Extra per-step metadata handed to onStep alongside the SDK event.
 * - `startedAt` is approximate: stream creation time for the first step, the
 *   previous step's finish time for later steps.
 * - `firstTokenAt` is approximate: the time the first output delta (reasoning
 *   or text) after the previous step boundary arrived (tool output is not
 *   part of it).
 * Both are fallbacks — buildAssistantEntry prefers the SDK event's
 * response.timestamp when the provider supplies one.
 */
export interface StepMeta {
  startedAt?: string;
  firstTokenAt?: string;
}

// --- Configuration Constants ---

/**
 * Default idle watchdog: abort the call when no progress (no output delta and
 * no step finish) for this long. Guards against proxies that accept a
 * request and then hang it silently (observed with large prompts — the
 * connection neither errors nor delivers data).
 */
const DEFAULT_LLM_IDLE_TIMEOUT_MS = 300_000;

const idleTimeoutMessage = (idleTimeoutMs: number): string =>
  `LLM call idle timeout: no stream progress (output delta or step finish) for ${idleTimeoutMs}ms`;

export interface StreamLoopOptions {
  system: string;
  messages: ModelMessage[];
  tools: ToolSet;
  /** Tool-choice mode forwarded to the provider. Omit for SDK default (auto). */
  toolChoice?: ToolChoice;
  maxSteps?: number;
  /** Tool names that signal the loop should stop after execution (e.g. 'done', 'fail'). */
  stopTools?: string[];
  shouldStop?: () => boolean;
  /** LLM idle watchdog (ms): abort when no progress — no output delta and no
   *  step finish — for this long. Paused while a tool is executing (incl.
   *  waiting for approval / user input). 0 disables. Default 5 minutes.
   *  Unrelated to the `idleTimeoutMs` config field (multi-stage worker reaping). */
  llmIdleTimeoutMs?: number;
  /**
   * Per-step hook forwarded to streamText's prepareStep option. Called before
   * each step's LLM request with the messages that step will send; returning
   * `{ messages }` overrides them for THAT step only (the SDK's step loop
   * re-derives the base each step — [initial messages + model responses] —
   * so overrides do not persist). A hook that injects messages must re-merge
   * them into every later step itself, at the position they belong (not the
   * tail), or they silently drop out of the next request. Used by workers to
   * inject controller messages mid-task.
   */
  prepareStep?: PrepareStepFunction<ToolSet>;
  /**
   * Tool-call repair hook forwarded to streamText's
   * experimental_repairToolCall. Runs when a tool call fails input validation
   * (or names an unknown tool), BEFORE the invalid call is reported back to
   * the model. Return a repaired tool call to execute it as a normal call;
   * return null to keep the SDK's default invalid / tool-error / retry path.
   * Must never throw — the SDK replaces the original error with
   * ToolCallRepairError when it does. Used by the controller to auto-fill
   * add_task's omitted title (issue #133).
   */
  repairToolCall?: ToolCallRepairFunction<ToolSet>;
  onStep?: (event: OnStepFinishEvent, meta: StepMeta) => void;
  /** Called when the LLM stream errors (e.g. HTTP 400/403 from the provider).
   *  Without this, textStream silently drops error parts. */
  onStreamError?: (error: unknown) => void;
}

export interface AgentHooks {
  /** Called before each LLM call (step). */
  beforeLLM?: (info: { messageCount: number; messages: ModelMessage[] }) => void;
  /** Called after each LLM step completes. */
  afterLLM?: (info: { step: number; usage?: { inputTokens: number; outputTokens: number }; durationMs: number }) => void;
}

// --- BaseAgent ---

export abstract class BaseAgent {
  readonly id: string;
  /**
   * Agent-lifetime abort channel. Once aborted it stays aborted (an
   * AbortSignal cannot be reset) — long-lived agents that must survive an
   * abort (the controller) call resetAbortController() at the start of each
   * run; one-shot agents (workers) never reset, so abort means dispose.
   */
  abortController: AbortController;
  /**
   * The language model of the CURRENT run boundary. Mutable on purpose
   * (monorepo-design 4.1 声明值与生效值分离): `refreshModel()` swaps it at a
   * consumption boundary (the controller does so every turn), so a hot
   * config update takes effect on the next call — while a stream already
   * created keeps the instance it captured (in-flight runs keep their old
   * snapshot). One-shot agents (workers) never refresh: their snapshot spans
   * their whole run, which is exactly the "next spawn" boundary.
   */
  protected model: ReturnType<typeof createModel>;
  /** The resolved model config behind `model` — per-model request settings live here (issue #88). */
  protected resolvedModel: ResolvedModel;

  protected hooks: AgentHooks = {};

  /**
   * @param id  这个实例的 id。派任务的引擎生成后注入（它同时是持久化对象的名字）；
   *   不给就自己生成一个（controller）。
   */
  constructor(model: ResolvedModel, id?: string) {
    this.id = id ?? generateId('agent');
    this.abortController = new AbortController();
    this.resolvedModel = model;
    this.model = createModel(model);
  }

  /**
   * Swap the resolved model at a run boundary (design 4.1 热更生效点): the
   * next streamText call builds on the new instance; already-running streams
   * are unaffected. Only refresh-resilient agents (the controller) call this.
   */
  protected refreshModel(next: ResolvedModel): void {
    this.resolvedModel = next;
    this.model = createModel(next);
  }

  /**
   * Swap in a fresh AbortController, clearing any aborted state from a
   * previous run. Called by agents whose runs are independently abortable
   * (ControllerAgent.run); one-shot workers never call it.
   */
  protected resetAbortController(): void {
    this.abortController = new AbortController();
  }

  /** Set lifecycle hooks. */
  setHooks(hooks: AgentHooks): void {
    this.hooks = hooks;
  }

  /**
   * Core streaming primitive — yields reasoning and text deltas as they
   * arrive, returns the final result. Catches abort signal internally so
   * callers see a clean completion.
   */
  protected async *streamLoop(opts: StreamLoopOptions): AsyncGenerator<StreamChunk, StreamLoopResult> {
    const step = 0;
    const idleTimeoutMs = opts.llmIdleTimeoutMs ?? DEFAULT_LLM_IDLE_TIMEOUT_MS;

    // Per-call abort controller: the watchdog aborts only THIS call, leaving
    // the agent's own controller intact so long-lived agents stay reusable.
    const callAbort = new AbortController();
    const forwardAbort = () => callAbort.abort();
    if (this.abortController.signal.aborted) {
      callAbort.abort();
    } else {
      this.abortController.signal.addEventListener('abort', forwardAbort);
    }

    // Idle watchdog — re-armed on every observable progress event (output
    // delta or step finish). When it fires, the call is aborted and surfaced
    // as a timeout error instead of hanging forever. Reasoning deltas count
    // as progress: a thinking model can spend minutes before the first text
    // token, and the provider is anything but hung meanwhile.
    //
    // Paused while any tool is executing: tool execution (including waiting
    // for a permission approval or a user's inquire answer) happens between
    // steps and produces no stream progress, yet the provider is not hung.
    // Tools bound their own duration (bash timeout, permission timeout).
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    let toolsInFlight = 0;
    /** Set once the call is over — late tool completions must not re-arm. */
    let finished = false;
    const clearWatchdog = () => {
      if (watchdog !== null) {
        clearTimeout(watchdog);
        watchdog = null;
      }
    };
    const armWatchdog = () => {
      if (idleTimeoutMs <= 0 || finished || toolsInFlight > 0) return;
      clearWatchdog();
      watchdog = setTimeout(() => {
        timedOut = true;
        callAbort.abort();
      }, idleTimeoutMs);
    };
    const tools = pauseWatchdogDuringTools(
      opts.tools,
      () => {
        toolsInFlight++;
        clearWatchdog();
      },
      () => {
        toolsInFlight--;
        if (toolsInFlight === 0) armWatchdog(); // tool finished — waiting on the LLM again
      },
    );

    let stream: Awaited<ReturnType<typeof streamText>>;
    /**
     * Last provider error delivered to onError. The AI SDK swallows provider
     * errors (e.g. HTTP 403 from the gateway) into a generic
     * NoOutputGeneratedError when the stream produced no output — the real
     * cause only ever reaches onError. Kept here so the final awaits can
     * re-throw the actual failure instead of the generic wrapper.
     */
    let lastStreamError: unknown;

    // Build stop conditions: maxSteps + terminal tools (done/fail)
    const stopConditions: Array<ReturnType<typeof stepCountIs>> = [];
    if (opts.maxSteps) stopConditions.push(stepCountIs(opts.maxSteps));
    if (opts.shouldStop) stopConditions.push(opts.shouldStop);
    if (opts.stopTools?.length) {
      for (const name of opts.stopTools) {
        stopConditions.push(hasToolCall(name));
      }
    }

    let startTime: number;
    /** Time the first output delta of the CURRENT step arrived (approximate). */
    let firstChunkAt: string | undefined;
    /** Time the CURRENT step started (approximate: stream start / previous step end). */
    let stepStartedAt: string | undefined;
    // Wrap onStep so the timing of the step that just finished is handed over
    // and the trackers reset for the next step.
    const onStep = opts.onStep
      ? (event: OnStepFinishEvent) => {
          armWatchdog(); // Step finish is progress — re-arm the watchdog.
          const meta: StepMeta = { startedAt: stepStartedAt, firstTokenAt: firstChunkAt };
          firstChunkAt = undefined;
          stepStartedAt = nowISO();
          opts.onStep!(event, meta);
        }
      : undefined;
    try {
      this.hooks.beforeLLM?.({ messageCount: opts.messages.length, messages: opts.messages });
      startTime = Date.now();
      stepStartedAt = nowISO();
      armWatchdog();
      stream = streamText({
        model: this.model,
        system: opts.system,
        messages: opts.messages,
        tools,
        toolChoice: opts.toolChoice,
        stopWhen: stopConditions.length > 0 ? stopConditions : undefined,
        abortSignal: callAbort.signal,
        ...(opts.prepareStep && { prepareStep: opts.prepareStep }),
        ...(opts.repairToolCall && { experimental_repairToolCall: opts.repairToolCall }),
        // issue #88: per-model request settings. Only an explicitly configured
        // value is sent — omitted keys keep the provider/SDK default, so
        // pre-#88 configs behave exactly as before.
        ...(this.resolvedModel.temperature !== undefined && { temperature: this.resolvedModel.temperature }),
        ...(this.resolvedModel.maxOutputTokens !== undefined && { maxOutputTokens: this.resolvedModel.maxOutputTokens }),
        // issue #153: the role's reasoning level is NOT passed here any more.
        // What a level sends is the model's own reasoning map (`reasoning_effort`
        // for some models, `enable_thinking` or `thinking.type` for others), and
        // `createModel` lays it on the request body — so it reaches every call
        // made with this model instance, not only this loop.
        onStepFinish: onStep,
        onError: ({ error }) => {
          lastStreamError = error;
          opts.onStreamError?.(error);
        },
        // SignalEntry entries are trusted system-generated notifications emitted
        // as `system`-role messages (in-band, order-sensitive). AI SDK v6 warns
        // on any system message inside `messages` unless this is opted in.
        allowSystemInMessages: true,
      });
    } catch (err) {
      finished = true;
      clearWatchdog();
      this.abortController.signal.removeEventListener('abort', forwardAbort);
      if (this.abortController.signal.aborted) {
        return { text: '', toolResults: [], usage: undefined };
      }
      throw err;
    }

    try {
      for await (const part of stream.fullStream) {
        // Only the two delta kinds matter here. Tool calls and results, step
        // boundaries and sources are collected by the SDK itself and read
        // back below (toolResults / steps) or through onStepFinish.
        if (part.type === 'reasoning-delta') {
          armWatchdog(); // Reasoning is progress — re-arm the watchdog.
          if (firstChunkAt === undefined) firstChunkAt = nowISO();
          yield { type: 'reasoning', text: part.text };
        } else if (part.type === 'text-delta') {
          armWatchdog(); // A chunk is progress — re-arm the watchdog.
          if (part.text && firstChunkAt === undefined) firstChunkAt = nowISO();
          yield { type: 'text', text: part.text };
        }
      }
    } catch (err) {
      // Intentional abort (done/fail tool or external cancel) wins over a
      // watchdog that fired at the same moment — report a clean stop.
      if (this.abortController.signal.aborted) {
        return { text: '', toolResults: [], usage: undefined };
      }
      // Watchdog fired — surface a timeout error, never a silent hang.
      if (timedOut) {
        throw new Error(idleTimeoutMessage(idleTimeoutMs));
      }
      throw err;
    } finally {
      finished = true;
      clearWatchdog();
      this.abortController.signal.removeEventListener('abort', forwardAbort);
    }
    // The SDK reports an abort as a final part and closes fullStream normally;
    // the result promises below then reject with a bare AbortError. An abort on
    // purpose is not an error (the caller records the interrupt itself), and a
    // watchdog abort must still read as the timeout it is — so settle both here,
    // before touching the promises. Same precedence as the catch above.
    if (this.abortController.signal.aborted) {
      return { text: '', toolResults: [], usage: undefined };
    }
    if (timedOut) {
      throw new Error(idleTimeoutMessage(idleTimeoutMs));
    }
    const duration = Date.now() - startTime;
    let text: Awaited<typeof stream.text>;
    let reasoningText: Awaited<typeof stream.reasoningText>;
    let toolResults: Awaited<typeof stream.toolResults>;
    let rawUsage: Awaited<typeof stream.usage>;
    let finishReason: Awaited<typeof stream.finishReason>;
    let steps: Awaited<typeof stream.steps>;
    try {
      text = await stream.text;
      reasoningText = await stream.reasoningText;
      toolResults = await stream.toolResults;
      rawUsage = await stream.usage;
      finishReason = await stream.finishReason;
      steps = await stream.steps;
    } catch (err) {
      // No output was generated. If a provider error was recorded via onError,
      // it is the real cause — re-throw it (keeping the generic SDK error as
      // its cause) so callers and the UI see e.g. "403 model offline" instead
      // of "No output generated. Check the stream for errors."
      if (lastStreamError !== undefined && NoOutputGeneratedError.isInstance(err)) {
        if (
          lastStreamError instanceof Error &&
          (lastStreamError as { cause?: unknown }).cause === undefined
        ) {
          try {
            (lastStreamError as { cause?: unknown }).cause = err;
          } catch {
            // Non-writable cause — keep the provider error as-is.
          }
        }
        throw lastStreamError;
      }
      throw err;
    }

    const usage = rawUsage ? { inputTokens: rawUsage.inputTokens ?? 0, outputTokens: rawUsage.outputTokens ?? 0 } : undefined;
    this.hooks.afterLLM?.({ step, usage, durationMs: duration });

    return {
      text,
      reasoningText,
      toolResults: toolResults?.map((tr: Record<string, unknown>) => ({
        toolCallId: tr.toolCallId as string,
        result: tr.result,
        isError: tr.isError as boolean | undefined,
      })),
      usage,
      finishReason,
      steps: steps?.length,
    };
  }

  /** Batch wrapper — iterates streamLoop and returns the final result. */
  protected async collectLoop(opts: StreamLoopOptions): Promise<StreamLoopResult> {
    const gen = this.streamLoop(opts);
    let result: StreamLoopResult;
    while (true) {
      const { done, value } = await gen.next();
      if (done) {
        result = value as StreamLoopResult;
        break;
      }
    }
    return result;
  }

  abort(): void {
    this.abortController.abort();
  }
}

/**
 * Wrap a tool set so the idle watchdog is paused while any tool executes.
 * Behavior-preserving: the original execute runs with the same arguments and
 * its result/throw passes through; tools without execute are kept as-is.
 */
function pauseWatchdogDuringTools(tools: ToolSet, onStart: () => void, onEnd: () => void): ToolSet {
  const wrapped: Record<string, unknown> = {};
  for (const [name, def] of Object.entries(tools ?? {})) {
    const original = (def as { execute?: unknown } | undefined)?.execute;
    if (typeof original !== 'function') {
      wrapped[name] = def;
      continue;
    }
    wrapped[name] = {
      ...def,
      execute: async (...args: unknown[]) => {
        onStart();
        try {
          return await (original as (...a: unknown[]) => unknown)(...args);
        } finally {
          onEnd();
        }
      },
    };
  }
  return wrapped as ToolSet;
}
