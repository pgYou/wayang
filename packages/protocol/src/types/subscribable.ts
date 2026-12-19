import type { StateEvent } from './state';

/**
 * Public subscription interface exposed by domain objects.
 * UI layer subscribes via this interface — never touches internal state directly.
 */
export interface SubscribeOptions {
  /**
   * For a list field: how many entries the opening tail snapshot carries
   * (default 200, at most 1000). Ignored for snapshot fields.
   */
  limit?: number;
}

export interface Subscribable {
  /**
   * Subscribe to changes at a state path. Returns unsubscribe function.
   *
   * A snapshot field delivers the value at the path on every change. A list
   * field (a conversation) first delivers a tail page, then only deltas.
   */
  subscribe(path: string, callback: (event: StateEvent) => void, options?: SubscribeOptions): () => void;
  /** Read the current value at a state path. */
  getSnapshot<T>(path: string): T;
}
