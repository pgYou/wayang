import { useEffect, useState } from 'react';
import type { Subscribable } from '@wayang-ai/protocol/types/subscribable';
import {
  EMPTY_CONVERSATION_STREAM,
  applyConversationEvent,
  type ConversationStream,
} from '@wayang-ai/shared/conversation-stream';
export type { ConversationStream };

/** How many entries the opening tail page carries (issue #124: the TUI never loads the whole history up front). */
export const CONVERSATION_TAIL_LIMIT = 200;

/**
 * 一份对话在 TUI 里的状态（issue #124）：订阅时先拿尾部 {@link CONVERSATION_TAIL_LIMIT} 条，
 * 之后只应用增量。终端窗口本来就只看得见最后几屏，所以 TUI 不往上翻；
 * 正在输出的那一行来自 `pending`，转正时按 uuid 原位替换，不和正式记录重复。
 */
export function useConversationStream(source: Subscribable): ConversationStream {
  const [stream, setStream] = useState<ConversationStream>(EMPTY_CONVERSATION_STREAM);

  useEffect(() => {
    setStream(EMPTY_CONVERSATION_STREAM);
    // The opening tail page is the first event; after it only deltas arrive.
    const unsubscribe = source.subscribe('conversation', (event) => {
      setStream((current) => applyConversationEvent(current, event.data));
    }, { limit: CONVERSATION_TAIL_LIMIT });
    return unsubscribe;
  }, [source]);

  return stream;
}
