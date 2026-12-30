import { describe, it, expect } from 'vitest';
import { ESignalSubtype, ESystemSubtype } from '@wayang-ai/protocol/types/conversation';
import type { DisplayItem } from '@/renderer/shared/lib/display';
import {
  MIN_GROUP,
  buildSignalGroups,
  formatGroupDuration,
  isGroupAnchor,
  signalGroupDuration,
  summarizeSignalGroup,
  type ConversationDisplayEntry,
} from '../signal-groups';

/**
 * Signal 组的分组规则与组头概要（signal-groups.ts）：
 * - 锚点行（用户消息、有正文的输出、向用户提问的记录、系统错误行、压缩标记）自己占位；
 * - 其余连续的行归成一组，少于 MIN_GROUP 条的不成组；
 * - 概要按事件类别计数，权限申请 / worker 提问与 controller 的回应算同一件事。
 */

let n = 0;
const item = (partial: Partial<DisplayItem> & Pick<DisplayItem, 'role'>): DisplayItem => ({
  id: `i-${++n}`,
  timestamp: 0,
  read: true,
  content: '',
  ...partial,
});
const user = (): DisplayItem => item({ role: 'user', content: '帮我清理日志库' });
const prose = (): DisplayItem =>
  item({ role: 'assistant', content: '好，我分给两个 worker。', sections: [{ kind: 'content', id: 'c', text: '好，我分给两个 worker。' }] });
const toolStep = (toolName: string, args: unknown = {}): DisplayItem =>
  item({ role: 'assistant', sections: [{ kind: 'tool_call', id: `call-${n}`, toolName, text: JSON.stringify(args) }] });
const reasoningStep = (): DisplayItem => item({ role: 'assistant', sections: [{ kind: 'reasoning', id: 'r', text: '先看看任务' }] });
const signal = (subtype: ESignalSubtype, extra: Partial<DisplayItem> = {}): DisplayItem => item({ role: 'signal', subtype, ...extra });
const system = (subtype?: string): DisplayItem => item({ role: 'system', subtype, content: '系统行' });

/** 一行写 id；一个组写成 group(成员…)@起始下标。 */
const shape = (blocks: ConversationDisplayEntry[]): string[] =>
  blocks.map((b) => (b.kind === 'row' ? b.item.id : `group(${b.items.map((i) => i.id).join(',')})@${b.index}`));

describe('signal groups — what stays outside', () => {
  it('anchors: user messages, prose, ask-the-user records, system errors, compaction markers', () => {
    expect(isGroupAnchor(user())).toBe(true);
    expect(isGroupAnchor(prose())).toBe(true);
    // controller 问用户的记录：这一步没有正文，也是用户要看、要答的。
    expect(isGroupAnchor(toolStep('ask_user_question', { questions: [{ message: '归档保留多久？' }] }))).toBe(true);
    expect(isGroupAnchor(toolStep('inquire', { message: '归档保留多久？' }))).toBe(true);
    expect(isGroupAnchor(system('error'))).toBe(true);
    // 压缩标记是压缩留下的唯一一行（摘要不再单独占行）：两侧的背景不能把它折进去。
    expect(isGroupAnchor(system('compact'))).toBe(false);
    expect(isGroupAnchor({ ...system('compact'), subtype: ESystemSubtype.Compact, compactMeta: { summarizedTokenCount: 10 } })).toBe(true);
  });

  it('everything else is background: worker signals, tool-only or thinking-only steps, non-error system rows', () => {
    expect(isGroupAnchor(signal(ESignalSubtype.WorkerProgress))).toBe(false);
    expect(isGroupAnchor(signal(ESignalSubtype.PermissionRequest))).toBe(false);
    expect(isGroupAnchor(toolStep('add_task', { title: '清理日志库' }))).toBe(false);
    expect(isGroupAnchor(toolStep('respond_permission', { requestId: 'p1', approved: true }))).toBe(false);
    expect(isGroupAnchor(reasoningStep())).toBe(false);
    expect(isGroupAnchor(system('compact'))).toBe(false);
  });
});

describe('signal groups — buildSignalGroups', () => {
  it('consecutive background rows between anchors become one group, keyed by its first row', () => {
    const [u1, p1, s1, t1, s2, p2, u2] = [user(), prose(), signal(ESignalSubtype.WorkerStarted), toolStep('add_task'), signal(ESignalSubtype.WorkerCompleted), prose(), user()];
    const blocks = buildSignalGroups([u1, p1, s1, t1, s2, p2, u2]);
    expect(shape(blocks)).toEqual([u1.id, p1.id, `group(${s1.id},${t1.id},${s2.id})@2`, p2.id, u2.id]);
    const group = blocks[2];
    expect(group.kind === 'group' && group.id).toBe(s1.id);
  });

  it(`a run shorter than MIN_GROUP (${MIN_GROUP}) stays as plain rows`, () => {
    const [p1, s1, p2] = [prose(), signal(ESignalSubtype.WorkerProgress), prose()];
    expect(shape(buildSignalGroups([p1, s1, p2]))).toEqual([p1.id, s1.id, p2.id]);
  });

  it('a conversation may open and close with a group', () => {
    const [s1, t1, p1, s2, s3] = [signal(ESignalSubtype.TaskQueued), toolStep('add_task'), prose(), signal(ESignalSubtype.WorkerStarted), signal(ESignalSubtype.WorkerProgress)];
    expect(shape(buildSignalGroups([s1, t1, p1, s2, s3]))).toEqual([`group(${s1.id},${t1.id})@0`, p1.id, `group(${s2.id},${s3.id})@3`]);
  });

  it('indices are positions in the original list, so block-tail and latest-row checks keep working', () => {
    const [s1, s2, u1, s3, s4] = [signal(ESignalSubtype.TaskQueued), signal(ESignalSubtype.WorkerStarted), user(), signal(ESignalSubtype.WorkerProgress), signal(ESignalSubtype.WorkerCompleted)];
    const blocks = buildSignalGroups([s1, s2, u1, s3, s4]);
    expect(blocks.map((b) => b.index)).toEqual([0, 2, 3]);
  });

  it('an empty timeline has no blocks', () => {
    expect(buildSignalGroups([])).toEqual([]);
  });
});

