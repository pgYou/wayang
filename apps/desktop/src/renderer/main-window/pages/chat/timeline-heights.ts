import type { ConversationDisplayEntry } from './signal-groups';
import { conversationEntryKey } from './parts/conversation-display-entry';

const seeds = { user: 96, assistant: 320, signal: 40, system: 40, group: 32 };
type Kind = keyof typeof seeds;
const kindOf = (displayEntry: ConversationDisplayEntry): Kind => displayEntry.kind === 'group' ? 'group' : displayEntry.item.role;

/** Keep sizes, never DOM nodes or message bodies. Width is the actual reading column. */
export class TimelineHeights {
  private sizes = new Map<string, number>();
  private samples = new Map<Kind, number[]>();
  private median = { ...seeds };
  private width = 0;

  estimate(displayEntry: ConversationDisplayEntry): number {
    return this.sizes.get(conversationEntryKey(displayEntry)) ?? this.median[kindOf(displayEntry)];
  }

  record(displayEntry: ConversationDisplayEntry, height: number): void {
    const key = conversationEntryKey(displayEntry);
    if (height <= 0 || this.sizes.get(key) === height) return;
    this.sizes.delete(key);
    this.sizes.set(key, height);
    if (this.sizes.size > 4000) this.sizes.delete(this.sizes.keys().next().value!);
    const kind = kindOf(displayEntry);
    const samples = this.samples.get(kind) ?? [];
    samples.push(height);
    if (samples.length > 64) samples.shift();
    this.samples.set(kind, samples);
    this.median[kind] = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
  }

  resize(width: number): boolean {
    if (!width || width === this.width) return false;
    const changed = this.width > 0;
    this.width = width;
    if (changed) this.sizes.clear();
    return changed;
  }
}

const sessions = new Map<string, TimelineHeights>();
export function sessionHeights(sessionId?: string): TimelineHeights {
  if (!sessionId) return new TimelineHeights();
  const heights = sessions.get(sessionId) ?? new TimelineHeights();
  sessions.delete(sessionId);
  sessions.set(sessionId, heights);
  if (sessions.size > 4) sessions.delete(sessions.keys().next().value!);
  return heights;
}
