import { PROMPT_APPEND_MAX_BYTES, utf8ByteLength } from '@wayang-ai/protocol';

/**
 * 提示词文本的保存前校验（issue 120，提示词注入）。上限按 UTF-8 字节计，与 protocol
 * `validateConfig` 用的是同一个值——这里算出来的问题，不过是把后端会报的错提前
 * 到输入框旁边。空白合法：按未设置处理。
 */

/** 追加片段（`prompts.<role>.append`、`workers.<id>.prompt`）的上限。 */
export const PROMPT_MAX_BYTES = PROMPT_APPEND_MAX_BYTES;

/** 返回给用户看的原因，null 表示合法。 */
export function promptBytesProblem(text: string): string | null {
  const bytes = utf8ByteLength(text);
  return bytes > PROMPT_MAX_BYTES ? `提示词 ${bytes} 字节，超过 ${PROMPT_MAX_BYTES} 字节的上限` : null;
}