describe('signal groups — summary', () => {
  it('counts by event class in a fixed order; a request and its response are one event', () => {
    const items = [
      toolStep('add_task', { title: '清理日志库' }),
      toolStep('add_task', { title: '迁移订单库' }),
      signal(ESignalSubtype.WorkerStarted),
      signal(ESignalSubtype.WorkerProgress),
      signal(ESignalSubtype.WorkerProgress),
      signal(ESignalSubtype.PermissionRequest, { permissionMeta: { requestId: 'p1', toolName: 'Bash', toolArgs: {}, description: 'rm' } }),
      toolStep('respond_permission', { requestId: 'p1', approved: true }),
      signal(ESignalSubtype.WorkerInquiry, { inquiryMeta: { inquiryId: 'q1', question: '停写吗？' } }),
      toolStep('respond_inquiry', { inquiryId: 'q1', answer: '先停写' }),
      signal(ESignalSubtype.WorkerCompleted),
      signal(ESignalSubtype.WorkerCompleted),
    ];
    expect(summarizeSignalGroup(items)).toBe('处理 1 次权限审批，添加 2 个任务，答复 1 次提问，2 次进度上报，2 个任务完成');
  });

  it('a response whose request sits in another group still counts', () => {
    const items = [signal(ESignalSubtype.WorkerCompleted), toolStep('respond_permission', { requestId: 'elsewhere', approved: false, reason: '不需要' }), toolStep('respond_inquiry', { inquiryId: 'elsewhere', answer: '好' })];
    expect(summarizeSignalGroup(items)).toBe('处理 1 次权限审批，答复 1 次提问，1 个任务完成');
  });

  it('failures, cancellations, timeouts and the quieter tools each get a clause', () => {
    const items = [
      signal(ESignalSubtype.WorkerFailed),
      signal(ESignalSubtype.TaskCancelled),
      toolStep('cancel_task', { taskId: 't9' }),
      signal(ESignalSubtype.InquiryTimeout),
      toolStep('update_task', { taskId: 't1', priority: 'high' }),
      toolStep('chat_worker', { workerId: 'w1', message: '慢一点' }),
      toolStep('list_tasks'),
      toolStep('read_notebook'),
    ];
    expect(summarizeSignalGroup(items)).toBe('1 个任务失败，取消 2 个任务，1 次提问超时，更新任务 1 次，给 worker 发消息 1 次，查看状态 1 次，其他 1 项');
  });

  it('dispatches are mentioned only when the group did not add the tasks itself', () => {
    const dispatched = [signal(ESignalSubtype.TaskQueued), signal(ESignalSubtype.WorkerStarted)];
    expect(summarizeSignalGroup(dispatched)).toBe('2 个任务启动');
    expect(summarizeSignalGroup([toolStep('add_task'), ...dispatched])).toBe('添加 1 个任务');
  });

  it('nothing countable falls back to the number of rows', () => {
    expect(summarizeSignalGroup([reasoningStep(), reasoningStep()])).toBe('2 条信号');
  });
});

describe('signal groups — duration', () => {
  it('reads like the reference: seconds, then minutes and seconds, then hours', () => {
    expect(formatGroupDuration(0)).toBe('0 秒');
    expect(formatGroupDuration(38_000)).toBe('38 秒');
    expect(formatGroupDuration(143_000)).toBe('2 分 23 秒');
    expect(formatGroupDuration(180_000)).toBe('3 分');
    expect(formatGroupDuration(3_661_000)).toBe('1 小时 1 分');
  });

  it('spans the first to the last row of the group; under a second, missing or backwards timestamps yield nothing', () => {
    const at = (timestamp: number): DisplayItem => signal(ESignalSubtype.WorkerProgress, { timestamp });
    expect(signalGroupDuration([at(1_000), at(5_000), at(39_000)])).toBe('38 秒');
    // Same instant / under a second: no information in it.
    expect(signalGroupDuration([at(3_000), at(3_000)])).toBeUndefined();
    expect(signalGroupDuration([at(1_000), at(1_900)])).toBeUndefined();
    expect(signalGroupDuration([at(39_000), at(1_000)])).toBeUndefined();
    expect(signalGroupDuration([{ ...at(1_000), timestamp: Number.NaN }, at(5_000)])).toBeUndefined();
    expect(signalGroupDuration([])).toBeUndefined();
  });

  it('with `until` (the live group) spans the first row to that instant instead of the last row; the gates stay', () => {
    const at = (timestamp: number): DisplayItem => signal(ESignalSubtype.WorkerProgress, { timestamp });
    // Live: the last row no longer caps the span.
    expect(signalGroupDuration([at(1_000), at(5_000)], 39_000)).toBe('38 秒');
    expect(signalGroupDuration([at(1_000)], 2_000)).toBe('1 秒');
    // Under a second since the first row, or a bad timestamp: still nothing.
    expect(signalGroupDuration([at(1_000), at(5_000)], 1_999)).toBeUndefined();
    expect(signalGroupDuration([{ ...at(1_000), timestamp: Number.NaN }, at(5_000)], 39_000)).toBeUndefined();
    expect(signalGroupDuration([], 39_000)).toBeUndefined();
    // Without `until` the old reading is unchanged.
    expect(signalGroupDuration([at(1_000), at(5_000)])).toBe('4 秒');
  });
});
