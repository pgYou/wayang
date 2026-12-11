import { describe, it, expect } from 'vitest';
import { signalToDisplayItem } from '@/tui/types/display-item';
import type { ControllerSignal } from '@wayang-ai/protocol/types/signal';


// --- signalToDisplayItem ---

describe('signalToDisplayItem', () => {
  it('should convert input signal to user display item', () => {
    const signal: ControllerSignal = {
      id: 'sig-in',
      source: 'user',
      type: 'input',
      payload: { text: 'hello world' },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'user',
      content: 'hello world',
      read: false,
    });
  });

  it('should convert completed signal with all metadata', () => {
    const signal: ControllerSignal = {
      id: 'sig-comp',
      source: 'worker',
      type: 'completed',
      payload: {
        taskId: 't-1',
        workerId: 'w-1',
        workerType: 'claude-code',
        emoji: '\u{1F9E0}',
        taskTitle: 'Write tests',
        summary: 'Tests written',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'worker_completed',
      content: 'Tests written',
      taskId: 't-1',
      workerId: 'w-1',
      workerType: 'claude-code',
      emoji: '\u{1F9E0}',
      taskTitle: 'Write tests',
      read: false,
    });
  });

  it('should convert failed signal with error content', () => {
    const signal: ControllerSignal = {
      id: 'sig-fail',
      source: 'worker',
      type: 'failed',
      payload: {
        taskId: 't-2',
        workerId: 'w-2',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        taskTitle: 'Build',
        error: 'Build failed',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      subtype: 'worker_failed',
      content: 'Build failed',
      workerType: 'puppet',
      emoji: '\u{1F9F8}',
    });
  });

  it('should convert progress signal with message content', () => {
    const signal: ControllerSignal = {
      id: 'sig-prog',
      source: 'worker',
      type: 'progress',
      payload: {
        workerId: 'w-3',
        taskId: 't-3',
        taskTitle: 'Deploy',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        message: 'Deploying...',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      subtype: 'worker_progress',
      content: 'Deploying...',
      taskTitle: 'Deploy',
    });
  });

  it('should convert permission_request signal with meta and description content', () => {
    const signal: ControllerSignal = {
      id: 'sig-perm',
      source: 'worker',
      type: 'permission_request',
      payload: {
        requestId: 'perm-7-aaaa',
        workerId: 'w-9',
        taskId: 't-9',
        taskTitle: 'Deploy',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        toolName: 'bash',
        toolArgs: { command: 'sudo reboot' },
        description: 'Execute shell command: sudo reboot',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'permission_request',
      content: 'Execute shell command: sudo reboot',
      taskId: 't-9',
      taskTitle: 'Deploy',
      workerId: 'w-9',
      workerType: 'puppet',
      emoji: '\u{1F9F8}',
      read: false,
      permissionMeta: {
        requestId: 'perm-7-aaaa',
        toolName: 'bash',
        toolArgs: { command: 'sudo reboot' },
        description: 'Execute shell command: sudo reboot',
      },
    });
  });

  it('should handle signal with missing optional fields', () => {
    const signal: ControllerSignal = {
      id: 'sig-min',
      source: 'worker',
      type: 'progress',
      payload: {
        workerId: 'w-4',
        taskId: 't-4',
        taskTitle: 'Minimal',
        message: 'working',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item.workerType).toBeUndefined();
    expect(item.emoji).toBeUndefined();
    expect(item.content).toBe('working');
  });

  // --- New lifecycle signals (issue #30) ---

  it('should convert worker_started signal with message content and worker id', () => {
    const signal: ControllerSignal = {
      id: 'sig-ws',
      source: 'worker',
      type: 'worker_started',
      payload: {
        taskId: 't-5',
        workerId: 'w-5',
        taskTitle: 'Refactor module',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        message: 'Worker spawned and started the task.',
        reused: false,
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'worker_started',
      content: 'Worker spawned and started the task.',
      taskId: 't-5',
      workerId: 'w-5',
      taskTitle: 'Refactor module',
      workerType: 'puppet',
      emoji: '\u{1F9F8}',
      read: false,
    });
  });

  it('should convert task_queued signal without fabricating a worker id', () => {
    const signal: ControllerSignal = {
      id: 'sig-tq',
      source: 'system',
      type: 'task_queued',
      payload: {
        taskId: 't-6',
        taskTitle: 'Queued module',
        workerType: 'puppet',
        emoji: '\u{1F9F8}',
        message: 'All concurrency slots are busy — the task is queued and will start automatically when a slot frees.',
      },
      timestamp: Date.now(),
      status: 'unread',
    };

    const item = signalToDisplayItem(signal);
    expect(item).toMatchObject({
      role: 'signal',
      subtype: 'task_queued',
      content: 'All concurrency slots are busy — the task is queued and will start automatically when a slot frees.',
      taskId: 't-6',
      taskTitle: 'Queued module',
      read: false,
    });
    // No worker exists while queued — must stay undefined, not 'undefined'.
    expect(item.workerId).toBeUndefined();
  });
});
