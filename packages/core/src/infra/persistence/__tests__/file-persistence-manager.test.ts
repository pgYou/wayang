import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { EEntryType, ESystemSubtype, type ConversationEntry } from '@wayang-ai/protocol';
import { FilePersistenceManager, isValidWorkerId, workerDir } from '@/infra/persistence/file-persistence-manager';

const entry = (uuid: string): ConversationEntry => ({
  type: EEntryType.System,
  uuid,
  parentUuid: null,
  sessionId: 's',
  timestamp: '2026-01-01T00:00:00.000Z',
  subtype: ESystemSubtype.Error,
  content: '',
});

describe('FilePersistenceManager', () => {
  let tempDir: string;
  let manager: FilePersistenceManager;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'wayang-test-'));
    manager = new FilePersistenceManager(tempDir);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('touches no disk when the objects are built', () => {
    expect(readdirSync(tempDir)).toEqual([]);
  });

  it('maps every fixed property to the session file it owns', () => {
    manager.controllerRuntime.write({ session: { id: 's', startedAt: 1 }, notebook: '', pendingInquiry: null });
    manager.controllerConversation.append(entry('u1'));
    manager.sessionMeta.write({ sessionId: 's' } as any);
    manager.tasks.write({ pending: [], running: [], history: [] });
    manager.signals.write({ signals: [], idHighWaterMark: 0 });
    manager.signalHistory.append({ seq: 1, signalId: 'sig-1', status: 'enqueued', timestamp: 1 });

    expect(readdirSync(tempDir).sort()).toEqual([
      'conversation.jsonl',
      'meta.json',
      'runtime-state.json',
      'signals.json',
      'signals.jsonl',
      'tasks.json',
    ]);
    expect(manager.controllerRuntime.read()).toEqual({ session: { id: 's', startedAt: 1 }, notebook: '', pendingInquiry: null });
    expect(manager.controllerConversation.readAll()).toEqual([entry('u1')]);
    expect(manager.signalHistory.readAll()).toEqual([{ seq: 1, signalId: 'sig-1', status: 'enqueued', timestamp: 1 }]);
  });

  it('names every property after its business meaning', () => {
    expect(Object.keys(manager).filter(k => k !== 'workers' && k !== 'sessionDir').sort()).toEqual([
      'controllerConversation',
      'controllerRuntime',
      'sessionMeta',
      'signalHistory',
      'signals',
      'tasks',
    ]);
    expect(manager.controllerConversation.name).toBe('controllerConversation');
  });

  // --- Workers ---

  it('builds a worker group under workers/<id>/ without touching the disk', () => {
    const own = manager.addWorker('w-1');
    expect(own.id).toBe('w-1');
    expect(readdirSync(tempDir)).toEqual([]);
    expect(own.runtime.exists()).toBe(false);
    expect(own.conversation.exists()).toBe(false);

    own.runtime.write({ session: { id: 'w-1', startedAt: 1 }, task: { id: '', description: '' } });
    own.conversation.append(entry('u1'));
    expect(readdirSync(join(tempDir, 'workers', 'w-1')).sort()).toEqual(['conversation.jsonl', 'runtime-state.json']);
    expect(readFileSync(join(tempDir, 'workers', 'w-1', 'conversation.jsonl'), 'utf-8')).toBe(`${JSON.stringify(entry('u1'))}\n`);
  });

  it('returns the same group for the same id twice', () => {
    const first = manager.addWorker('w-1');
    const second = manager.addWorker('w-1');
    expect(second).toBe(first);
    expect(manager.workers['w-1']).toBe(first);
  });

  it('keeps a worker group after the worker is gone — it is plain property access', () => {
    manager.addWorker('w-1');
    expect(manager.workers['w-1']).toBeDefined();
  });

  it('reads undefined for an id that was never built', () => {
    expect(manager.workers['never-built']).toBeUndefined();
    // An id that happens to be an Object.prototype key must read as absent too.
    expect(manager.workers['__proto__']).toBeUndefined();
    expect(manager.workers['constructor']).toBeUndefined();
  });

  it('refuses ids that are not safe as a directory name', () => {
    expect(() => manager.addWorker('../escape')).toThrow(/Invalid worker id/);
    expect(() => manager.addWorker('a/b')).toThrow(/Invalid worker id/);
    expect(readdirSync(tempDir)).toEqual([]);
  });

  it('exposes the worker directory helper and the id guard', () => {
    expect(workerDir(tempDir, 'w-1')).toBe(join(tempDir, 'workers', 'w-1'));
    expect(isValidWorkerId('agent-123')).toBe(true);
    expect(isValidWorkerId('cw-1793587065421-6h37')).toBe(true);
    expect(isValidWorkerId('..')).toBe(false);
    expect(isValidWorkerId('')).toBe(false);
  });
});
