/**
 * Progress fallback — the shared semantics behind `update_progress` for every
 * worker channel (puppet, claude-code, ACP).
 *
 * Two constants rule all three channels and live nowhere else:
 *   - MAX_PROGRESS_CHARS: one update_progress message is a NON-EMPTY string of
 *     at most 200 characters, counted the JS way (`str.length`, UTF-16 code
 *     units — an astral char such as an emoji counts as 2). An empty or longer
 *     message is REJECTED by the tool layer (`validateProgressMessage`), never
 *     truncated, never reported.
 *   - PROGRESS_FALLBACK_MS: when nothing was reported for 3 minutes — neither
 *     an explicit update_progress nor a fallback — the LATEST COMPLETE TEXT is
 *     reported once, clipped to its first 200 UTF-16 code units.
 *
 * The tracker owns no text. The channel hands it each complete reply as it is
 * sealed (`noteReplySealed`) — the transcript layer has already aggregated the
 * streamed chunks — and the tracker keeps exactly that one latest reply. ONE
 * watermark orders the whole stream: an explicit report advances it to the
 * latest sealed reply (everything produced so far counts as reported — the
 * explicit channel carries no text identity), and a fallback report advances
 * it to the reply it emitted, so the same text is never replayed. Every report
 * — explicit or fallback — restarts the idle window. `stop()` clears the
 * timer, so nothing is reported after the run ended, was aborted or reached a
 * terminal state.
 *
 * Positions are channel-defined and ordered by `isAfter`: ACP uses (turn,
 * chars) because its text stream restarts every turn; the puppet and
 * claude-code channels use a plain reply counter.
 */

/** Message ceiling of one update_progress, in JS string length (UTF-16 code units). */
export const MAX_PROGRESS_CHARS = 200;
/** Silence window before the fallback reports the latest complete text. */
export const PROGRESS_FALLBACK_MS = 180_000;

/** Length in UTF-16 code units (`str.length`), the unit of MAX_PROGRESS_CHARS. */
export function progressLength(text: string): number {
  return text.length;
}

/** True when the message exceeds MAX_PROGRESS_CHARS. Never truncated — rejected. */
export function isProgressTooLong(message: string): boolean {
  return progressLength(message) > MAX_PROGRESS_CHARS;
}

/**
 * The one too-long error text, shared by all three channels (each wraps it in
 * its own error shape: plain text for puppet, `isError` for MCP).
 */
export function buildProgressTooLongError(message: string): string {
  return `[ERROR] update_progress: message is ${progressLength(message)} characters, over the `
    + `${MAX_PROGRESS_CHARS}-character limit — nothing was reported. Shorten it and call `
    + 'update_progress again; the details belong in the done/fail report. '
    + '详细内容请在结束时使用 done/fail 工具上报。';
}

/** The one empty-message error text, shared by all three channels. */
export function buildProgressEmptyError(): string {
  return `[ERROR] update_progress: message must be a non-empty string — nothing was reported. `
    + `Call update_progress again with a short message (at most ${MAX_PROGRESS_CHARS} characters).`;
}

/**
 * The shared update_progress message check for puppet, claude-code and ACP:
 * a non-empty string (`typeof message === 'string' && message.length > 0`,
 * the ACP semantics — whitespace is NOT trimmed) of at most MAX_PROGRESS_CHARS
 * UTF-16 code units. Returns the rejection text, or null when acceptable.
 */
export function validateProgressMessage(message: unknown): string | null {
  if (typeof message !== 'string' || message.length === 0) return buildProgressEmptyError();
  if (isProgressTooLong(message)) return buildProgressTooLongError(message);
  return null;
}

/** Fallback text: the first MAX_PROGRESS_CHARS UTF-16 code units of the latest text. */
export function clipProgressText(text: string): string {
  return text.slice(0, MAX_PROGRESS_CHARS);
}

export interface ProgressFallbackOptions<P> {
  /** Run guards: no fallback while false (terminal state / cancel / abort / run over). */
  canFire: () => boolean;
  emit: (message: string) => void;
  /** True when `a` lies strictly after `b` in the run's text stream. */
  isAfter: (a: P, b: P) => boolean;
  /** Idle window override (tests / config); default PROGRESS_FALLBACK_MS. */
  idleMs?: number;
  now?: () => number;
}

