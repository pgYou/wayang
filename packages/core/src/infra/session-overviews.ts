import type { SessionPreviewMessage } from '@wayang-ai/protocol/rpc/protocol';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { conversationFileOf } from './persistence/file-persistence-manager';
import { createSessionIndex } from './session-index';
import { sessionDisplayTitle } from './session-helpers';

function preview(dir: string): SessionPreviewMessage[] {
  let fd: number | undefined;
  try {
    fd = openSync(conversationFileOf(dir), 'r');
    const size = fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, 64 * 1024));
    const offset = size - buffer.length;
    const count = readSync(fd, buffer, 0, buffer.length, offset);
    const lines = buffer.toString('utf8', 0, count).split('\n');
    if (offset) lines.shift();
    const messages: SessionPreviewMessage[] = [];
    for (const line of lines.reverse()) {
      try {
        const entry = JSON.parse(line);
        if (entry.type !== 'user' && entry.type !== 'assistant') continue;
        const content = entry.message?.content;
        const text = typeof content === 'string' ? content : Array.isArray(content)
          ? content.filter(part => part?.type === 'text').map(part => part.text).join(' ') : '';
        if (text.trim()) messages.push({ role: entry.type, text: text.trim().slice(0, 160) });
        if (messages.length === 3) break;
      } catch { continue; }
    }
    return messages.reverse();
  } catch { return []; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function listSessionOverviews(dataDir: string) {
  return createSessionIndex(dataDir).list().map(({ meta, sessionDir }) => ({
    sessionId: meta.sessionId, title: sessionDisplayTitle(meta), createdAt: meta.createdAt,
    lastActiveAt: meta.lastActiveAt, preview: preview(sessionDir),
  }));
}