/** The latest complete reply: its text and where it ended in the stream. */
export interface SealedReply<P> {
  text: string;
  position: P;
}

export class ProgressFallbackTracker<P> {
  private readonly canFire: () => boolean;
  private readonly emit: (message: string) => void;
  private readonly isAfter: (a: P, b: P) => boolean;
  private readonly now: () => number;
  private idleMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastProgressAt = 0;
  /** The latest complete reply handed by the channel (single slot). */
  private reply: SealedReply<P> | null = null;
  /**
   * Everything up to here counts as reported — by an explicit report (to the
   * latest sealed reply) or by the fallback itself (to the reply it emitted).
   * Null until the first report: nothing is covered yet.
   */
  private watermark: P | null = null;

  constructor(opts: ProgressFallbackOptions<P>) {
    this.canFire = opts.canFire;
    this.emit = opts.emit;
    this.isAfter = opts.isAfter;
    this.idleMs = opts.idleMs ?? PROGRESS_FALLBACK_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  setIdleMs(ms: number): void { this.idleMs = ms > 0 ? ms : PROGRESS_FALLBACK_MS; }

  /** Task or turn start: fresh state (no candidate yet) and a fresh idle window. */
  start(): void {
    this.stop();
    this.reply = null;
    this.watermark = null;
    this.restartWindow();
  }

  /** Run over / abort / terminal: cancel the pending fire. */
  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * An explicit report happened at `position` (the channel's current place in
   * its text stream): restart the idle window and advance the watermark —
   * everything produced so far counts as reported, so a later window must not
   * re-announce it.
   */
  noteProgress(position: P): void {
    if (this.watermark === null || this.isAfter(position, this.watermark)) this.watermark = position;
    this.restartWindow();
  }

  /**
   * An explicit update_progress with its text: emit it NOW through the same
   * sink as the fallback, restart the idle window and cover the latest sealed
   * reply (it is older than this report). The caller owns the run guards and
   * the length check.
   */
  report(message: string): void {
    if (this.reply) this.noteProgress(this.reply.position);
    else this.restartWindow();
    this.emit(message);
  }

  /** New prompt / turn start: new idle window. Emits nothing by itself. */
  noteNewMessage(): void { this.restartWindow(); }

  /** Turn end: new idle window. Emits nothing by itself. */
  noteTurnEnd(): void { this.restartWindow(); }

  /**
   * One complete reply flushed to the transcript (a tool call closed the open
   * segment, or the turn ended). Sealing never emits anything and never keeps
   * more than the latest reply.
   */
  noteReplySealed(text: string, position: P): void {
    this.reply = { text, position };
  }

  /**
   * Report the latest complete, never-reported reply NOW (ACP's degraded turn
   * end — no need to wait out the idle window). Clipped to MAX_PROGRESS_CHARS;
   * never a join, never a summary. Returns whether anything was emitted;
   * either way the idle window restarts.
   */
  flush(): boolean {
    if (!this.canFire()) return false;
    const reply = this.reply;
    this.restartWindow();
    if (!reply || (this.watermark !== null && !this.isAfter(reply.position, this.watermark))) {
      return false;
    }
    this.watermark = reply.position;
    this.emit(clipProgressText(reply.text));
    return true;
  }

  private restartWindow(): void {
    this.lastProgressAt = this.now();
    this.arm();
  }

  private arm(): void {
    this.stop();
    if (!this.canFire()) return;
    const remaining = Math.max(0, this.idleMs - (this.now() - this.lastProgressAt));
    this.timer = setTimeout(() => this.fire(), remaining);
    this.timer.unref?.();
  }

  private fire(): void {
    this.timer = null;
    if (!this.canFire()) return;
    // Early wake-up (timer rounding): wait for the real window.
    if (this.now() - this.lastProgressAt < this.idleMs) {
      this.arm();
      return;
    }
    // Nothing new to say → stay silent and wait another FULL window (flush
    // restarts the window in both cases, so an empty window cannot spin).
    this.flush();
  }
}
